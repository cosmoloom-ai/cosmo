# What Cosmo is made of

One page for whoever wants to know where something is and why it is so. The details are in `docs/orchestration.md` (agents), `docs/harness.md` (how they are driven), `docs/window.md` (the window) and `docs/code.md` (how code is written).

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Main process | `src/main` | windows, services, and the calls the window may make (`features/`) |
| Core | `src/core` | everything Cosmo knows and does, plain Node, no Electron: it can be tested without the app |
| Window | `src/renderer` | React, no Node; reaches only `src/main/features` |
| Programs | `src/core/ptyd` | a small process that holds terminals and agents, so that they go on when the window or the app is closed |
| Index | `src/core/knowledge` | a thread that reads the code of the open projects; it ends when nobody asked for a minute |
| Old conversations | `src/core/chat_search` | a thread that reads what the agents keep of their talks, and only what is new of it, into an index: so words are found in all of them while they are typed. It ends when nobody asked for a minute |
| Databases | `src/core/databases` | a thread for each question that Home's Session DB view asks; it opens them read-only |
| Tools for agents | `src/core/mcp/server` | a small program beside each agent, with Cosmo's tools; it talks to the app over a local socket |
| Command | `src/cmd` | `cosmo`, for agents, scripts and people |

The sessions of a workspace and their chats are in a database, `.cosmo/runs/sessions.db` (`src/core/orchestrator/session_db.ts`), beside a table of what the agents used (`usage_table.ts`), the index and the memory of a project in two more, all SQLite. The index of all conversations is in Cosmo's own folder (`chats/index.db`); whoever deletes it gets a new one. Everything an agent, the user or git reads too stays in files (`src/core/store`): diagrams, screens, contracts, messages, the Inbox. There is no server and no account.

## The way of a task

1. The user writes. What they wrote goes to the agent word for word (`orchestrator/launch.ts`, `start.ts`).
2. After it stands what Cosmo knows about the place of the work, about 1,500 tokens at most (`orchestrator/briefing.ts`, `knowledge/answers.ts`), and what is in a diagram the text names (`diagrams/reading.ts`).
3. The agent works. Cosmo reads what it says and does over its own language or the Agent Client Protocol (`src/core/link`), or from its records and hooks when it runs in a terminal (`src/core/session`).
4. It may hand parts over (`mcp/server`, `orchestrator/delegation.ts`). Who waits for whom, how many work at once, when answers go back: plain code, no model.
5. When a turn ended with changed files, what was done is kept with the commit and the state of those files (`orchestrator/work_log.ts`, `knowledge/memory.ts`), and so is how the checks it ran ended (`core/checks`).
6. The user looks at the changes beside the talk and commits, or asks for more.

## What was decided, and why

* **Code decides what code can decide.** Order, limits, retries, stopping, putting answers together and choosing files cost no tokens and can be tested. A model is asked only for what needs one.
* **One agent unless there is a reason.** Several need more tokens than one. The user chooses *Divided*, or the agent sees parts that do not depend on each other.
* **An index with names and words, not with vectors.** Names, paths, imports and full-text search find where a task begins, without a model, without sending code anywhere, and in a few milliseconds. Parsers in JavaScript (Lezer) instead of native ones: the same package for every system.
* **Memory is facts with a date of expiry.** A note belongs to a commit and to files. When those files change it is marked or left out. It has no page and asks nothing.
* **The user's designs are the user's.** An agent changes only the parts it names, and the state before is kept.
* **A tool program for each agent.** One shared by all would save about 20 MB for each agent, but agents outlive the app, and would then stand there without their tools.
* **One package, not many.** The borders between core, main and window are held by tests (`tests/core/source_rules.test.ts`); separate packages would add work and no safety.

## What it may cost

Held by tests, so that it does not creep up:

| What | Limit | Test |
| --- | --- | --- |
| Tools of an agent, sent with every request | 9,000 characters; 4,900 for a helper | `tests/core/mcp_server.test.ts`, `tests/cmd/agent_tool.test.ts` |
| What Cosmo adds to a task | 6,300 characters | `tests/core/knowledge/knowledge.test.ts` |
| Processor while an agent works | 12 % of a core, 20 % while it talks on screen | `tests/app/still_speed.test.ts` |
