import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import { PROMPT_TEMPLATE, renderPrompt } from "../src/prompt.ts";
import { Meter, callCost } from "../src/meter.ts";
import { parseArgs, runBash, formatResult } from "../src/bash.ts";
import { parseSSE } from "../src/sse.ts";
import { pkce, parseCallbackUrl, checkIdToken } from "../src/auth/chatgpt.ts";

test("prompt is the paper's ~200-word text with both placeholders", () => {
  const words = PROMPT_TEMPLATE.split(/\s+/).filter(Boolean).length;
  assert.ok(words >= 180 && words <= 230, `word count ${words}`);
  const p = renderPrompt("/s/transcript.json", "an input_image part");
  assert.ok(!p.includes("{transcript_path}") && !p.includes("{image_part}"));
  assert.equal(p.split("/s/transcript.json").length - 1, 2);
  assert.match(p, /^You are a coding agent\./);
  assert.match(p, /reply without calling a tool: that reply ends the task/);
});

test("footer has the paper's exact shape", () => {
  const m = new Meter();
  m.add("gpt-6.1-sol", { input: 10000, cached: 4000, cacheWrite: 0, output: 500 });
  assert.match(m.footer(), /^\[harness\] turn 1 \| context 10500 tokens \| total in 10000 \(cached 4000\) out 500 \| \$\d+\.\d\d \| \d+\.\d min elapsed$/);
});

test("cost uses list prices and the long-context tier", () => {
  // 6000 uncached * $2 + 4000 cached * $0.1 + 500 out * $10, per 1M
  assert.equal(callCost("gpt-6.1-sol", { input: 10000, cached: 4000, cacheWrite: 0, output: 500 })!.toFixed(6), (0.012 + 0.0004 + 0.005).toFixed(6));
  const long = callCost("gpt-6.1-sol", { input: 300000, cached: 0, cacheWrite: 0, output: 0 })!;
  assert.equal(long.toFixed(4), (300000 * 4 / 1e6).toFixed(4));
  assert.equal(callCost("claude-opus-5-5", { input: 1000, cached: 500, cacheWrite: 100, output: 10 })!.toFixed(6), ((400 * 4 + 500 * 0.2 + 100 * 5 + 10 * 20) / 1e6).toFixed(6));
  assert.equal(callCost("unknown-model", { input: 1, cached: 0, cacheWrite: 0, output: 1 }), undefined);
});

test("bash arguments are validated", () => {
  assert.deepEqual(parseArgs('{"command":"ls"}'), { command: "ls", timeout_s: 120 });
  assert.deepEqual(parseArgs({ command: "ls", timeout_s: 5 }), { command: "ls", timeout_s: 5 });
  for (const bad of [{ command: "ls", timeout_s: 0 }, { command: "ls", timeout_s: 86401 }, { command: "ls", timeout_s: 1.5 }, {}, "{nope"]) {
    assert.ok("error" in parseArgs(bad), JSON.stringify(bad));
  }
});

test("bash runs, captures both streams and the exit code", async () => {
  const r = await runBash("echo out; echo err >&2; exit 3", { cwd: os.tmpdir() });
  assert.match(r.output, /out/); assert.match(r.output, /err/);
  assert.equal(r.exitCode, 3);
  assert.match(formatResult(r, 120), /\[exit code 3\]$/);
});

test("bash timeout kills the whole process group", async () => {
  const marker = `nothing-test-${process.pid}-${Date.now()}`;
  const t0 = Date.now();
  const r = await runBash(`sleep 30 & sleep 31; echo ${marker}`, { cwd: os.tmpdir(), timeoutS: 1 });
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(r.timedOut, true);
  assert.match(formatResult(r, 1), /timed out after 1s/);
  const left = execSync(`pgrep -f "sleep 3[01]" || true`).toString().trim();
  assert.equal(left, "");
});

test("bash abort interrupts", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 200);
  const r = await runBash("sleep 20", { cwd: os.tmpdir(), signal: ac.signal });
  assert.equal(r.aborted, true);
});

test("bash returns soon after exit even if a background job holds stdout", async () => {
  const t0 = Date.now();
  const r = await runBash("sleep 5 & echo started", { cwd: os.tmpdir(), timeoutS: 10 });
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0}ms`);
  assert.match(r.output, /started/);
  execSync(`pkill -f "^sleep 5$" || true`);
});

test("SSE parser handles split chunks, multi-line data and CRLF", async () => {
  const text = "event: a\r\ndata: {\"x\":\ndata: 1}\r\n\r\n: comment\ndata: two\n\ndata: [DONE]\n\n";
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3)); c.close(); } });
  const evs = [];
  for await (const e of parseSSE(stream)) evs.push(e);
  assert.deepEqual(evs, [{ event: "a", data: '{"x":\n1}' }, { event: "message", data: "two" }, { event: "message", data: "[DONE]" }]);
});

test("ChatGPT sign-in helpers: PKCE, callback URL, ID token checks", () => {
  const { verifier, challenge } = pkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/); assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(parseCallbackUrl("http://127.0.0.1:1455/auth/callback?code=c&state=s&client_id=x", "s").code, "c");
  assert.equal(parseCallbackUrl("http://127.0.0.1:1455/auth/callback?code=c&state=other", "s").error, "state_mismatch");
  const tok = (claims: any) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
  const good = { iss: "https://auth.openai.com", aud: "cid", exp: Date.now() / 1000 + 600, nonce: "n", sub: "u1", email: "a@b" };
  assert.equal(checkIdToken(tok(good), "cid", "n").sub, "u1");
  assert.throws(() => checkIdToken(tok({ ...good, nonce: "bad" }), "cid", "n"));
  assert.throws(() => checkIdToken(tok({ ...good, aud: "other" }), "cid", "n"));
});

test("credentials file is private and env keys win", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nothing-home-"));
  process.env.NOTHING_HOME = dir;
  const cfg = await import("../src/config.ts");
  cfg.saveAuth({ keys: { openai: "saved" } });
  assert.equal(fs.statSync(path.join(dir, "auth.json")).mode & 0o777, 0o600);
  delete process.env.OPENAI_API_KEY;
  assert.equal(cfg.apiKey("openai"), "saved");
  process.env.OPENAI_API_KEY = "env";
  assert.equal(cfg.apiKey("openai"), "env");
  delete process.env.OPENAI_API_KEY;
  const s = cfg.newSession(path.join(dir, "sess"));
  assert.equal(s.transcriptPath, path.join(dir, "sess", "transcript.json"));
});
