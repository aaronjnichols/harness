---
name: handoff
description: Write end-of-session state to HANDOFF.md and commit. Use when the user says they are done for now, the session is wrapping up, context is getting long, or when completing a task and preparing for the next session. Also use proactively after marking a task complete.
version: 1.0.0
---

Write the end-of-session handoff so the next agent instance can resume without losing context.

## Step 1: Gather current state

- Run `git log --oneline -5` to get the most recent commit
- Read `tasks.json` to identify the active task and overall progress
- Note any decisions made this session that won't be visible in the code or git history

## Step 2: Write HANDOFF.md

```markdown
## Status
[in-progress | blocked | complete]

## Last Commit
[SHA — message]

## Active Task
[task-id: title, or "none" if all complete]

## Context Not in Git
[Decisions made mid-session, dead ends explored, constraints discovered, anything a fresh agent won't find in the code or git history. Be specific — vague notes are useless.]

## Next Action
[Specific recommended first step for the next session. Name the task ID and what exactly to do first.]
```

## Step 3: Commit

Stage and commit `HANDOFF.md` and any uncommitted changes to `tasks.json`.

Commit message: `handoff: [brief description of session progress]`

## Step 4: Confirm to user

Report:
- What was completed this session (task IDs and titles)
- What's next (the top pending task)
- That the handoff is committed and the next session can resume cleanly
