---
name: start
description: Initialize the agentic harness for a new project. Use when the user describes a project they want to build and tasks.json does not yet exist, or when the user says "start", "set up", "initialize the harness", or "let's begin". Generates tasks.json from a project brief using a Plan subagent, writes HANDOFF.md, and makes the initial commit.
version: 1.0.0
---

Initialize the agentic harness for this project. Generates `tasks.json` from the project brief, writes a starter `HANDOFF.md`, and makes the initial git commit.

**Project Brief:** $ARGUMENTS

---

## Step 1: Check for a brief

If `$ARGUMENTS` is empty, stop and ask the user to provide a project brief: `/start <description of what to build>`. Do not proceed without one.

## Step 2: Understand existing state

If source files already exist in this directory (beyond `CLAUDE.md`, `tasks.json`, `HANDOFF.md`, `memory/`, `.claude/`, `.git/`), read the key ones to understand what has already been built. This context goes into the Plan subagent prompt.

## Step 3: Generate the task list via Plan subagent

Spawn a **Plan** subagent with the following prompt (fill in the bracketed parts):

> You are a technical project planner. Generate a comprehensive task breakdown for the project described below.
>
> **Project brief:** [insert $ARGUMENTS here]
>
> **Existing state:** [insert summary of any existing code, or "none — greenfield project"]
>
> **Rules:**
> - Each task must be completable in one focused work session — meaningful but bounded
> - Every task description must include how to verify it is done (not just what to do)
> - Map dependencies accurately — nothing should be marked as having no dependencies if it relies on setup tasks
> - Cover the full arc: environment setup, core features, integration, testing, polish
> - Prefer 10–30 well-scoped tasks over 100 micro-tasks or 5 mega-tasks
> - Priority: setup and foundation = high, core features = high or medium, polish and nice-to-haves = low
> - IDs are sequential: task-001, task-002, etc.
>
> Return a JSON array only — no explanation, no markdown fences, just the raw JSON array. Each task must match this schema exactly:
>
> ```
> {
>   "id": "task-001",
>   "title": "short imperative title",
>   "description": "what to do and how to verify it is complete",
>   "status": "pending",
>   "priority": "high | medium | low",
>   "depends_on": [],
>   "source": "init",
>   "created_session": "YYYY-MM-DD",
>   "branch": null,
>   "commit": null,
>   "review": null,
>   "notes": ""
> }
> ```

## Step 4: Write tasks.json

Take the Plan subagent's JSON array and write `tasks.json`:

```json
{
  "project": "[short project name extracted from the brief]",
  "created": "[today's date ISO format]",
  "tasks": [/* insert array from Plan subagent */]
}
```

If `tasks.json` already exists, ask the user before overwriting — they may want to append instead.

## Step 5: Write HANDOFF.md

```markdown
## Status
pending

## Last Commit
none

## Active Task
none

## Context Not in Git
Project initialized from brief: [insert $ARGUMENTS here]

## Next Action
Review tasks.json, confirm the task breakdown looks right, then begin task-001.
```

## Step 6: Git commit

If this is not already a git repo, run `git init`.

Stage and commit all harness files (`CLAUDE.md`, `tasks.json`, `HANDOFF.md`, `.claude/`) plus any existing project files.

Commit message: `init: harness initialized — [project name]`

## Step 7: Report to user

Show:
- Total task count
- A brief grouped summary (e.g. "5 setup tasks, 12 feature tasks, 4 polish tasks")
- The first recommended task to begin
- A reminder that tasks can be added at any time as work evolves
