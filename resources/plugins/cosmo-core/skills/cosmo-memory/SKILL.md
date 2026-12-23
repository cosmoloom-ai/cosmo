---
name: cosmo-memory
description: Read and update the shared memory in .cosmo/memory so every agent continues from the same knowledge. Use before starting work and when you learn a decision, convention or gotcha worth keeping. Only in a Cosmo workspace (a .cosmo folder exists).
metadata:
  short-description: read and write the shared project memory
---

# cosmo-memory

All agents in this workspace share `.cosmo/memory/`, one Markdown file per topic. Your prompt
lists the notes (newest first) and includes the newest ones that fit; open the rest when they
matter for your task. The user reads and edits the same notes in Cosmo.

## Topics

| topic | what goes in |
|---|---|
| `project` | stack, how to run and test, where the domain code lives |
| `decisions` | decisions with the reason and the rejected alternatives |
| `conventions` | naming, folder layout, error format, which code gets tests, commit style |
| `architecture` | module boundaries, API contracts, data ownership — what others must not break |
| `gotchas` | traps found the hard way: flaky tests, environment quirks, ordering constraints |
| `handoff` | where work stopped, what is half done, what to do next |
| `glossary` | domain terms and their names in the code |

Any lowercase name works; prefer an existing topic over a new one.

## Before you start
- Read the notes that touch your task. Treat decisions and conventions as binding unless the user
  says otherwise.

## While you work
- Add an entry the moment you decide or discover something another agent would otherwise
  rediscover: `cosmo memory add <topic> "text"` (it appends a dated line; safe when several agents
  write at once). Edit a file directly only to correct or tidy a topic.
- Keep entries short and factual, with paths. Never store secrets, tokens or personal data.

## When you finish
- Update `handoff` if work is unfinished, and correct entries your change made wrong.

## Tidying up (when the user asks)
Read every topic, merge duplicates, drop entries that are obsolete, keep the newest decision when
two contradict, and say what you removed.
