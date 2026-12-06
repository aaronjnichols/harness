// OpenAI Responses API: an OpenAI API key, a ChatGPT plan sign-in, or a compatible service (OpenCode Go).
import { parseSSE } from "../sse.ts";
import { TOOL_DESCRIPTION, TOOL_PARAMETERS } from "../bash.ts";
import { zeroUsage } from "../meter.ts";
import { postStream } from "./http.ts";
import { APIError, type Adapter, type SendOptions, type ToolCall, type TurnResult } from "./types.ts";

export interface ResponsesConfig {
  baseUrl: string;
  headers: () => Promise<Record<string, string>>;
  /** ChatGPT plan sign-in: streaming is required and output limits are not accepted. */
  plan?: boolean;
  onAuthError?: () => Promise<boolean>;
  extraHeaders?: (sessionId: string) => Record<string, string>;
}

const TOOL = { type: "function", name: "bash", description: TOOL_DESCRIPTION, parameters: TOOL_PARAMETERS, strict: false };

export class ResponsesAdapter implements Adapter {
  readonly api = "responses" as const;
  readonly imagePart = 'an input_image part ({"type": "input_image", "image_url": "data:image/png;base64,..."}) in a user message';
  readonly cfg: ResponsesConfig;
  constructor(cfg: ResponsesConfig) { this.cfg = cfg; }

  body(prompt: string, transcript: any[], o: SendOptions): any {
    return {
      model: o.model, instructions: prompt, input: sendable(transcript), tools: [TOOL],
      tool_choice: "auto", parallel_tool_calls: true,
      reasoning: { effort: o.effort, summary: "auto" },
      store: false, include: ["reasoning.encrypted_content"], stream: true,
      prompt_cache_key: o.sessionId,
    };
  }

  async send(prompt: string, transcript: any[], o: SendOptions): Promise<TurnResult> {
    const url = this.cfg.baseUrl.replace(/\/$/, "") + "/responses";
    const headers = async () => ({ ...(await this.cfg.headers()), session_id: o.sessionId, ...(this.cfg.extraHeaders?.(o.sessionId) ?? {}) });
    const resp = await postStream(url, headers, this.body(prompt, transcript, o), async (res) => {
      let final: any;
      for await (const ev of parseSSE(res.body!)) {
        if (!ev.data || ev.data === "[DONE]") continue;
        const d = JSON.parse(ev.data);
        switch (d.type) {
          case "response.output_text.delta": o.sink?.text?.(d.delta); break;
          case "response.reasoning_summary_text.delta": o.sink?.reasoning?.(d.delta); break;
          case "response.reasoning_summary_part.done": o.sink?.reasoning?.("\n"); break;
          case "response.completed": case "response.incomplete": final = d.response; break;
          case "response.failed": throw new APIError(400, JSON.stringify(d.response?.error ?? d), `response failed: ${d.response?.error?.message ?? "unknown error"}`);
          case "error": {
            const code = d.code ?? d.error?.code ?? "";
            const msg = d.message ?? d.error?.message ?? ev.data;
            if (/server_error|overloaded|rate_limit/.test(code)) throw new Error(msg);  // retried
            throw new APIError(400, ev.data, `stream error: ${msg}`);
          }
        }
      }
      if (!final) throw new Error("stream ended before response.completed");
      return final;
    }, { signal: o.signal, sink: o.sink, onAuthError: this.cfg.onAuthError });
    return parseResponse(resp);
  }

  appendUser(t: any[], text: string): void { t.push({ role: "user", content: [{ type: "input_text", text }] }); }

  toolResults(results: { call: ToolCall; output: string }[], note: string): any[] {
    return results.map((r, i) => ({
      type: "function_call_output", call_id: r.call.id,
      output: i === results.length - 1 && note ? `${r.output}\n${note}` : r.output,
    }));
  }

  appendNote(t: any[], note: string): void {
    const last = t[t.length - 1];
    if (last?.type === "function_call_output" && typeof last.output === "string") last.output += `\n${note}`;
    else this.appendUser(t, note);
  }

  validate(t: unknown): string | null {
    if (!Array.isArray(t)) return "transcript must be a JSON array of Responses input items";
    const calls = new Set<string>();
    for (const [i, it] of t.entries()) {
      if (!it || typeof it !== "object") return `item ${i} is not an object`;
      if (it.type === "function_call") calls.add(it.call_id);
      else if (it.type === "function_call_output" && !calls.has(it.call_id)) return `item ${i}: function_call_output ${it.call_id} has no earlier function_call`;
      else if (!it.type && !it.role) return `item ${i} has neither type nor role`;
    }
    return null;
  }
}

/** With store=false nothing on the server refers to output item ids, and a reasoning item without its encrypted
 * content cannot be verified: drop those ids and such reasoning items from what is sent. */
function sendable(items: any[]): any[] {
  return items.filter((it) => !(it?.type === "reasoning" && !it.encrypted_content))
    .map((it) => (it && (it.type === "message" || it.type === "function_call") && "id" in it) ? (({ id, ...rest }) => rest)(it) : it);
}

export function parseResponse(resp: any): TurnResult {
  const items: any[] = [];
  const calls: ToolCall[] = [];
  let text = "";
  for (const it of resp.output ?? []) {
    if (it.type === "reasoning") {
      items.push({ type: "reasoning", id: it.id, summary: it.summary ?? [], encrypted_content: it.encrypted_content });
    } else if (it.type === "message") {
      const { id, status, ...rest } = it;
      items.push(rest);
      for (const c of it.content ?? []) if (c.type === "output_text") text += c.text;
    } else if (it.type === "function_call") {
      const { id, status, ...rest } = it;
      items.push(rest);
      calls.push({ id: it.call_id, name: it.name, args: it.arguments });
    } else items.push(it);
  }
  const u = resp.usage ?? {};
  const usage = zeroUsage();
  usage.input = u.input_tokens ?? 0;
  usage.cached = u.input_tokens_details?.cached_tokens ?? 0;
  usage.output = u.output_tokens ?? 0;
  const stopNote = resp.status === "incomplete" ? `the response was cut off (${resp.incomplete_details?.reason ?? "incomplete"})` : undefined;
  return { items, calls, text, usage, stopNote };
}
