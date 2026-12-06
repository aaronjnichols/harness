// Terminal rendering shared by the interactive REPL and print mode.
import type { AgentEvents } from "./agent.ts";
import type { ToolCall } from "./providers/types.ts";

const useColor = (s: NodeJS.WriteStream) => !process.env.NO_COLOR && !!s.isTTY;
const esc = (code: string) => (t: string, on: boolean) => (on ? `\x1b[${code}m${t}\x1b[0m` : t);
export const c = {
  dim: esc("2"), bold: esc("1"), italic: esc("3"), cyan: esc("36"), green: esc("32"), red: esc("31"),
  yellow: esc("33"), magenta: esc("35"), gray: esc("90"),
};

const PREVIEW_LINES = 6;

export interface RendererOptions { out: NodeJS.WriteStream; err: NodeJS.WriteStream; showReasoning: boolean; spinner: boolean }

/** Streams one agent run to the terminal: text, reasoning (dim), tool calls with an output preview, the meter line. */
export class Renderer {
  readonly o: RendererOptions;
  private col: boolean;
  private mode: "none" | "text" | "reasoning" = "none";
  private spin?: NodeJS.Timeout;
  private spinStart = 0;
  private spinLabel = "";

  constructor(o: RendererOptions) { this.o = o; this.col = useColor(o.err); }

  private w(s: string) { this.o.err.write(s); }

  private startSpinner(label: string) {
    if (!this.o.spinner || !this.o.err.isTTY) return;
    this.stopSpinner();
    const frames = ["·", "✢", "✳", "✶", "✻", "✽"];
    let i = 0;
    this.spinStart = Date.now(); this.spinLabel = label;
    this.spin = setInterval(() => {
      const secs = Math.floor((Date.now() - this.spinStart) / 1000);
      this.w(`\r\x1b[2K${c.magenta(frames[i++ % frames.length], this.col)} ${c.dim(`${this.spinLabel} ${secs}s · esc to interrupt`, this.col)}`);
    }, 120);
  }

  stopSpinner() {
    if (this.spin) { clearInterval(this.spin); this.spin = undefined; this.w("\r\x1b[2K"); }
  }

  private endBlock() {
    if (this.mode !== "none") { (this.mode === "text" ? this.o.out : this.o.err).write("\n"); this.mode = "none"; }
  }

  events(): AgentEvents {
    return {
      turnStart: () => { this.startSpinner("thinking"); },
      reasoning: (d) => {
        if (!this.o.showReasoning || !d) return;
        this.stopSpinner();
        if (this.mode !== "reasoning") { this.endBlock(); this.w(c.gray("✻ ", this.col)); this.mode = "reasoning"; }
        this.w(c.gray(c.italic(d.replace(/\n(?=.)/g, "\n  "), this.col), this.col));
      },
      text: (d) => {
        this.stopSpinner();
        if (this.mode !== "text") { this.endBlock(); this.o.out.write(c.bold("⏺ ", useColor(this.o.out))); this.mode = "text"; }
        this.o.out.write(d.replace(/\n(?=.)/g, "\n  "));
      },
      toolStart: (_call: ToolCall, command: string, timeoutS: number) => {
        this.stopSpinner(); this.endBlock();
        const lines = command.split("\n");
        const head = lines[0].length > 160 ? lines[0].slice(0, 160) + "…" : lines[0];
        const more = lines.length > 1 ? c.dim(` (+${lines.length - 1} lines)`, this.col) : "";
        const t = timeoutS !== 120 ? c.dim(` timeout ${timeoutS}s`, this.col) : "";
        this.w(`${c.green("⏺", this.col)} ${c.bold("bash", this.col)} ${c.cyan(head, this.col)}${more}${t}\n`);
        this.startSpinner("running");
      },
      toolEnd: (_call: ToolCall, output: string, code: number | null) => {
        this.stopSpinner();
        const lines = output.replace(/\n?\[exit code [^\]]*\]$/, "").split("\n").filter((l, i, a) => !(i === a.length - 1 && l === ""));
        const shown = lines.slice(0, PREVIEW_LINES);
        const mark = code === 0 ? "" : c.red(` exit ${code ?? "killed"}`, this.col);
        if (!lines.length || (lines.length === 1 && !lines[0])) this.w(c.dim("  ⎿  (no output)", this.col) + mark + "\n");
        shown.forEach((l, i) => this.w(c.dim(`${i === 0 ? "  ⎿  " : "     "}${l.length > 200 ? l.slice(0, 200) + "…" : l}`, this.col) + (i === 0 ? mark : "") + "\n"));
        if (lines.length > PREVIEW_LINES) this.w(c.dim(`     … +${lines.length - PREVIEW_LINES} lines`, this.col) + "\n");
      },
      footer: (line) => { this.stopSpinner(); this.endBlock(); this.w(c.gray(line, this.col) + "\n"); },
      notice: (m) => { this.stopSpinner(); this.endBlock(); this.w(c.yellow(`⚠ ${m}`, this.col) + "\n"); },
      retry: (m) => { this.stopSpinner(); this.endBlock(); this.w(c.yellow(`↻ ${m}`, this.col) + "\n"); this.startSpinner("waiting"); },
    };
  }

  finish() { this.stopSpinner(); this.endBlock(); }
}

/** JSONL events for scripts (`nothing -p --json`). */
export function jsonEvents(out: NodeJS.WriteStream): AgentEvents {
  const emit = (event: string, data: Record<string, unknown>) => out.write(JSON.stringify({ event, ...data }) + "\n");
  return {
    turnStart: (turn) => emit("turn_start", { turn }),
    text: (delta) => emit("text", { delta }),
    reasoning: (delta) => emit("reasoning", { delta }),
    toolStart: (call, command, timeout_s) => emit("tool_start", { id: call.id, command, timeout_s }),
    toolEnd: (call, output, exit_code) => emit("tool_end", { id: call.id, output, exit_code }),
    footer: (line) => emit("footer", { line }),
    notice: (message) => emit("notice", { message }),
    retry: (message) => emit("retry", { message }),
  };
}

/** Read a line without echoing it (API keys). */
export function readSecret(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    process.stderr.write(prompt);
    if (!input.isTTY) {
      let buf = "";
      input.setEncoding("utf8");
      const onData = (d: string) => { buf += d; const i = buf.indexOf("\n"); if (i >= 0) { input.off("data", onData); input.pause(); resolve(buf.slice(0, i).trim()); } };
      input.on("data", onData); input.resume();
      return;
    }
    let s = "";
    input.setRawMode(true); input.resume(); input.setEncoding("utf8");
    const onData = (ch: string) => {
      for (const k of ch) {
        if (k === "\r" || k === "\n") { done(); resolve(s.trim()); return; }
        if (k === "\u0003") { done(); reject(new Error("cancelled")); return; }
        if (k === "\u007f" || k === "\b") s = s.slice(0, -1); else s += k;
      }
    };
    const done = () => { input.off("data", onData); input.setRawMode(false); input.pause(); process.stderr.write("\n"); };
    input.on("data", onData);
  });
}
