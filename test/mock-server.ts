// A local stand-in for the three APIs: replies follow a script and every request body is recorded.
import http from "node:http";

export type Step = { text: string } | { bash: string | string[]; timeout_s?: number; text?: string } | { status: number; body?: string; times?: number };

export interface Mock { url: string; requests: any[]; paths: string[]; headers: http.IncomingHttpHeaders[]; close(): Promise<void> }

const sse = (res: http.ServerResponse, events: [string, any][]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const [ev, data] of events) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  res.end();
};

export async function startMock(script: Step[], usage = { input: 1000, cached: 400, output: 50 }): Promise<Mock> {
  const requests: any[] = [], paths: string[] = [], headers: http.IncomingHttpHeaders[] = [];
  const steps = [...script];
  let n = 0;
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      requests.push(body); paths.push(req.url ?? ""); headers.push(req.headers);
      const step = steps[0] ?? { text: "done" };
      if ("status" in step) {
        if (!step.times || --step.times <= 0) steps.shift();
        res.writeHead(step.status, { "content-type": "application/json", "retry-after": "0" });
        res.end(step.body ?? JSON.stringify({ error: { message: `mock ${step.status}` } }));
        return;
      }
      steps.shift();
      n++;
      const cmds = "bash" in step ? (Array.isArray(step.bash) ? step.bash : [step.bash]) : [];
      const text = step.text ?? "";
      const timeout = "timeout_s" in step ? step.timeout_s : undefined;
      const args = (c: string) => JSON.stringify(timeout ? { command: c, timeout_s: timeout } : { command: c });
      if (req.url!.endsWith("/responses")) {
        const output: any[] = [{ type: "reasoning", id: `rs_${n}`, summary: [{ type: "summary_text", text: "thinking" }], encrypted_content: `enc${n}` }];
        if (text) output.push({ type: "message", id: `msg_${n}`, status: "completed", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] });
        cmds.forEach((c, i) => output.push({ type: "function_call", id: `fc_${n}_${i}`, status: "completed", call_id: `call_${n}_${i}`, name: "bash", arguments: args(c) }));
        sse(res, [
          ["response.reasoning_summary_text.delta", { type: "response.reasoning_summary_text.delta", delta: "thinking" }],
          ...(text ? [["response.output_text.delta", { type: "response.output_text.delta", delta: text }] as [string, any]] : []),
          ["response.completed", { type: "response.completed", response: { status: "completed", output,
            usage: { input_tokens: usage.input, input_tokens_details: { cached_tokens: usage.cached }, output_tokens: usage.output } } }],
        ]);
      } else if (req.url!.endsWith("/v1/messages")) {
        const ev: [string, any][] = [["message_start", { type: "message_start", message: { usage: { input_tokens: usage.input - usage.cached, cache_read_input_tokens: usage.cached, cache_creation_input_tokens: 0, output_tokens: 1 } } }]];
        let i = 0;
        ev.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "thinking", thinking: "", signature: "" } }]);
        ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "thinking_delta", thinking: "thinking" } }]);
        ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "signature_delta", signature: `sig${n}` } }]);
        ev.push(["content_block_stop", { type: "content_block_stop", index: i++ }]);
        if (text) {
          ev.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "text", text: "" } }]);
          ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "text_delta", text } }]);
          ev.push(["content_block_stop", { type: "content_block_stop", index: i++ }]);
        }
        cmds.forEach((c, k) => {
          const a = args(c);
          ev.push(["content_block_start", { type: "content_block_start", index: i, content_block: { type: "tool_use", id: `toolu_${n}_${k}`, name: "bash", input: {} } }]);
          ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: a.slice(0, 5) } }]);
          ev.push(["content_block_delta", { type: "content_block_delta", index: i, delta: { type: "input_json_delta", partial_json: a.slice(5) } }]);
          ev.push(["content_block_stop", { type: "content_block_stop", index: i++ }]);
        });
        ev.push(["message_delta", { type: "message_delta", delta: { stop_reason: cmds.length ? "tool_use" : "end_turn" }, usage: { output_tokens: usage.output } }]);
        ev.push(["message_stop", { type: "message_stop" }]);
        sse(res, ev);
      } else if (req.url!.endsWith("/chat/completions")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const w = (d: any) => res.write(`data: ${JSON.stringify(d)}\n\n`);
        w({ choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "thinking" } }] });
        if (text) w({ choices: [{ index: 0, delta: { content: text } }] });
        cmds.forEach((c, k) => {
          const a = args(c);
          w({ choices: [{ index: 0, delta: { tool_calls: [{ index: k, id: `call_${n}_${k}`, type: "function", function: { name: "bash", arguments: a.slice(0, 4) } }] } }] });
          w({ choices: [{ index: 0, delta: { tool_calls: [{ index: k, function: { arguments: a.slice(4) } }] } }] });
        });
        w({ choices: [{ index: 0, delta: {}, finish_reason: cmds.length ? "tool_calls" : "stop" }] });
        w({ choices: [], usage: { prompt_tokens: usage.input, prompt_tokens_details: { cached_tokens: usage.cached }, completion_tokens: usage.output } });
        res.end("data: [DONE]\n\n");
      } else { res.writeHead(404); res.end(); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  return { url, requests, paths, headers, close: () => new Promise((r) => server.close(() => r())) };
}
