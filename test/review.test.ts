// Regression tests for the critic review of 756004e.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync, spawn } from "node:child_process";
import { startMock } from "./mock-server.ts";
import { Agent } from "../src/agent.ts";
import { ChatAdapter } from "../src/providers/chat.ts";
import { ResponsesAdapter } from "../src/providers/responses.ts";
import { runBash } from "../src/bash.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "nothing-rev-"));
const sess = (dir: string) => ({ id: "00000000-0000-4000-8000-000000000002", dir, transcriptPath: path.join(dir, "transcript.json") });
const chat = (url: string) => new ChatAdapter({ baseUrl: `${url}/v1`, headers: async () => ({}) });

test("an edit made between runs is reverted if the API rejects it (422 counts)", async () => {
  const mock = await startMock([{ text: "first" }, { status: 422 }, { text: "second" }]);
  const dir = tmp();
  const a = new Agent({ provider: "x", model: "m", effort: "high", adapter: chat(mock.url), session: sess(dir), cwd: dir });
  await a.run("hello");
  fs.writeFileSync(a.o.session.transcriptPath, JSON.stringify([{ role: "user", content: "BETWEEN" }]));
  const r = await a.run("again");
  await mock.close();
  assert.equal(r.text, "second");
  assert.match(JSON.stringify(mock.requests[1].messages), /BETWEEN/);
  const third = JSON.stringify(mock.requests[2].messages);
  assert.match(third, /hello/); assert.match(third, /again/); assert.match(third, /rejected your edited transcript/);
});

test("a nested nothing run started from bash gets its own session directory", () => {
  const home = tmp(), parent = path.join(home, "parent");
  fs.mkdirSync(parent);
  const env = { ...process.env, NOTHING_HOME: home, NOTHING_SESSION: parent };
  const out = spawnSync(process.execPath, ["--no-warnings", "-e", `import("${path.resolve("src/config.ts")}").then(c => console.log(c.newSession().dir))`], { env });
  assert.notEqual(out.stdout.toString().trim(), parent);
});

test("configure() keeps the meter and the transcript", async () => {
  const mock = await startMock([{ text: "one" }, { text: "two" }]);
  const dir = tmp();
  const a = new Agent({ provider: "x", model: "m1", effort: "high", adapter: chat(mock.url), session: sess(dir), cwd: dir });
  await a.run("q1");
  a.configure({ model: "m2", effort: "low", adapter: chat(mock.url) });
  await a.run("q2");
  await mock.close();
  assert.equal(a.meter.turn, 2);
  assert.equal(mock.requests[1].model, "m2"); assert.equal(mock.requests[1].reasoning_effort, "low");
  assert.match(JSON.stringify(mock.requests[1].messages), /q1/);
  assert.throws(() => a.configure({ adapter: new ResponsesAdapter({ baseUrl: mock.url, headers: async () => ({}) }) }));
});

test("resume restores the transcript and the meter; an invalid transcript is refused", async () => {
  const mock = await startMock([{ text: "one" }, { text: "two" }]);
  const dir = tmp();
  const a = new Agent({ provider: "x", model: "m", effort: "high", adapter: chat(mock.url), session: sess(dir), cwd: dir });
  await a.run("q1");
  const b = new Agent({ provider: "x", model: "m", effort: "high", adapter: chat(mock.url), session: sess(dir), cwd: dir });
  assert.equal(b.meter.turn, 1);
  await b.run("q2");
  await mock.close();
  assert.equal(b.meter.turn, 2);
  assert.match(JSON.stringify(mock.requests[1].messages), /q1.*one.*q2/s);
  fs.writeFileSync(path.join(dir, "transcript.json"), "{nope");
  assert.throws(() => new Agent({ provider: "x", model: "m", effort: "high", adapter: chat("http://x"), session: sess(dir), cwd: dir }), /not valid JSON/);
});

test("an interruption notice comes before the next user message", async () => {
  const mock = await startMock([{ bash: "sleep 5" }, { text: "ok" }]);
  const dir = tmp();
  const a = new Agent({ provider: "x", model: "m", effort: "high", adapter: chat(mock.url), session: sess(dir), cwd: dir });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  assert.equal((await a.run("long task", ac.signal)).reason, "interrupted");
  await a.run("next");
  await mock.close();
  const msgs = JSON.stringify(mock.requests[1].messages);
  assert.ok(msgs.includes("interrupted"));
  assert.ok(msgs.lastIndexOf("interrupted") < msgs.indexOf('"content":"next"'), msgs);
});

test("multi-byte characters survive pipe chunk boundaries", async () => {
  const r = await runBash(`node -e 'process.stdout.write("€".repeat(200000))'`, { cwd: os.tmpdir() });
  assert.equal(r.output, "€".repeat(200000));
});

test("ChatGPT refresh keeps the refresh token when the response does not rotate it", async () => {
  const home = tmp();
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ access_token: "new-access", expires_in: 3600, token_type: "Bearer" }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const code = `
    process.env.NOTHING_HOME=${JSON.stringify(home)}; process.env.NOTHING_AUTH_BASE=${JSON.stringify(base)};
    const cfg = await import(${JSON.stringify(path.resolve("src/config.ts"))});
    const cg = await import(${JSON.stringify(path.resolve("src/auth/chatgpt.ts"))});
    cfg.saveAuth({ keys: {}, chatgpt: { client_id: "cid", access_token: "old", refresh_token: "keep-me", expires_at: 0 } });
    const t = await cg.accessToken();
    console.log(JSON.stringify({ t, rt: cfg.loadAuth().chatgpt.refresh_token }));`;
  const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code]);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  await new Promise((r) => child.on("close", r));
  server.close();
  assert.deepEqual(JSON.parse(out), { t: "new-access", rt: "keep-me" });
});

test("cli rejects a bad --max-turns and --api", () => {
  const env = { ...process.env, NOTHING_HOME: tmp(), OPENAI_API_KEY: "x" };
  const a = spawnSync(process.execPath, ["--no-warnings", "bin/nothing.js", "-P", "openai", "--max-turns", "abc", "-p", "x"], { env });
  assert.equal(a.status, 1); assert.match(a.stderr.toString(), /positive integer/);
  const b = spawnSync(process.execPath, ["--no-warnings", "bin/nothing.js", "-P", "openai", "--api", "soap", "-p", "x"], { env });
  assert.equal(b.status, 1); assert.match(b.stderr.toString(), /--api must be/);
});
