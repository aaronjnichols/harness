// The one tool: bash(command, timeout_s?). Runs `bash -lc` in the working directory; returns combined output and exit code.
import { spawn } from "node:child_process";

export const DEFAULT_TIMEOUT_S = 120;
export const MAX_TIMEOUT_S = 86_400;
// Not a context policy: a safety valve so one runaway command cannot produce a request the API refuses outright.
export const MAX_OUTPUT_CHARS = 2_000_000;

export const TOOL_DESCRIPTION =
  "Run a command with `bash -lc` in the working directory. Returns combined stdout/stderr and the exit code. " +
  `timeout_s: seconds before the command is killed (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S}).`;

export const TOOL_PARAMETERS = {
  type: "object",
  properties: {
    command: { type: "string", description: "The bash command to run." },
    timeout_s: { type: "integer", description: `Timeout in seconds (1-${MAX_TIMEOUT_S}, default ${DEFAULT_TIMEOUT_S}).` },
  },
  required: ["command"],
  additionalProperties: false,
} as const;

export interface BashResult { output: string; exitCode: number | null; timedOut: boolean; aborted: boolean }

export function parseArgs(raw: unknown): { command: string; timeout_s: number } | { error: string } {
  let args: any = raw;
  if (typeof raw === "string") {
    try { args = raw.trim() ? JSON.parse(raw) : {}; } catch { return { error: `arguments are not valid JSON: ${raw.slice(0, 200)}` }; }
  }
  if (!args || typeof args.command !== "string") return { error: "missing required string argument `command`" };
  let t = args.timeout_s ?? DEFAULT_TIMEOUT_S;
  if (typeof t === "string" && /^\d+$/.test(t)) t = Number(t);
  if (!Number.isInteger(t) || t < 1 || t > MAX_TIMEOUT_S) return { error: `timeout_s must be an integer from 1 to ${MAX_TIMEOUT_S}` };
  return { command: args.command, timeout_s: t };
}

export function runBash(command: string, opts: { cwd: string; timeoutS?: number; env?: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<BashResult> {
  const timeoutS = opts.timeoutS ?? DEFAULT_TIMEOUT_S;
  return new Promise((resolve) => {
    const child = spawn("bash", ["-lc", command], {
      cwd: opts.cwd, env: opts.env ?? process.env, detached: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let seen = 0;
    child.stdout.setEncoding("utf8");   // decode per stream so a character split across chunks survives
    child.stderr.setEncoding("utf8");
    const take = (s: string) => {
      seen += s.length;
      if (out.length < MAX_OUTPUT_CHARS) out += s.slice(0, MAX_OUTPUT_CHARS - out.length);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    let timedOut = false, aborted = false;
    const killTree = () => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutS * 1000);
    const onAbort = () => { aborted = true; killTree(); };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) onAbort();
    child.on("error", (e) => { out += `\n${e.message}`; });
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      // Background jobs the command started on purpose (servers, watchers) keep running.
      if (seen > out.length) out += `\n[harness] output cut at ${MAX_OUTPUT_CHARS} characters; ${seen - out.length} more were not kept`;
      resolve({ output: out, exitCode: code, timedOut, aborted });
    };
    child.on("close", (code) => finish(code));
    // A background job that inherited stdout keeps the pipe open after bash exits: stop waiting for it shortly after.
    child.on("exit", (code) => setTimeout(() => finish(code), 250));
  });
}

/** The text the model sees as the tool result. */
export function formatResult(r: BashResult, timeoutS: number): string {
  let s = r.output;
  if (s && !s.endsWith("\n")) s += "\n";
  if (r.timedOut) s += `[timed out after ${timeoutS}s; the process group was killed]\n`;
  else if (r.aborted) s += `[interrupted by the user; the process group was killed]\n`;
  s += `[exit code ${r.exitCode ?? "none"}]`;
  return s;
}
