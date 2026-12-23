---
name: cosmo-tasks
description: Break requirements (and any design the workspace has) into small, ordered, agent-ready tasks linked to requirement ids, without duplicating existing tasks. Use when the user asks to plan the work, create tasks or a backlog, or split a feature.
references: workspace, principles
metadata:
  short-description: split work into tasks on the board
---

# cosmo-tasks

Break the requirements, and whatever design the workspace has, into small tasks an agent can
finish in one session. Tasks live in `.cosmo/tasks.json` (format in `references/workspace.md`);
the Plan shows them next to the requirements they implement. Read the file directly, but change it
only with `cosmo task` (below): it locks the file, so the app and other agents adding tasks at the
same time never lose each other's work. Never write `.cosmo/tasks.json` yourself.

## Steps

1. Read `.cosmo/intent.md`, `.cosmo/requirements.json` and `.cosmo/tasks.json` — the existing tasks
   matter most: **never add a task that already exists**. If a requirement is already covered,
   at most add its id to that task's `requirements` (only for tasks still `todo`).
2. Read what exists of the optional design: diagrams (`diagrams/`, `.cosmo/diagrams/`), contracts
   (`contracts/`), screens (`.cosmo/ui/`), and documents in `docs/` — `security.md` (open `SEC-n`
   findings of high severity become tasks ahead of features), `standards.md` (`GAP-n` items),
   `design-principles.md` (`DR-n` findings and team rules), `cicd.md`. Skim the code layout if there
   is code. Read the Manifest (`.cosmo/manifest.md`) if it exists.
3. Plan vertical slices: each task delivers something usable end to end (storage + logic + API or
   UI for one capability) rather than "write all models". Roughly 1–4 hours of human work,
   a handful of files.
4. Order: foundation first (scaffold, database, auth, CI if there is none), then high-severity
   security fixes, then features by priority (Must → Should → Could; never `wont`), then gaps and
   review fixes. Add the tasks in that order: `cosmo task add` gives each a later `created` than
   the ones before it, and the Plan lists them that way.
5. For each task:
   - `title`: imperative, specific, at most 80 characters ("Add the reorder button to past orders").
   - `detail` (Markdown): **Goal** in one or two sentences; **Related** — requirement ids, diagram files and node ids, code paths, and the
     `SEC-n` / `GAP-n` / `DR-n` / `P-…` ids the task must honour (security controls listed in the
     touched diagram nodes' `data.security` are criteria).
   - `criteria` (`--accept "…"`, once for each): what is true when it is done, each one sentence an
     agent and the user can check.
   - `needs` (`--needs <id>,<id>`): only the tasks it cannot start without. Tasks that can be done side
     by side do not name each other: the user starts several at once.
   - A task that builds or changes user interface names, under **Related**, the screen files it
     implements (`.cosmo/ui/<name>.html`) and has the criterion that the result matches them 1:1
     (layout, spacing, colours, typography, copy, components, states, links between screens).
   - `requirements`: the ids it implements.
   - Tests: name them in a criterion only for critical parts — business rules, data integrity,
     security and money paths, public APIs and contracts, complex algorithms — and a regression
     test for a bug fix. No separate "write tests" tasks, no tests for trivial code.
6. Add each new task with `cosmo task add "title" --detail-file <file> --accept "…" --needs <id> --req R-001,R-002`
   (`--detail "text"` for a short detail, `--detail-file -` to read it from stdin; `--main` when the
   user prefers working in the main checkout over a worktree). It prints the new id; status is
   `todo`. To link a requirement to an existing `todo` task: `cosmo task update <id> --req R-007`.
   `cosmo task list` shows what is there.
7. Report with `cosmo done`: how many tasks you added, the first three to start with, and the
   requirements no task covers yet.

## Rules

- 5–25 new tasks per run; for a larger scope plan the next milestone and say so.
- No vague tasks ("improve performance"): tie them to a requirement and a measurable check.
- Never change or delete tasks in `doing` or `review`; never start implementing in this skill.
