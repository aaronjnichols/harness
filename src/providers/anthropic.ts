// Anthropic Messages API with an API key. (Claude consumer subscriptions may not be used by third-party harnesses.)
import { parseSSE } from "../sse.ts";
import { TOOL_DESCRIPTION, TOOL_PARAMETERS } from "../bash.ts";
import { zeroUsage } from "../meter.ts";
import { postStream } from "./http.ts";
import { APIError, type Adapter, type SendOptions, type ToolCall, type TurnResult } from "./types.ts";

export interface AnthropicConfig { baseUrl: string; headers: () => Promise<Record<string, string>>; extraHeaders?: (sessionId: string) => Record<string, string> }

const TOOL = { name: "bash", description: TOOL_DESCRIPTION, input_schema: TOOL_PARAMETERS };
const API_VERSION = "2026-10-21";
// The model edits its own history, which invalidates thinking blocks after the edit. Ask the API to drop those
// blocks rather than reject the request.
const BETA = "thinking-binding-controls-2026-08-01";

export class AnthropicAdapter implements Adapter {
  readonly api = "anthropic" as const;
  readonly imagePart = 'an image block ({"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "..."}}) in a user message';
  readonly cfg: AnthropicConfig;
  constructor(cfg: AnthropicConfig) { this.cfg = cfg; }

  body(prompt: string, transcript: any[], o: SendOptions): any {
    return {
      model: o.model, max_tokens: 64000, stream: true,
      system: [{ type: "text", text: prompt }],
      messages: transcript, tools: [TOOL],
      thinking: { type: "adaptive", display: "summarized", block_binding: { prefix_mismatch_behavior: "drop_block" } },
      output_config: { effort: o.effort },
      cache_control: { type: "ephemeral" },
    };
  }

  async send(prompt: string, transcript: any[], o: SendOptions): Promise<TurnResult> {
    const url = this.cfg.baseUrl.replace(/\/$/, "") + "/v1/messages";
    const headers = async () => ({ ...(await this.cfg.headers()), "anthropic-version": API_VERSION, "anthropic-beta": BETA, ...(this.cfg.extraHeaders?.(o.sessionId) ?? {}) });
    return postStream(url, headers, this.body(prompt, transcript, o), async (res) => {
      const blocks: any[] = [];
      const json: string[] = [];
      const usage = zeroUsage();
      let stop = "";
      for await (const ev of parseSSE(res.body!)) {
        if (!ev.data) continue;
        const d = JSON.parse(ev.data);
        switch (d.type) {
          case "message_start": {
            const u = d.message?.usage ?? {};
            usage.cached = u.cache_read_input_tokens ?? 0;
            usage.cacheWrite = u.cache_creation_input_tokens ?? 0;
            usage.input = (u.input_tokens ?? 0) + usage.cached + usage.cacheWrite;
            usage.output = u.output_tokens ?? 0;
            break;
          }
          case "content_block_start": blocks[d.index] = structuredClone(d.content_block); json[d.index] = ""; break;
          case "content_block_delta": {
            const b = blocks[d.index], x = d.delta;
            if (x.type === "text_delta") { b.text += x.text; o.sink?.text?.(x.text); }
            else if (x.type === "thinking_delta") { b.thinking += x.thinking; o.sink?.reasoning?.(x.thinking); }
            else if (x.type === "signature_delta") b.signature = (b.signature ?? "") + x.signature;
            else if (x.type === "input_json_delta") json[d.index] += x.partial_json;
            else if (x.type === "citations_delta") (b.citations ??= []).push(x.citation);
            break;
          }
          case "content_block_stop": {
            const b = blocks[d.index];
            if (b?.type === "tool_use") {
              try { b.input = json[d.index] ? JSON.parse(json[d.index]) : {}; } catch { b.input = { __invalid_json: json[d.index] }; }
            }
            if (b?.type === "thinking") o.sink?.reasoning?.("\n");
            break;
          }
          case "message_delta":
            stop = d.delta?.stop_reason ?? stop;
            if (d.usage?.output_tokens != null) usage.output = d.usage.output_tokens;
            break;
          case "error": {
            const t = d.error?.type ?? "";
            if (/overloaded|api_error|rate_limit/.test(t)) throw new Error(d.error?.message ?? t);   // retried
            throw new APIError(400, ev.data, `stream error: ${d.error?.message ?? ev.data}`);
          }
        }
      }
      if (!stop) throw new Error("stream ended before message_delta");
      const content = blocks.filter(Boolean);
      const calls: ToolCall[] = content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, args: b.input }));
      const text = content.filter((b) => b.type === "text").map((b) => b.text).join("");
      const stopNote = stop === "max_tokens" ? "the response was cut off at max_tokens"
        : stop === "refusal" ? "the model declined to continue (stop_reason: refusal)" : undefined;
      return { items: content.length ? [{ role: "assistant", content }] : [], calls, text, usage, stopNote };
    }, { signal: o.signal, sink: o.sink });
  }

  appendUser(t: any[], text: string): void {
    const last = t[t.length - 1];
    if (last?.role === "user") {
      if (typeof last.content === "string") last.content = [{ type: "text", text: last.content }];
      last.content.push({ type: "text", text });
    } else t.push({ role: "user", content: [{ type: "text", text }] });
  }

  toolResults(results: { call: ToolCall; output: string }[], note: string): any[] {
    const content: any[] = results.map((r) => ({ type: "tool_result", tool_use_id: r.call.id, content: r.output || "(no output)" }));
    if (note) content.push({ type: "text", text: note });
    return [{ role: "user", content }];
  }

  appendNote(t: any[], note: string): void { this.appendUser(t, note); }

  validate(t: unknown): string | null {
    if (!Array.isArray(t)) return "transcript must be a JSON array of Messages API messages";
    for (const [i, m] of t.entries()) {
      if (!m || (m.role !== "user" && m.role !== "assistant")) return `message ${i}: role must be "user" or "assistant"`;
      if (typeof m.content !== "string" && !Array.isArray(m.content)) return `message ${i}: content must be a string or an array of blocks`;
    }
    if (t.length && t[0].role !== "user") return "the first message must have role \"user\"";
    return null;
  }
}
