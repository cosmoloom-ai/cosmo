# Cosmo

**One desktop app for all your coding agents.** Cosmo runs Claude Code, Codex, OpenCode and 40+ other command-line agents side by side, each in its own worktree if you like. An agent can hand parts of its work to others, of any kind; Cosmo starts them, shows them, and brings their answers back.

For macOS, Linux and Windows, from one code base in TypeScript and Electron. Licensed under Apache 2.0.

![Several agents on one task: whom the agent handed work to, and what one of them asks](docs/pictures/agents.png)

## What it does

**Tasks.** Describe what you want and an agent works on it, in your folder or in a worktree of its own. Talk to it in a chat, queue messages, attach files and pictures, dictate, rewind, fork, hand over to another agent, change model and effort. Models and efforts come from the agents' own programs. Your words go to the agent as you wrote them.

**Agents that work together.** When a part of the work is better done by another agent, or you ask for one ("let Codex write the tests"), the agent hands it over. Each piece is a session you can open and talk to; what it asks comes up in the chat you are in. All answers go back in one message, so the agent starts one turn for them and not one for each. *Agents* beside the chat shows what each does and what it used. Set up teams if you like: a backend agent, one for tests, one that only looks, each with its own model. Or choose several agents for the same task, and take what you like best.

**It knows the project.** Cosmo keeps an index of your code on your computer, without a model, and tells an agent where to begin, so it searches less and uses fewer tokens. What was done and decided is there for the next task, with a mark when the code has moved on.

**Review.** Changes of every task beside its chat: line notes that go to the agent, stage, commit, push, pull requests with checks and reviews, a three-way conflict editor, issues and CI logs with *Fix with agent*.

![The changes of a task beside its chat](docs/pictures/review.png)

**A browser inside.** The project's dev server beside the chat, or on a page of its own, with tabs, console, phone size and developer tools. Click an element, say what should change, and the agent gets the element, its styles, its place in the source and a picture. Agents look at their own work in the same browser.

![A note on a button of the page, for the agent](docs/pictures/browser.png)

**One place to look.** What waits for you, what runs, what finished, over all projects; notifications, an inbox for questions and permissions, automations on a schedule, usage and limits of every account.

**Diagrams & Screens.** Ask for one in the chat: 83 kinds of diagrams, from ER, UML and BPMN to logic, RTL, circuits, Gantt and floor plans, that you can go on drawing yourself; screens that run, for every device; contracts of HTTP APIs, of events and of TCP and UDP messages, byte by byte. A note on any of them goes to the agent, and a box of a diagram leads to its code: open it, have it built, or have the two compared. Switched on for a project, they follow the code by themselves.

![A screen an agent designed, with a note on it](docs/pictures/screens.png)

**Code and terminals.** An editor with quick open and search, viewers for Markdown, notebooks, tables, PDF and pictures; split terminals that go on when the window is closed.

**Also here:** MCP servers in one place, several accounts, SSH and WSL machines, port forwarding, an Android emulator view, computer use, English and Turkish, dark and light.

## Run it

You need Node 24 or newer and git. On Linux also `python3`, `make` and `g++`: `npm install` compiles the terminal library there.

```sh
npm install
npm run dev          # with live reload
npm run dist         # the package for this system, in dist/
```

| System | Package |
| --- | --- |
| macOS | `.dmg` |
| Linux | `.AppImage`, `.deb` |
| Windows | setup `.exe` |

Each system packs for itself. `.github/workflows/ci.yml` tests and packs on all of them, so nobody needs a computer of each kind. Every run also makes the `.tar.gz` files that installed copies update themselves from. Packages are not signed.

Agents are not included: Cosmo finds the ones you have installed and shows how to install the others. They use your own sign-in.

## The `cosmo` command

It comes with the app. Agents use it to talk to you and to each other; you can use it in scripts. Over MCP agents have the same commands as one tool, `app`, and the browser as another.

```sh
cosmo ask --wait "One cache for each user, or one for all?"
cosmo task start --agent codex "Write tests for src/cache.ts"

cosmo agent start fixer --kind claude --prompt "Fix the flaky test"
cosmo agent wait fixer --until done
```

`cosmo help` lists everything; most commands answer in JSON with `--json`.

## How it is built

| Folder | |
| --- | --- |
| `src/core` | What Cosmo knows and does, without Electron: agents and their records, how they work together, git, terminals, diagrams |
| `src/cmd` | The `cosmo` command |
| `src/main` | The app's main process: windows, services, and what the window may call (`features/`) |
| `src/renderer` | The window, in React: `kit/` has the pieces, `features/` the pages |
| `src/shared` | Types and rules both sides use |
| `resources` | Texts, fonts, sounds |

* Agents run as their own programs, with your own sign-in. Cosmo is connected to them directly: over the Agent Client Protocol where they speak it, over their own language with Claude Code and Codex. All others, and any agent you prefer to see there, run in real terminals, where Cosmo reads their records and hooks. Programs live in a small process of their own, so agents go on when the window or the app is closed.
* The window has no Node and reaches only the functions in `src/main/features`.
* Cosmo sends nothing about you anywhere. It goes online for its own updates and for services you sign in to.

| Read | about |
| --- | --- |
| `docs/architecture.md` | what Cosmo is made of, and why so |
| `docs/orchestration.md` | how agents work together |
| `docs/harness.md` | how Cosmo drives agents, and what it only believes |
| `docs/code.md` | how the code is written |
| `docs/window.md`, `docs/design.md` | how the window is written, and how it should look |
| `docs/lessons.md` | mistakes that must not come back |
| `docs/benchmark.md` | how Cosmo is measured against Claude Code alone |
| `docs/known_gaps.md` | what is missing, and what was never tried |

## Tests

```sh
npm run typecheck
npm test                              # all without a window, in about a minute
npm run test:screen                   # the real app in its window, as a person uses it: several minutes
npm run test:screen -- chat.test.ts   # one part of that
```

Tests never use your settings, your home folder or a real agent. With `COSMO_SHOTS=<folder>` the app tests leave pictures there.

## Licence

[Apache License 2.0](LICENSE). What others wrote is listed with its licences in `build/licenses/THIRD_PARTY_NOTICES.md`.
