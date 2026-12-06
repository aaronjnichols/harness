# Eval: gpt-6.1-sol (high) writes a due diligence report through `nothing`

## Status

**Not yet run against gpt-6.1-sol.** The harness and the eval pipeline are built and checked end to end against a local
mock of the Responses API: run, transcript snapshots, metrics, grading. No credential for a live model was
available in the cloud session that built them. Running it needs a ChatGPT Plus/Pro sign-in, which opens a browser,
or an OpenAI API key. gpt-6.1-sol is not on OpenCode Go.

```sh
nothing login chatgpt
PROVIDER=chatgpt MODEL=gpt-6.1-sol EFFORT=high eval/dd-report/run.sh
```

## Design

**Task** (`task.md`): a buy-side due diligence report for a PE investment committee on *Meridian Fleet Analytics,
Inc.* ("Project Lantern"). It asks for an executive summary and recommendation, verification of the CIM's claims,
risks with evidence, impact and mitigation, and open questions. The prompt does not hint at what is wrong.

**Data room** (`make_dataroom.py`, seeded and deterministic): 19 files across overview, financials, customers,
contracts, legal, people, corporate, security, product usage and tax. The company, its people and its counterparties
are fictional. Two kinds of material:

- **Signal:** the seller's CIM makes six headline claims, each contradicted somewhere in the room, and further issues
  sit in contracts, letters and memos. Some need arithmetic over CSVs: concentration, active vs contracted ARR, NRR
  from the cohort file, and gross margin with hosting moved into COGS.
- **Noise:** a 60,000-row platform event log (~4 MB) and long boilerplate contracts. Reading them naively floods the
  context. This is where Freehand's self-managed context, and the model's own pruning of `transcript.json`, should
  show up.

**Answer key:** 15 planted findings, weighted 1 to 3 (35 points). A few examples:

| | Finding | Where |
|---|---|---|
| F1 | HaulPoint is 18% of ARR; the CIM says no customer is above 10% | ARR CSV + CIM |
| F2 | HaulPoint can terminate on change of control; its term ends Mar 2027 with no auto-renewal | MSA §3, §14 |
| F5 | NRR is about 102% from the cohort file vs 124% claimed | cohort CSV |
| F6 | Hosting is booked in R&D; subscription gross margin is about 71% vs the ~80% shown | P&L + auditor letter |
| F8 | Trackwise patent demand of $9M with suit threatened; management calls it "immaterial" | legal |
| F9 | Undisclosed $6M convertible note repayable at 2x on a sale | corporate |

The full list is in the generated `answer_key.json`. It is written only at grading time, never near the agent.

**Isolation:** the agent works in a fresh temp directory outside this repository, and its transcript lives
outside it too. `metrics.json` records any command that reached for `..`, the generator or the key.

## What is measured

- **Quality:** `grade.json`, a keyword screen per finding (all of a finding's patterns must match within one
  paragraph), weighted out of 35, plus the recommendation. The screen can miss a finding phrased differently or
  credit a passing mention, so the report is also read against the key, with numeric claims checked against the
  data room.
- **Cost:** tokens in, cached and out, the cache hit rate, and list-price dollars. On a ChatGPT plan, that is what
  the tokens would cost on the API.
- **Effort:** turns, bash calls, timeouts chosen, and wall time.
- **Context management:** the input tokens per turn, the peak and final context, and each adopted transcript edit
  (characters before and after, and what was removed, from `snapshots/`). Also any reverts.

## Pipeline check (mock model, not a result)

A scripted mock ran five turns: it listed the data room, pruned its tool outputs by editing `transcript.json`, and
wrote a three-finding report. The pipeline produced all artifacts. The edit was adopted and logged, the grader
credited F1, F2 and F8 (9/35, 25.7%), and no out-of-directory commands were flagged.

## Results

*To be filled in after the live run.*
