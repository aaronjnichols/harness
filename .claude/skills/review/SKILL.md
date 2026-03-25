---
name: review
description: Spawn an isolated critic agent to review the current work. Use after significant code has been written, when the user asks for a review or critique, proactively before marking a task complete, or when something feels off about the current implementation. The critic has no conversation context — it only sees the artifact and rubric.
version: 1.0.0
context: fork
---

Spawn an isolated critic agent to review the current work. The critic receives only the artifact and a rubric — no conversation history — so its feedback is unbiased.

**Review target:** $ARGUMENTS (if empty, review the most recent changes via `git diff HEAD~1`)

## Step 1: Gather the artifact

Collect what will be sent to the critic:
- Run `git diff HEAD~1` for recent changes, or read the specific file(s) if $ARGUMENTS names them
- Note the task ID and description from `tasks.json` for the current task

## Step 2: Spawn the critic

Spawn a **general-purpose** subagent with the following prompt — do not include any prior conversation context:

> You are a critical code reviewer. Your job is to find problems, not to be encouraging.
>
> **Task being reviewed:** [task ID and description from tasks.json]
>
> **Artifact:**
> ```
> [insert diff or file content here]
> ```
>
> **Review against these criteria:**
> 1. Does the implementation actually complete what the task description requires?
> 2. Does it meet the verification criteria stated in the task description?
> 3. Are there bugs, edge cases, or error conditions not handled?
> 4. Is anything over-engineered or under-engineered for the task scope?
> 5. Are there security concerns (injection, auth, data exposure)?
> 6. Does anything contradict decisions or constraints visible in the surrounding code?
>
> Return your review as JSON:
> ```json
> {
>   "passed": true | false,
>   "verdict": "one sentence summary",
>   "issues": [
>     {
>       "severity": "critical | major | minor",
>       "description": "specific, actionable description of the issue"
>     }
>   ],
>   "recommendation": "approve | revise | rework"
> }
> ```
>
> If there are no issues, return an empty issues array and passed: true. Do not invent problems.

## Step 3: Act on the result

- If `passed: true` and `recommendation: approve`: mark the task `status: "complete"` in tasks.json, note the review result in the task's `review` field, proceed.
- If `recommendation: revise`: address the issues, then re-run `/review` before marking complete.
- If `recommendation: rework`: discuss with the user before proceeding — the task scope or approach may need revisiting.

## Step 4: Report to user

Show the full critic output, then state clearly what action you're taking based on the recommendation.
