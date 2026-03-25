# Harness

This project uses an agentic harness for multi-session development. All work is tracked in `tasks.json` and `HANDOFF.md`. Follow these protocols exactly — they exist so any new agent instance can pick up where the last one left off.

## Session Startup

At the start of every session, before doing any work:

1. Read `HANDOFF.md` if it exists
2. Read `tasks.json`
3. Run `git log --oneline -10`
4. Identify: what was in-progress, what's unblocked, what's next
5. Briefly summarize the current state to the user

## Task Selection

- If any task has `status: "in-progress"`, resume it first
- Otherwise, pick the highest-priority `pending` task whose `depends_on` tasks are all `complete`
- Never work on more than one task at a time unless explicitly spawning parallel subagents
- If all remaining tasks are blocked, report to the user and ask how to proceed

## Working Protocol

When **starting** a task:
- Update its `status` to `"in-progress"` in `tasks.json`

When **completing** a task:
- Test it before marking done — do not self-declare completion without verification
- Commit all changes with a descriptive message referencing the task ID (e.g. `task-003: add user auth`)
- Update `status` to `"complete"`, set `commit` to the SHA
- Write `HANDOFF.md`

## Adding Tasks

**Always add to `tasks.json` before doing untracked work.** Nothing happens off the books.

| Situation | Action |
|---|---|
| You discover required work not in the task list | Add it with `"source": "agent-discovered"` |
| User requests something new mid-session | Add it with `"source": "user"` |
| A task turns out to be multiple subtasks | Decompose it in place, mark parent `status: "container"` |
| A review surfaces issues | Add fix tasks with `"source": "review"` |

After adding tasks, re-evaluate priority and dependency ordering before continuing.

## Subagent Usage

**Spawn subagents for:**
- **Independent parallel tasks** — use the `Agent` tool with `isolation: "worktree"`. Each worker receives only its task spec, reads `tasks.json` and recent git history, and works independently with no prior conversation context.
- **Critical review** — spawn an isolated critic agent with only the artifact (diff or plan) plus a rubric. No conversation context. It returns structured feedback: `{ passed, issues: [{ severity, description }] }`.
- **Broad codebase exploration** — use the `Explore` subagent
- **Architectural planning** — use the `Plan` subagent

**Do not spawn subagents** for simple, directed tasks you can complete in a few tool calls.

When dispatching parallel workers, update each task's `status` to `"in-progress"` and set `branch` to its worktree branch before dispatching.

## Session End

Before ending any session, write `HANDOFF.md`:

```markdown
## Status
[in-progress | blocked | complete]

## Last Commit
[SHA — message]

## Active Task
[task-id: title]

## Context Not in Git
[Decisions made mid-session, dead ends explored, constraints discovered — anything a fresh agent won't find in the code or git history]

## Next Action
[Specific recommended first step for the next session]
```

## Memory

Cross-session learnings (architectural decisions, conventions, constraints) go in `memory/`. See `memory/MEMORY.md` for the index. Task state goes in `tasks.json` — not in memory.

## Skills

These skills are auto-triggered by Claude when relevant, and can also be invoked directly by the user.

- `/start` — agentically generate `tasks.json` from a project brief, write starter `HANDOFF.md`, make initial commit. Triggers when the user describes a new project and `tasks.json` does not exist.
- `/handoff` — write end-of-session `HANDOFF.md` and commit. Triggers when wrapping up a session or after completing a task.
- `/review` — spawn an isolated critic agent on current work. Triggers after significant code is written or before marking a task complete.

## tasks.json Schema

```json
{
  "project": "project name",
  "created": "ISO date",
  "tasks": [
    {
      "id": "task-001",
      "title": "short title",
      "description": "what needs to be done and how to verify it is done",
      "status": "pending | in-progress | review | complete | blocked | container",
      "priority": "high | medium | low",
      "depends_on": [],
      "source": "init | user | agent-discovered | review",
      "created_session": "ISO date",
      "branch": null,
      "commit": null,
      "review": null,
      "notes": ""
    }
  ]
}
```
