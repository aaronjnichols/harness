# nothing

A terminal coding agent that decides nothing for the model.

`nothing` implements the **Freehand** harness from *Freehand: The Bitter Lesson Comes to Agent Harnesses*
(Zeng et al., [arXiv:2612.02442](https://arxiv.org/abs/2612.02442)). Mainstream harnesses decide a lot on the
model's behalf: workflow prompts, dozens of tools, fixed timeouts, threshold compaction. Freehand removes all of it and
keeps three things:

- **a shell:** exactly one tool, `bash(command, timeout_s?)`, with a timeout the model chooses (1 s to 24 h);
- **its own memory:** the conversation is `transcript.json` in the provider's native format. The model may edit it
  (prune, summarize, reorganize, or insert an image to look at), and whatever the file says is what gets sent next;
- **a meter:** after every turn, one line:
  `[harness] turn 12 | context 48210 tokens | total in 402113 (cached 351870) out 9120 | $0.31 | 6.4 min elapsed`.

The system prompt is the paper's 200-word text, verbatim (`src/prompt.ts`). There are no runtime reminders, no
compaction and no sub-agents. Replying without a tool call ends the task.

## Install

Node 22.18 or later is required. It runs TypeScript directly, so there is no build step, and there are no runtime dependencies.

```sh
git clone <this repo> nothing && cd nothing
npm install -g .          # or: npm link, or run ./bin/nothing.js directly
```

## Sign in

| Provider | Command | Billing |
|---|---|---|
| ChatGPT Plus / Pro | `nothing login chatgpt` | your ChatGPT plan, via OpenAI's [Sign in with ChatGPT for open-source agents](https://developers.openai.com/siwc/token-sharing-open-source) |
| OpenCode Go | `nothing login opencode-go` (or `OPENCODE_API_KEY`) | your Go subscription |
| OpenAI API | `nothing login openai` (or `OPENAI_API_KEY`) | API usage |
| Anthropic API | `nothing login anthropic` (or `ANTHROPIC_API_KEY`) | API usage |

**Claude Pro/Max subscriptions cannot be used.** Anthropic does not allow consumer-subscription sign-in in
third-party harnesses, so Claude models need an API key (or reach them through OpenCode Go, which lists Claude
Haiku 5.5).

ChatGPT sign-in opens your browser and returns to `127.0.0.1:1455`. On a remote machine, run
`nothing login chatgpt` and paste the URL your browser ends up on when the prompt asks for it.

`nothing status` shows what is configured.

## Use

```sh
nothing                                   # interactive session in the current directory
nothing "fix the failing test in src/"    # interactive, starting with a task
nothing -p "summarize this repo" -m gpt-6.1-sol -e high        # one task, final reply on stdout
nothing -p "..." --json > events.jsonl    # JSONL events for scripts
```

| Option | |
|---|---|
| `-P, --provider` | `chatgpt`, `openai`, `anthropic` or `opencode-go` |
| `-m, --model` | defaults: `gpt-6.1-sol` (ChatGPT/OpenAI), `claude-opus-5-5`, `kimi-k3.1-pro` (Go) |
| `-e, --effort` | `low`, `medium`, `high` (the default, as in the paper), `xhigh` or `max` |
| `-C, --cwd` | the working directory for bash |
| `--resume <dir>` | continue a session from its `transcript.json` |
| `--max-turns <n>` | a safety stop (off by default) |
| `--snapshots` | keep `transcript.json` as sent on every turn |

In the interactive session, `/model`, `/provider`, `/effort`, `/login`, `/logout`, `/clear`, `/status`,
`/transcript` and `/exit` are available. Esc or Ctrl-C interrupts a turn. End a line with `\` to continue it.

## How a turn works

1. The harness writes the conversation to `~/.nothing/sessions/<id>/transcript.json`, exactly as it is about to
   send it, then calls the model.
2. It runs the turn's bash calls in order (`bash -lc` in the working directory). `$NOTHING_TRANSCRIPT` and
   `$NOTHING_SESSION` point at the session.
3. If `transcript.json` changed, the model's version replaces the conversation. If the edit is not valid JSON or
   not in the provider's format, it is ignored and the model is told why. If the API rejects an adopted edit
   (HTTP 400/413/422), the harness reverts to the version before the edit and tells the model.
4. It appends the tool results and the meter line, then goes back to step 1. A reply without a tool call ends the task.

The transcript is always in the wire format of the API in use: Responses input items (ChatGPT, OpenAI, and
OpenCode Go's GPT models), Anthropic messages, or Chat Completions messages (other OpenCode Go models). That is
why switching provider mid-session starts a new session.

Each session directory holds `transcript.json`, `meta.json` (model, totals, cost), `events.jsonl` (a log of
every call and command) and, with `--snapshots`, `snapshots/turn-NNNN.json`.

## Fidelity notes

These are the places where `nothing` adds to, or chooses within, the paper's specification:

- **Interactive use.** After a reply, the session waits for your next message instead of exiting. Each message
  continues the same transcript.
- **Anthropic.** Claude Opus 5.5 binds thinking blocks to the exact conversation before them, so a transcript edit
  would otherwise invalidate them. Requests set `prefix_mismatch_behavior: "drop_block"`, which drops the affected
  thinking blocks instead of failing.
- **Output cap.** A single command's output is cut at 2,000,000 characters. This is a safety valve against payloads
  the API would refuse outright, not a context policy.
- **Notices.** When an edit is unusable, when an edit is reverted, or when you interrupt a turn, the harness adds one
  `[harness]` line saying so, next to the meter.
- **Cost.** The figure is at list price. With a subscription it is what the same tokens would cost on the API, not
  what you pay.

## Security

bash runs **unsandboxed** with your user's permissions and environment. The model can read anything you can,
including API keys in the environment and `~/.nothing/auth.json`, and it can change or delete files. Run it
in a container or VM when that matters.

## Evaluation: due diligence report

`eval/dd-report/` asks a model to write a buy-side due diligence report on a fictional company from a synthetic data
room. The data room includes a 60,000-row event log, so the model has a reason to manage its context. Fifteen
red flags are planted in it, and a hidden answer key is regenerated only at grading time.

```sh
nothing login chatgpt
PROVIDER=chatgpt MODEL=gpt-6.1-sol EFFORT=high eval/dd-report/run.sh
```

Each run writes `runs/<id>/` with the report, the session, `metrics.json` (turns, tokens, cost, context curve and
transcript edits) and `grade.json` (a keyword screen against the key; read the report as well). See
[`eval/dd-report/EVALUATION.md`](eval/dd-report/EVALUATION.md).

## Development

```sh
npm run check     # typecheck + 43 tests against a local mock of all three wire formats
```

License: MIT. The ChatGPT sign-in flow follows the MIT-licensed reference implementation in
[microsoft/FreeHand](https://github.com/microsoft/FreeHand). This project is not affiliated with Microsoft, OpenAI,
Anthropic or OpenCode.
