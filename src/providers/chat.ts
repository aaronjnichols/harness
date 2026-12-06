// OpenAI-compatible Chat Completions (OpenCode Go and other compatible services).
import { parseSSE } from "../sse.ts";
import { TOOL_DESCRIPTION, TOOL_PARAMETERS } from "../bash.ts";
import { zeroUsage } from "../meter.ts";
import { postStream } from "./http.ts";
import { APIError, type Adapter, type SendOptions, type ToolCall, type TurnResult } from "./types.ts";

export interface ChatConfig { baseUrl: string; headers: () => Promise<Record<string, string>>; extraHeaders?: (sessionId: string) => Record<string, string> }

const TOOL = { type: "function", function: { name: "bash", description: TOOL_DESCRIPTION, parameters: TOOL_PARAMETERS } };

export class ChatAdapter implements Adapter {
  readonly api = "chat" as const;
  readonly imagePart = 'an image_url part ({"type": "image_url", "image_url": {"url": "data:image/png;base64,..."}}) in a user message';
  readonly cfg: ChatConfig;
  constructor(cfg: ChatConfig) { this.cfg = cfg; }

  body(prompt: string, transcript: any[], o: SendOptions): any {
    return {
      model: o.model, messages: [{ role: "system", content: prompt }, ...transcript], tools: [TOOL],
      stream: true, stream_options: { include_usage: true }, reasoning_effort: o.effort,
    };
  }

  async send(prompt: string, transcript: any[], o: SendOptions): Promise<TurnResult> {
    const url = this.cfg.baseUrl.replace(/\/$/, "") + "/chat/completions";
    const headers = async () => ({ ...(await this.cfg.headers()), ...(this.cfg.extraHeaders?.(o.sessionId) ?? {}) });
    return postStream(url, headers, this.body(prompt, transcript, o), async (res) => {
      let content = "", reasoning = "", reasoningField = "reasoning_content", finish = "";
      const tcs: { id: string; type: "function"; function: { name: string; arguments: string } }[] = [];
      const usage = zeroUsage();
      let sawChunk = false;
      for await (const ev of parseSSE(res.body!)) {
        if (!ev.data || ev.data === "[DONE]") continue;
        const d = JSON.parse(ev.data);
        if (d.error) throw new APIError(400, ev.data, `stream error: ${d.error.message ?? ev.data}`);
        sawChunk = true;
        if (d.usage) {
          usage.input = d.usage.prompt_tokens ?? 0;
          usage.cached = d.usage.prompt_tokens_details?.cached_tokens ?? d.usage.cached_tokens ?? 0;
          usage.output = d.usage.completion_tokens ?? 0;
        }
        const ch = d.choices?.[0];
        if (!ch) continue;
        const x = ch.delta ?? {};
        if (x.content) { content += x.content; o.sink?.text?.(x.content); }
        for (const f of ["reasoning_content", "reasoning"]) {
          if (typeof x[f] === "string" && x[f]) { reasoning += x[f]; reasoningField = f; o.sink?.reasoning?.(x[f]); }
        }
        for (const tc of x.tool_calls ?? []) {
          const i = tc.index ?? tcs.length;
          tcs[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } };
          if (tc.id) tcs[i].id = tc.id;
          if (tc.function?.name) tcs[i].function.name += tc.function.name;
          if (tc.function?.arguments) tcs[i].function.arguments += tc.function.arguments;
        }
        if (ch.finish_reason) finish = ch.finish_reason;
      }
      if (!sawChunk) throw new Error("empty stream");
      const toolCalls = tcs.filter(Boolean).map((t, i) => ({ ...t, id: t.id || `call_${Date.now()}_${i}` }));
      const msg: any = { role: "assistant", content: content || null };
      if (reasoning) msg[reasoningField] = reasoning;   // some reasoning models need it back alongside tool calls
      if (toolCalls.length) msg.tool_calls = toolCalls;
      const calls: ToolCall[] = toolCalls.map((t) => ({ id: t.id, name: t.function.name, args: t.function.arguments }));
      const stopNote = finish === "length" ? "the response was cut off (finish_reason: length)" : undefined;
      return { items: [msg], calls, text: content, usage, stopNote };
    }, { signal: o.signal, sink: o.sink });
  }

  appendUser(t: any[], text: string): void { t.push({ role: "user", content: text }); }

  toolResults(results: { call: ToolCall; output: string }[], note: string): any[] {
    return results.map((r, i) => ({ role: "tool", tool_call_id: r.call.id, content: i === results.length - 1 && note ? `${r.output}\n${note}` : r.output }));
  }

  appendNote(t: any[], note: string): void {
    const last = t[t.length - 1];
    if (last?.role === "tool" && typeof last.content === "string") last.content += `\n${note}`;
    else this.appendUser(t, note);
  }

  validate(t: unknown): string | null {
    if (!Array.isArray(t)) return "transcript must be a JSON array of Chat Completions messages";
    const calls = new Set<string>();
    for (const [i, m] of t.entries()) {
      if (!m || !["user", "assistant", "tool", "system", "developer"].includes(m.role)) return `message ${i}: unknown role`;
      for (const tc of m.tool_calls ?? []) calls.add(tc.id);
      if (m.role === "tool" && !calls.has(m.tool_call_id)) return `message ${i}: tool message ${m.tool_call_id} has no earlier tool call`;
    }
    return null;
  }
}
