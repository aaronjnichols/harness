// The Freehand loop: send the conversation, run the bash calls, append their results and a one-line meter.
// The conversation is transcript.json in the session directory, in the API's own format; an edit the model
// makes to that file replaces the conversation before the next call.
import fs from "node:fs";
import path from "node:path";
import { renderPrompt } from "./prompt.ts";
import { Meter } from "./meter.ts";
import { formatResult, parseArgs, runBash } from "./bash.ts";
import { Interrupted, isInputRejection, type Adapter, type ToolCall } from "./providers/types.ts";
import type { Session } from "./config.ts";

export interface AgentEvents {
  turnStart?(turn: number): void;
  text?(delta: string): void;
  reasoning?(delta: string): void;
  toolStart?(call: ToolCall, command: string, timeoutS: number): void;
  toolEnd?(call: ToolCall, output: string, exitCode: number | null): void;
  footer?(line: string): void;
  notice?(message: string): void;
  retry?(message: string): void;
}

export interface AgentOptions {
  provider: string; model: string; effort: string;
  adapter: Adapter; session: Session; cwd: string;
  events?: AgentEvents; maxTurns?: number;
  /** Keep a copy of transcript.json as sent on every turn (for evaluations). */
  snapshots?: boolean;
}

export type StopReason = "done" | "interrupted" | "max_turns";

export class Agent {
  readonly o: AgentOptions;
  readonly meter = new Meter();
  prompt: string;
  transcript: any[] = [];
  private written = "";               // exact text of the transcript.json we last wrote
  private revertTo: any[] | null = null; // the transcript as it was before an adopted edit not yet accepted by the API
  private pendingNotes: string[] = [];
  edits = 0;
  reverts = 0;

  constructor(o: AgentOptions) {
    this.o = o;
    this.prompt = renderPrompt(o.session.transcriptPath, o.adapter.imagePart);
    if (fs.existsSync(o.session.transcriptPath)) this.resume();
    this.writeMeta();
  }

  /** Continue a session: its transcript.json (which must suit this provider's format) and its meter. */
  private resume(): void {
    const file = this.o.session.transcriptPath;
    let t: unknown;
    try { t = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e: any) { throw new Error(`cannot resume: ${file} is not valid JSON (${e.message})`); }
    const err = this.o.adapter.validate(t);
    if (err) throw new Error(`cannot resume: ${file} does not fit the ${this.o.adapter.api} format (${err})`);
    this.transcript = t as any[];
    this.written = fs.readFileSync(file, "utf8");
    try {
      const m = JSON.parse(fs.readFileSync(path.join(this.o.session.dir, "meta.json"), "utf8"));
      this.meter.turn = m.turns ?? 0; this.meter.context = m.context_tokens ?? 0;
      this.meter.total = { input: m.input_tokens ?? 0, cached: m.cached_tokens ?? 0, cacheWrite: 0, output: m.output_tokens ?? 0 };
      this.meter.cost = m.cost_usd ?? 0;
      this.meter.startedOffset = (m.minutes ?? 0) * 60_000;
      this.edits = m.transcript_edits ?? 0; this.reverts = m.transcript_reverts ?? 0;
    } catch { /* no meta: the meter starts at zero */ }
  }

  /** Switch model, effort or wire format in place; the meter, the transcript and pending notices carry on. */
  configure(next: { provider?: string; model?: string; effort?: string; adapter?: Adapter }): void {
    if (next.adapter && next.adapter.api !== this.o.adapter.api) throw new Error("the transcript format would change; start a new session");
    Object.assign(this.o, Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)));
    this.prompt = renderPrompt(this.o.session.transcriptPath, this.o.adapter.imagePart);
    this.writeMeta();
  }

  private log(event: string, data: Record<string, unknown> = {}): void {
    fs.appendFileSync(path.join(this.o.session.dir, "events.jsonl"),
      JSON.stringify({ t: new Date().toISOString(), event, turn: this.meter.turn, ...data }) + "\n");
  }

  private writeMeta(extra: Record<string, unknown> = {}): void {
    const m = this.meter;
    fs.writeFileSync(path.join(this.o.session.dir, "meta.json"), JSON.stringify({
      session_id: this.o.session.id, provider: this.o.provider, model: this.o.model, effort: this.o.effort,
      api: this.o.adapter.api, cwd: this.o.cwd, turns: m.turn, context_tokens: m.context,
      input_tokens: m.total.input, cached_tokens: m.total.cached, output_tokens: m.total.output,
      cost_usd: Number(m.cost.toFixed(4)), minutes: Number(m.minutes().toFixed(2)),
      transcript_edits: this.edits, transcript_reverts: this.reverts, ...extra,
    }, null, 2) + "\n");
  }

  /** Writes transcript.json. `beforeCall`: this is exactly what the next model call sends (snapshotted as such). */
  private writeTranscript(beforeCall = false): void {
    this.written = JSON.stringify(this.transcript, null, 1) + "\n";
    fs.writeFileSync(this.o.session.transcriptPath, this.written);
    if (this.o.snapshots) {
      const dir = path.join(this.o.session.dir, "snapshots");
      fs.mkdirSync(dir, { recursive: true });
      const name = beforeCall ? `turn-${String(this.meter.turn + 1).padStart(4, "0")}.json` : "final.json";
      fs.writeFileSync(path.join(dir, name), this.written);
    }
  }

  /** The model's edit of transcript.json, if it made one: the adopted array, or a notice why it was not used. */
  private readEdit(): { items?: any[]; notice?: string } {
    let text: string;
    try { text = fs.readFileSync(this.o.session.transcriptPath, "utf8"); }
    catch { return { notice: "[harness] transcript.json was deleted; the previous transcript is used." }; }
    if (text === this.written) return {};
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch (e: any) {
      return { notice: `[harness] transcript.json was edited but is not valid JSON (${e.message}); the previous transcript is used.` };
    }
    const err = this.o.adapter.validate(parsed);
    if (err) return { notice: `[harness] transcript.json was edited but cannot be used (${err}); the previous transcript is used.` };
    return { items: parsed as any[] };
  }

  /** Run the loop on a user message until the model replies without a tool call. */
  async run(userText: string, signal?: AbortSignal): Promise<{ reason: StopReason; text: string }> {
    const { adapter, events: ev = {} } = this.o;
    if (this.written) {            // the file may have been edited between runs too
      const edit = this.readEdit();
      if (edit.items) {
        this.revertTo = this.transcript;
        this.transcript = edit.items; this.edits++;
        this.log("transcript_adopted", { between_runs: true });
      } else if (edit.notice) this.pendingNotes.push(edit.notice);
    }
    // Notices from before (an interruption, an unusable edit) come ahead of the new message.
    for (const t of [this.transcript, this.revertTo]) {
      if (!t) continue;
      for (const n of this.pendingNotes) adapter.appendNote(t, n);
      adapter.appendUser(t, userText);
    }
    this.pendingNotes = [];
    this.log("user", { text: userText });
    let lastText = "";
    for (;;) {
      if (this.o.maxTurns && this.meter.turn >= this.o.maxTurns) {
        this.writeTranscript();
        return { reason: "max_turns", text: lastText };
      }
      for (const n of this.pendingNotes.splice(0)) adapter.appendNote(this.transcript, n);
      this.writeTranscript(true);
      ev.turnStart?.(this.meter.turn + 1);
      let res;
      try {
        res = await adapter.send(this.prompt, this.transcript, {
          model: this.o.model, effort: this.o.effort, signal, sessionId: this.o.session.id,
          sink: { text: ev.text, reasoning: ev.reasoning, retry: (m) => { this.log("retry", { message: m }); ev.retry?.(m); } },
        });
      } catch (e) {
        if (e instanceof Interrupted || signal?.aborted) {
          this.log("interrupted", { during: "model" });
          this.pendingNotes.push("[harness] the user interrupted your previous turn before it finished.");
          return { reason: "interrupted", text: lastText };
        }
        if (isInputRejection(e) && this.revertTo) {
          const reason = String((e as Error).message).slice(0, 500);
          this.transcript = this.revertTo;
          this.revertTo = null;
          this.reverts++;
          adapter.appendNote(this.transcript, `[harness] the API rejected your edited transcript (${reason}); it was reverted to the version before your edit.`);
          this.log("transcript_reverted", { error: reason });
          ev.notice?.("transcript edit rejected by the API: reverted");
          continue;
        }
        this.log("error", { message: String((e as any)?.message ?? e) });
        throw e;
      }
      this.revertTo = null;
      this.meter.add(this.o.model, res.usage);
      this.transcript.push(...res.items);
      lastText = res.text || lastText;
      this.log("response", { usage: res.usage, calls: res.calls.length, text: res.text.slice(0, 2000), stop: res.stopNote });
      if (res.stopNote) ev.notice?.(res.stopNote);

      if (!res.calls.length) {
        this.writeTranscript();
        this.writeMeta({ last_reply: res.text.slice(0, 4000) });
        ev.footer?.(this.meter.footer());
        return { reason: "done", text: res.text };
      }

      // Run this turn's bash calls in order.
      const results: { call: ToolCall; output: string }[] = [];
      let interrupted = false;
      for (const call of res.calls) {
        if (interrupted || signal?.aborted) { interrupted = true; results.push({ call, output: "[not run: the user interrupted the turn]" }); continue; }
        if (call.name !== "bash") { results.push({ call, output: `[harness] there is no tool named ${call.name}; the only tool is bash.` }); continue; }
        const a = parseArgs(call.args);
        if ("error" in a) { results.push({ call, output: `[harness] invalid bash call: ${a.error}` }); continue; }
        ev.toolStart?.(call, a.command, a.timeout_s);
        this.log("tool_start", { command: a.command, timeout_s: a.timeout_s });
        const r = await runBash(a.command, {
          cwd: this.o.cwd, timeoutS: a.timeout_s, signal,
          env: { ...process.env, NOTHING_SESSION: this.o.session.dir, FREEHAND_SESSION: this.o.session.dir, NOTHING_TRANSCRIPT: this.o.session.transcriptPath },
        });
        const out = formatResult(r, a.timeout_s);
        if (r.aborted) interrupted = true;
        ev.toolEnd?.(call, out, r.exitCode);
        this.log("tool_end", { exit: r.exitCode, timed_out: r.timedOut, chars: out.length });
        results.push({ call, output: out });
      }

      // Adopt an edited transcript, then append this turn's output, the results and the meter line.
      const edit = this.readEdit();
      const notes: string[] = [];
      if (edit.notice) { notes.push(edit.notice); ev.notice?.(edit.notice.replace("[harness] ", "")); this.log("transcript_rejected", { notice: edit.notice }); }
      if (interrupted) notes.push("[harness] the user interrupted this turn.");
      const footer = this.meter.footer();
      notes.push(footer);
      const resultItems = this.o.adapter.toolResults(results, notes.join("\n"));
      if (edit.items) {
        const before = this.transcript.length;
        this.revertTo = [...this.transcript, ...structuredClone(resultItems)];
        this.transcript = [...edit.items, ...res.items, ...resultItems];
        this.edits++;
        this.log("transcript_adopted", { items_before: before, items_after: this.transcript.length, chars_before: JSON.stringify(this.revertTo).length, chars_after: JSON.stringify(this.transcript).length });
        ev.notice?.(`transcript edited by the model: ${before} → ${edit.items.length + res.items.length} items`);
      } else {
        this.transcript.push(...resultItems);
      }
      ev.footer?.(footer);
      this.writeMeta();
      if (interrupted) {
        this.writeTranscript();
        return { reason: "interrupted", text: lastText };
      }
    }
  }
}
