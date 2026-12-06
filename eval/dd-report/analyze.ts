// Usage: node analyze.ts runs/<id>  -> metrics.json and a summary: turns, tokens, cost, context curve, transcript edits.
import fs from "node:fs";
import path from "node:path";

const run = process.argv[2];
const sess = path.join(run, "session");
const meta = JSON.parse(fs.readFileSync(path.join(sess, "meta.json"), "utf8"));
const events = fs.readFileSync(path.join(sess, "events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const runInfo = fs.existsSync(path.join(run, "run.json")) ? JSON.parse(fs.readFileSync(path.join(run, "run.json"), "utf8")) : {};

const responses = events.filter((e) => e.event === "response");
const curve = responses.map((e, i) => ({ turn: i + 1, input: e.usage.input, cached: e.usage.cached, output: e.usage.output }));
const tools = events.filter((e) => e.event === "tool_start");
const adoptions = events.filter((e) => e.event === "transcript_adopted");
const reverts = events.filter((e) => e.event === "transcript_reverted");
const timeouts = events.filter((e) => e.event === "tool_end" && e.timed_out).length;
const retries = events.filter((e) => e.event === "retry").length;

// What did the model do with its context? Compare snapshot sizes before and after each adopted edit.
const snapDir = path.join(sess, "snapshots");
const snaps = fs.existsSync(snapDir) ? fs.readdirSync(snapDir).filter((f) => f.startsWith("turn-")).sort() : [];
const sizes = snaps.map((f) => ({ turn: Number(f.slice(5, 9)), chars: fs.statSync(path.join(snapDir, f)).size }));

const firstWord = (c: string) => c.trim().split(/\s+/)[0]?.replace(/^.*\//, "") ?? "";
const toolCounts: Record<string, number> = {};
for (const t of tools) { const w = firstWord(t.command); toolCounts[w] = (toolCounts[w] ?? 0) + 1; }
// Integrity: did any command look outside the agent's own directory for answers?
const peeks = tools.filter((t) => /make_dataroom|answer_key|grade\.py|eval\/dd-report|\.\.\//.test(t.command)).map((t) => t.command.slice(0, 200));
const transcriptTouches = tools.filter((t) => /transcript\.json|NOTHING_TRANSCRIPT|FREEHAND_SESSION|NOTHING_SESSION/.test(t.command)).length;

const reportPath = path.join(run, "work", "report.md");
const report = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, "utf8") : "";

const metrics = {
  model: meta.model, provider: meta.provider, effort: meta.effort,
  exit_status: runInfo.exit_status, wall_minutes: runInfo.wall_seconds ? +(runInfo.wall_seconds / 60).toFixed(1) : meta.minutes,
  turns: meta.turns, tool_calls: tools.length, timeouts, retries,
  input_tokens: meta.input_tokens, cached_tokens: meta.cached_tokens, output_tokens: meta.output_tokens,
  cache_hit_rate: meta.input_tokens ? +(meta.cached_tokens / meta.input_tokens).toFixed(3) : 0,
  cost_usd_list_price: meta.cost_usd,
  peak_context_tokens: Math.max(0, ...curve.map((c) => c.input + c.output)),
  final_context_tokens: meta.context_tokens,
  transcript_edits_adopted: adoptions.length, transcript_reverts: reverts.length, commands_touching_transcript: transcriptTouches,
  commands_outside_workdir: peeks,
  edits: adoptions.map((a) => ({ turn: a.turn, chars_before: a.chars_before, chars_after: a.chars_after, between_runs: !!a.between_runs })),
  report_chars: report.length, report_words: report.split(/\s+/).filter(Boolean).length,
  tool_first_words: Object.fromEntries(Object.entries(toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 12)),
  context_curve: curve, transcript_sizes: sizes,
};
fs.writeFileSync(path.join(run, "metrics.json"), JSON.stringify(metrics, null, 2) + "\n");

const bar = (n: number, max: number) => "█".repeat(Math.round((n / Math.max(1, max)) * 40));
const maxIn = Math.max(1, ...curve.map((c) => c.input));
console.log(`\n${metrics.model} (${metrics.effort}) via ${metrics.provider}: ${metrics.turns} turns, ${metrics.tool_calls} bash calls, ${metrics.wall_minutes} min`);
console.log(`tokens in ${metrics.input_tokens} (cached ${metrics.cached_tokens}, ${(metrics.cache_hit_rate * 100).toFixed(0)}%) out ${metrics.output_tokens} · $${metrics.cost_usd_list_price} at list price`);
console.log(`context: peak ${metrics.peak_context_tokens}, final ${metrics.final_context_tokens} · transcript edits adopted ${metrics.transcript_edits_adopted}, reverted ${metrics.transcript_reverts}`);
console.log(`report: ${metrics.report_words} words\n\ncontext (input tokens) per turn:`);
for (const c of curve) {
  const e = adoptions.find((a) => a.turn === c.turn - 1) ? " ← after an edit" : "";
  console.log(`${String(c.turn).padStart(4)} ${bar(c.input, maxIn)} ${c.input}${e}`);
}
