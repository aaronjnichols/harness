import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync, spawn } from "node:child_process";
import { startMock, type Step } from "./mock-server.ts";
import { Agent } from "../src/agent.ts";
import { ResponsesAdapter } from "../src/providers/responses.ts";
import { AnthropicAdapter } from "../src/providers/anthropic.ts";
import { ChatAdapter } from "../src/providers/chat.ts";
import type { Adapter } from "../src/providers/types.ts";

const FOOTER = /\[harness\] turn \d+ \| context \d+ tokens \| total in \d+ \(cached \d+\) out \d+ \| \$\d+\.\d\d \| \d+\.\d min elapsed/g;
const headers = async () => ({ authorization: "Bearer test" });
const KINDS: Record<string, (url: string) => Adapter> = {
  responses: (url) => new ResponsesAdapter({ baseUrl: `${url}/v1`, headers }),
  anthropic: (url) => new AnthropicAdapter({ baseUrl: url, headers }),
  chat: (url) => new ChatAdapter({ baseUrl: `${url}/v1`, headers }),
};

function tmp(): string { return fs.mkdtempSync(path.join(os.tmpdir(), "nothing-loop-")); }

async function run(kind: string, script: Step[], task = "original task", model = "gpt-6.1-sol") {
  const mock = await startMock(script);
  const dir = tmp();
  const session = { id: "00000000-0000-4000-8000-000000000001", dir, transcriptPath: path.join(dir, "transcript.json") };
  const agent = new Agent({ provider: kind, model, effort: "high", adapter: KINDS[kind](mock.url), session, cwd: dir, snapshots: true });
  const r = await agent.run(task);
  await mock.close();
  const sent = mock.requests.map((b) => JSON.stringify(b.input ?? b.messages));
  return { r, agent, mock, sent, dir };
}

// A node one-liner run through bash that rewrites the transcript file (string replace on its JSON text).
const editCmd = (from: string, to: string) =>
  `node -e 'const fs=require("fs"),f=process.env.NOTHING_TRANSCRIPT;fs.writeFileSync(f,fs.readFileSync(f,"utf8").split(${JSON.stringify(from)}).join(${JSON.stringify(to)}))'`;

for (const kind of Object.keys(KINDS)) {
  test(`${kind}: tool call, result with footer, then a final reply ends the loop`, async () => {
    const { r, agent, mock, sent, dir } = await run(kind, [{ bash: "echo hello-from-bash" }, { text: "all done" }]);
    assert.equal(r.reason, "done"); assert.equal(r.text, "all done");
    assert.equal(mock.requests.length, 2);
    assert.match(sent[1], /hello-from-bash/);
    assert.equal((sent[1].match(FOOTER) ?? []).length, 1, "one footer after the first turn");
    assert.equal(agent.meter.turn, 2);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "transcript.json"), "utf8"));
    assert.match(JSON.stringify(saved), /all done/);
    // only one tool, named bash; the prompt points at this session's transcript
    const b = mock.requests[0];
    const tools = b.tools;
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name ?? tools[0].function.name, "bash");
    const prompt = b.instructions ?? b.system?.[0]?.text ?? b.messages[0].content;
    assert.ok(prompt.includes(path.join(dir, "transcript.json")));
    assert.deepEqual(fs.readdirSync(path.join(dir, "snapshots")).sort(), ["final.json", "turn-0001.json", "turn-0002.json"]);
  });

  test(`${kind}: an edit of transcript.json replaces the conversation`, async () => {
    const { r, mock, agent } = await run(kind, [{ bash: editCmd("original task", "EDITED TASK") }, { text: "ok" }]);
    assert.equal(r.reason, "done");
    const b = mock.requests[1];
    const first = JSON.stringify((b.input ?? b.messages).find((m: any) => m.role === "user"));
    assert.match(first, /EDITED TASK/);
    assert.doesNotMatch(first, /original task/);
    assert.equal(agent.edits, 1);
  });

  test(`${kind}: a malformed edit is not used and the model is told`, async () => {
    const { sent } = await run(kind, [{ bash: `echo '{broken' > "$NOTHING_TRANSCRIPT"` }, { text: "ok" }]);
    assert.match(sent[1], /original task/);
    assert.match(sent[1], /not valid JSON/);
  });

  test(`${kind}: an edit the API rejects is reverted with a notice`, async () => {
    const { r, sent, agent } = await run(kind, [{ bash: editCmd("original task", "BAD EDIT") }, { status: 400 }, { text: "recovered" }]);
    assert.equal(r.text, "recovered");
    assert.match(sent[1], /BAD EDIT/);
    assert.match(sent[2], /original task/);
    assert.match(sent[2], /rejected your edited transcript/);
    assert.equal(agent.reverts, 1);
  });

  test(`${kind}: parallel calls run in order; the footer follows the last result only`, async () => {
    const { sent } = await run(kind, [{ bash: ["echo first-out", "echo second-out"] }, { text: "ok" }]);
    const s = sent[1];
    assert.ok(s.indexOf("first-out") < s.indexOf("second-out"));
    assert.equal((s.match(FOOTER) ?? []).length, 1);
    assert.ok(s.indexOf("second-out") < s.search(FOOTER));
  });

  test(`${kind}: rate limits and server errors are retried`, async () => {
    const { r, mock } = await run(kind, [{ status: 429, times: 2 }, { status: 503 }, { text: "fine" }]);
    assert.equal(r.text, "fine");
    assert.equal(mock.requests.length, 4);
  });
}

test("responses: an image part the model adds to the transcript is sent next turn", async () => {
  const add = `node -e 'const fs=require("fs"),f=process.env.NOTHING_TRANSCRIPT,t=JSON.parse(fs.readFileSync(f));t.push({role:"user",content:[{type:"input_image",image_url:"data:image/png;base64,iVBORw0KGgo="}]});fs.writeFileSync(f,JSON.stringify(t))'`;
  const { sent } = await run("responses", [{ bash: add }, { text: "I see it" }]);
  assert.match(sent[1], /input_image/);
});

test("responses: ids are stripped and encrypted reasoning is kept, store=false", async () => {
  const { mock } = await run("responses", [{ bash: "true" }, { text: "ok" }]);
  const b = mock.requests[1];
  assert.equal(b.store, false);
  assert.deepEqual(b.include, ["reasoning.encrypted_content"]);
  assert.equal(b.reasoning.effort, "high");
  const fc = b.input.find((i: any) => i.type === "function_call");
  assert.ok(fc && !("id" in fc));
  assert.ok(b.input.find((i: any) => i.type === "reasoning" && i.encrypted_content === "enc1"));
  assert.equal(mock.headers[0]["session_id"], "00000000-0000-4000-8000-000000000001");
});

test("anthropic: thinking blocks and signatures are replayed; drop_block on edited history", async () => {
  const { mock } = await run("anthropic", [{ bash: "true" }, { text: "ok" }], "task", "claude-opus-5-5");
  const b = mock.requests[1];
  assert.deepEqual(b.thinking.block_binding, { prefix_mismatch_behavior: "drop_block" });
  assert.equal(b.output_config.effort, "high");
  assert.match(String(mock.headers[1]["anthropic-beta"]), /thinking-binding-controls/);
  const asst = b.messages[1];
  assert.equal(asst.content[0].type, "thinking"); assert.equal(asst.content[0].signature, "sig1");
  assert.equal(asst.content[1].type, "tool_use"); assert.deepEqual(asst.content[1].input, { command: "true" });
  const user = b.messages[2];
  assert.equal(user.content[0].type, "tool_result");
  assert.equal(user.content.at(-1).type, "text");
});

test("timeouts set by the model are honoured", async () => {
  const t0 = Date.now();
  const { sent } = await run("chat", [{ bash: "sleep 10", timeout_s: 1 }, { text: "ok" }]);
  assert.ok(Date.now() - t0 < 5000);
  assert.match(sent[1], /timed out after 1s/);
});

test("cli: nothing -p --json runs a task end to end and exits 0", async () => {
  const mock = await startMock([{ bash: "echo cli-ok" }, { text: "finished" }]);
  const home = tmp();
  const env = { ...process.env, NOTHING_HOME: home, OPENAI_API_KEY: "sk-test", NOTHING_OPENAI_BASE_URL: `${mock.url}/v1` };
  const child = spawn(process.execPath, ["--no-warnings", "bin/nothing.js", "-P", "openai", "-p", "say hi", "--json", "--session", path.join(home, "s")], { env });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const code = await new Promise((r) => child.on("close", r));
  await mock.close();
  assert.equal(code, 0);
  const events = out.trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(events.find((e) => e.event === "tool_start" && e.command === "echo cli-ok"));
  const done = events.at(-1);
  assert.equal(done.event, "done"); assert.equal(done.text, "finished"); assert.equal(done.turns, 2);
  assert.ok(fs.existsSync(path.join(home, "s", "transcript.json")));
  assert.ok(fs.existsSync(path.join(home, "s", "meta.json")));
});

test("cli: --help, --version, and a clear error without credentials", () => {
  const home = tmp();
  const env = { ...process.env, NOTHING_HOME: home, OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "", OPENCODE_API_KEY: "" };
  const h = spawnSync(process.execPath, ["--no-warnings", "bin/nothing.js", "--help"], { env });
  assert.equal(h.status, 0); assert.match(h.stdout.toString(), /nothing -p "task"/);
  const v = spawnSync(process.execPath, ["--no-warnings", "bin/nothing.js", "--version"], { env });
  assert.equal(v.stdout.toString().trim(), "0.1.0");
  const e = spawnSync(process.execPath, ["--no-warnings", "bin/nothing.js", "-P", "anthropic", "-p", "x"], { env });
  assert.equal(e.status, 1); assert.match(e.stderr.toString(), /nothing login anthropic/);
});
