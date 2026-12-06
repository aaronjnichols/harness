// nothing: a coding agent that decides nothing for the model. One bash tool, an editable transcript, a meter.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";
import { Agent } from "./agent.ts";
import { Renderer, jsonEvents, readSecret, c } from "./ui.ts";
import { makeAdapter, NoCredentials } from "./providers/index.ts";
import { APIError } from "./providers/types.ts";
import { registerPrice } from "./meter.ts";
import * as chatgpt from "./auth/chatgpt.ts";
import {
  VERSION, PROVIDERS, DEFAULT_MODEL, KEY_ENV, apiKey, loadAuth, saveAuth, loadSettings, saveSettings,
  newSession, openSession, type ProviderId, type Settings,
} from "./config.ts";

const HELP = `nothing ${VERSION}: a bitter-lesson coding agent (the Freehand harness, arXiv 2612.02442)

Usage
  nothing [prompt]                 interactive session (optionally starting with a prompt)
  nothing -p "task"                run one task to completion and print the final reply
  nothing login [provider]         chatgpt (browser sign-in) | openai | anthropic | opencode-go (API key)
  nothing logout [provider]
  nothing status                   providers, credentials and settings

Options
  -P, --provider <id>      chatgpt | openai | anthropic | opencode-go
  -m, --model <name>       e.g. gpt-6.1-sol, claude-opus-5-5, kimi-k3.1-pro
  -e, --effort <level>     reasoning effort: low | medium | high | xhigh | max (default high)
  -C, --cwd <dir>          working directory for bash (default: current directory)
      --session <dir>      session directory (default ~/.nothing/sessions/<id>)
      --resume <dir>       continue a session from its transcript.json
      --max-turns <n>      stop after n model calls (default: no limit)
      --json               print mode: JSONL events on stdout
      --snapshots          keep a copy of transcript.json for every turn
      --no-reasoning       hide reasoning summaries
      --api <api>          opencode-go: force responses | anthropic | chat
      --manual             login: paste the redirect URL instead of a local callback (remote machines)
  -v, --version
  -h, --help

The model gets one tool, bash, and its own context: the conversation is transcript.json in the session
directory, in the provider's native format, and the model may edit it. Nothing else is decided for it.
bash runs unsandboxed with your permissions and environment: the model can read whatever you can,
API keys in the environment and ~/.nothing/auth.json included. Run it where that is acceptable.
`;

interface Opts {
  provider: ProviderId; model: string; effort: string; cwd: string; session?: string; resume?: string;
  maxTurns?: number; json: boolean; snapshots: boolean; reasoning: boolean; api?: string;
}

function resolveOpts(v: Record<string, any>, settings: Settings): Opts {
  const auth = loadAuth();
  const provider = (v.provider ?? settings.provider ??
    (auth.chatgpt?.refresh_token ? "chatgpt" : apiKey("openai") ? "openai" : apiKey("anthropic") ? "anthropic" : apiKey("opencode-go") ? "opencode-go" : "chatgpt")) as ProviderId;
  if (!PROVIDERS.includes(provider)) die(`unknown provider "${provider}" (choose ${PROVIDERS.join(", ")})`);
  if (v.api && !["responses", "anthropic", "chat"].includes(v.api)) die("--api must be responses, anthropic or chat");
  const model = v.model ?? (settings.provider === provider ? settings.model : undefined) ?? DEFAULT_MODEL[provider];
  return {
    provider, model, effort: v.effort ?? settings.effort ?? "high", cwd: path.resolve(v.cwd ?? process.cwd()),
    session: v.session, resume: v.resume, maxTurns: positiveInt(v["max-turns"], "--max-turns"),
    json: !!v.json, snapshots: !!v.snapshots, reasoning: !v["no-reasoning"], api: v.api,
  };
}

function positiveInt(v: string | undefined, flag: string): number | undefined {
  if (v === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(v)) die(`${flag} must be a positive integer`);
  return Number(v);
}

function die(msg: string, code = 1): never { process.stderr.write(`nothing: ${msg}\n`); process.exit(code); }

function describeError(e: any): string {
  if (e instanceof NoCredentials || e instanceof chatgpt.NeedLogin) return e.message;
  if (e instanceof APIError) {
    let detail = e.body;
    try { const j = JSON.parse(e.body); detail = j.error?.message ?? j.message ?? e.body; } catch { /* raw */ }
    return `API error ${e.status || ""}: ${String(detail).slice(0, 800)}`;
  }
  return e?.cause?.code ? `${e.message} (${e.cause.code})` : String(e?.message ?? e);
}

/** OpenCode Go lists its prices publicly; use them for the meter (best effort). */
async function loadGoPrices(): Promise<void> {
  try {
    const res = await fetch("https://opencode.ai/inference/go/v1/models", { signal: AbortSignal.timeout(3000) });
    const { data } = await res.json() as any;
    for (const m of data ?? []) {
      const t = m.cost?.text;
      if (t?.input?.price != null && t?.output?.price != null) {
        registerPrice(m.id, { input: t.input.price, cached: t.input.cache?.read ?? t.input.price, output: t.output.price });
      }
    }
  } catch { /* the footer shows $? for unpriced models */ }
}

function makeAgent(o: Opts, events: any) {
  const session = o.resume ? openSession(o.resume) : newSession(o.session);
  const adapter = makeAdapter(o.provider, o.model, loadSettings(), o.api);
  return new Agent({ provider: o.provider, model: o.model, effort: o.effort, adapter, session, cwd: o.cwd, events, maxTurns: o.maxTurns, snapshots: o.snapshots });
}

// ---- print mode ----------------------------------------------------------------------------------------------- //
async function printMode(task: string, o: Opts): Promise<void> {
  const renderer = new Renderer({ out: process.stderr as any, err: process.stderr, showReasoning: o.reasoning, spinner: false });
  let agent: Agent;
  try { agent = makeAgent(o, o.json ? jsonEvents(process.stdout) : renderer.events()); } catch (e) { die(describeError(e)); }
  const ac = new AbortController();
  process.on("SIGINT", () => { if (ac.signal.aborted) process.exit(130); ac.abort(); });
  try {
    const r = await agent.run(task, ac.signal);
    renderer.finish();
    const m = agent.meter;
    if (o.json) process.stdout.write(JSON.stringify({ event: "done", reason: r.reason, text: r.text, session: agent.o.session.dir, turns: m.turn, cost_usd: m.cost }) + "\n");
    else {
      process.stdout.write(r.text.endsWith("\n") ? r.text : r.text + "\n");
      process.stderr.write(c.gray(`[nothing] ${r.reason} · ${m.turn} turns · $${m.cost.toFixed(2)} · ${m.minutes().toFixed(1)} min · session ${agent.o.session.dir}\n`, !!process.stderr.isTTY));
    }
    process.exit(r.reason === "done" ? 0 : r.reason === "interrupted" ? 130 : 2);
  } catch (e) { renderer.finish(); die(describeError(e)); }
}

// ---- interactive ---------------------------------------------------------------------------------------------- //
async function interactive(first: string | undefined, o: Opts): Promise<void> {
  const col = !process.env.NO_COLOR && !!process.stdout.isTTY;
  const renderer = new Renderer({ out: process.stdout, err: process.stdout, showReasoning: o.reasoning, spinner: true });
  let agent: Agent | null = null;
  const tilde = (p: string) => p.startsWith(os.homedir()) ? "~" + p.slice(os.homedir().length) : p;

  const banner = () => {
    process.stdout.write(`\n ${c.bold("◯ nothing", col)} ${c.dim(`v${VERSION}`, col)}\n`);
    process.stdout.write(`   ${c.cyan(o.model, col)} ${c.dim(`(${o.effort}) · ${o.provider} · ${tilde(o.cwd)}`, col)}\n`);
    process.stdout.write(c.dim(`   one bash tool · an editable transcript · a meter · /help\n\n`, col));
  };
  const ensureAgent = (): Agent | null => {
    if (agent) return agent;
    try { agent = makeAgent(o, renderer.events()); return agent; }
    catch (e) { process.stdout.write(c.red(`✗ ${describeError(e)}\n`, col)); return null; }
  };

  banner();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY,
    historySize: 500, completer: (line: string) => {
      const cmds = ["/help", "/model", "/provider", "/effort", "/login", "/logout", "/clear", "/status", "/transcript", "/cost", "/exit"];
      const hits = cmds.filter((x) => x.startsWith(line));
      return [line.startsWith("/") ? hits : [], line];
    } });
  readline.emitKeypressEvents(process.stdin);
  const prompt = () => { rl.setPrompt(c.bold("› ", col)); rl.prompt(); };

  let running: AbortController | null = null;
  let lastSigint = 0;
  rl.on("SIGINT", () => {
    if (running) { running.abort(); return; }
    if (rl.line) { (rl as any).line = ""; process.stdout.write("\n"); prompt(); return; }
    if (Date.now() - lastSigint < 1500) { rl.close(); return; }
    lastSigint = Date.now();
    process.stdout.write(c.dim("\n(press ctrl-c again to exit)\n", col)); prompt();
  });
  process.stdin.on("keypress", (_s, key) => { if (running && key?.name === "escape") running.abort(); });

  const say = (s: string) => process.stdout.write(s + "\n");
  const switchTo = (next: Partial<Opts>) => {
    Object.assign(o, next);
    if (!agent) return;
    try {
      const adapter = makeAdapter(o.provider, o.model, loadSettings(), o.api);
      const a: Agent = agent;
      if (adapter.api !== a.o.adapter.api || (next.provider && next.provider !== a.o.provider)) {
        agent = null; say(c.dim("  new session (the transcript format changes with the provider)", col)); return;
      }
      a.configure({ model: o.model, effort: o.effort, adapter });
    } catch (e) { agent = null; say(c.red(`✗ ${describeError(e)}`, col)); }
  };

  const command = async (line: string): Promise<boolean> => {
    const [cmd, ...rest] = line.trim().split(/\s+/);
    const arg = rest.join(" ");
    switch (cmd) {
      case "/exit": case "/quit": return false;
      case "/help":
        say([
          "  /model [name]        show or set the model", "  /provider [id]       chatgpt | openai | anthropic | opencode-go",
          "  /effort [level]      low | medium | high | xhigh | max", "  /login [provider]    sign in or save an API key",
          "  /logout [provider]   remove credentials", "  /clear               start a new session", "  /status              session, model, usage",
          "  /transcript          path of the editable transcript", "  /exit", "", "  end a line with \\ to continue it · esc or ctrl-c interrupts a turn",
        ].join("\n")); break;
      case "/model":
        if (!arg) say(`  ${o.model}`); else { switchTo({ model: arg }); persist(); say(c.dim(`  model: ${o.model}`, col)); }
        break;
      case "/provider": {
        if (!arg) { say(`  ${o.provider}`); break; }
        if (!PROVIDERS.includes(arg as ProviderId)) { say(`  unknown provider; choose ${PROVIDERS.join(", ")}`); break; }
        switchTo({ provider: arg as ProviderId, model: DEFAULT_MODEL[arg as ProviderId] }); persist();
        say(c.dim(`  provider: ${o.provider} · model: ${o.model}`, col)); break;
      }
      case "/effort":
        if (!arg) say(`  ${o.effort}`); else { switchTo({ effort: arg }); persist(); say(c.dim(`  effort: ${o.effort}`, col)); }
        break;
      case "/login": rl.pause(); try { await login(arg || o.provider, false, rl); } catch (e) { say(c.red(`✗ ${describeError(e)}`, col)); } rl.resume(); agent = null; break;
      case "/logout": await logout(arg || o.provider); agent = null; break;
      case "/clear": agent = null; console.clear(); banner(); break;
      case "/status": case "/cost": {
        say(`  ${o.provider} · ${o.model} (${o.effort}) · cwd ${tilde(o.cwd)}`);
        if (agent) {
          say(`  session ${tilde(agent.o.session.dir)}`);
          say(`  ${agent.meter.footer().replace("[harness] ", "")} · ${agent.edits} transcript edits`);
        } else say("  no session yet");
        break;
      }
      case "/transcript": say(agent ? `  ${agent.o.session.transcriptPath}` : "  no session yet"); break;
      default: say(`  unknown command ${cmd}; /help lists them`);
    }
    return true;
  };
  const persist = () => saveSettings({ ...loadSettings(), provider: o.provider, model: o.model, effort: o.effort });

  const runTask = async (text: string) => {
    const a = ensureAgent();
    if (!a) return;
    running = new AbortController();
    try {
      const r = await a.run(text, running.signal);
      renderer.finish();
      if (r.reason === "interrupted") say(c.yellow("  ⎿ interrupted", col));
      if (r.reason === "max_turns") say(c.yellow("  ⎿ stopped at --max-turns", col));
    } catch (e) { renderer.finish(); say(c.red(`✗ ${describeError(e)}`, col)); }
    finally { running = null; }
    say("");
  };

  if (first) await runTask(first);
  prompt();
  let buffer = "";
  for await (const line of rl) {
    if (line.endsWith("\\")) { buffer += line.slice(0, -1) + "\n"; rl.setPrompt(c.dim("… ", col)); rl.prompt(); continue; }
    const text = (buffer + line).trim();
    buffer = "";
    if (!text) { prompt(); continue; }
    if (text.startsWith("/")) { if (!(await command(text))) break; prompt(); continue; }
    await runTask(text);
    prompt();
  }
  rl.close();
  process.exit(0);
}

// ---- login / logout ------------------------------------------------------------------------------------------- //
async function login(provider: string, manual: boolean, rl?: readline.Interface): Promise<void> {
  if (provider === "chatgpt") {
    // The paste prompt races the browser callback; whichever wins, the other is cancelled so no input is swallowed.
    const pending = new AbortController();
    let own: readline.Interface | undefined;
    const ask = (q: string) => new Promise<string | null>((res) => {
      const r = rl ?? (own = readline.createInterface({ input: process.stdin, output: process.stderr }));
      r.resume();
      r.question(q, { signal: pending.signal }, (a) => res(a.trim() || null));
      pending.signal.addEventListener("abort", () => { process.stderr.write("\n"); res(null); }, { once: true });
    });
    let email: string | undefined;
    try { email = await chatgpt.login({ notify: (m) => process.stderr.write(m + "\n"), ask: process.stdin.isTTY ? ask : undefined, manual }); }
    finally { pending.abort(); own?.close(); }
    process.stderr.write(`Signed in with ChatGPT${email ? ` as ${email}` : ""}. Requests now count toward your ChatGPT plan.\n`);
    return;
  }
  if (provider === "claude") throw new Error("Claude subscriptions cannot be used by third-party harnesses; use `nothing login anthropic` with an API key");
  if (!["openai", "anthropic", "opencode-go"].includes(provider)) throw new Error(`unknown provider "${provider}"`);
  const p = provider as "openai" | "anthropic" | "opencode-go";
  const where = { openai: "platform.openai.com/api-keys", anthropic: "platform.claude.com (Settings → API keys)", "opencode-go": "opencode.ai (Console → API keys; needs a Go subscription)" }[p];
  process.stderr.write(`Paste your ${p} API key (from ${where}). It is stored in ~/.nothing/auth.json (mode 600).\n`);
  const k = await readSecret("key: ");
  if (!k) throw new Error("no key entered");
  const a = loadAuth(); a.keys[p] = k; saveAuth(a);
  process.stderr.write(`Saved. ${KEY_ENV[p]} in the environment takes precedence when set.\n`);
}

async function logout(provider: string): Promise<void> {
  if (provider === "chatgpt") { await chatgpt.logout(); process.stderr.write("Signed out of ChatGPT.\n"); return; }
  const a = loadAuth();
  delete a.keys[provider as "openai"];
  saveAuth(a);
  process.stderr.write(`Removed the saved ${provider} key.\n`);
}

function status(): void {
  const a = loadAuth(), s = loadSettings();
  const line = (p: string, ok: boolean, how: string) => process.stdout.write(`  ${ok ? "✓" : "·"} ${p.padEnd(12)} ${how}\n`);
  process.stdout.write(`nothing ${VERSION}\n`);
  line("chatgpt", !!a.chatgpt?.refresh_token, a.chatgpt?.refresh_token ? `signed in${a.chatgpt.email ? ` as ${a.chatgpt.email}` : ""}` : "nothing login chatgpt");
  for (const p of ["openai", "anthropic", "opencode-go"] as const) {
    line(p, !!apiKey(p), process.env[KEY_ENV[p]] ? `${KEY_ENV[p]} set` : a.keys[p] ? "saved key" : `nothing login ${p}`);
  }
  process.stdout.write(`  settings: ${JSON.stringify(s)}\n`);
}

// ---- main ----------------------------------------------------------------------------------------------------- //
async function main() {
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      print: { type: "string", short: "p" }, provider: { type: "string", short: "P" }, model: { type: "string", short: "m" },
      effort: { type: "string", short: "e" }, cwd: { type: "string", short: "C" }, session: { type: "string" },
      resume: { type: "string" }, "max-turns": { type: "string" }, json: { type: "boolean" }, snapshots: { type: "boolean" },
      "no-reasoning": { type: "boolean" }, api: { type: "string" }, manual: { type: "boolean" },
      version: { type: "boolean", short: "v" }, help: { type: "boolean", short: "h" },
    },
  });
  if (v.help) { process.stdout.write(HELP); return; }
  if (v.version) { process.stdout.write(`${VERSION}\n`); return; }
  const [sub, ...args] = positionals;
  if (sub === "login") {
    try { await login(args[0] ?? "chatgpt", !!v.manual); } catch (e) { die(describeError(e)); }
    process.exit(0);
  }
  if (sub === "logout") { await logout(args[0] ?? "chatgpt"); return; }
  if (sub === "status") { status(); return; }

  const o = resolveOpts(v, loadSettings());
  if (!fs.existsSync(o.cwd)) die(`no such directory: ${o.cwd}`);
  if (o.provider === "opencode-go") await loadGoPrices();
  if (v.print !== undefined) {
    let task = v.print;
    if (task === "-" || (!task && !process.stdin.isTTY)) task = fs.readFileSync(0, "utf8");
    if (!task.trim()) die("no task given");
    await printMode(task, o);
    return;
  }
  await interactive(positionals.length ? positionals.join(" ") : undefined, o);
}

main().catch((e) => die(describeError(e)));
