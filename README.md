<div align="center">

<img src="resources/assets/icon/icon-256.png" width="112" alt="">

# Cosmo

**One desktop app for all your coding agents.**

Run Claude Code, Codex, Antigravity, OpenCode and 40+ others side by side.<br>
Let them hand work to each other, and see in one place who needs you.

![Status: alpha](https://img.shields.io/badge/status-alpha-d29922)
[![Licence: Apache 2.0](https://img.shields.io/badge/licence-Apache_2.0-e8743b)](LICENSE)
![Windows, Linux and macOS](https://img.shields.io/badge/Windows_·_Linux_·_macOS-24262d)
![TypeScript and Electron](https://img.shields.io/badge/TypeScript_·_Electron-24262d)

[What it does](#what-it-does) · [Get started](#get-started) · [Command line](#the-cosmo-command) · [How it is built](#how-it-is-built)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/agents-dark.png">
  <img src="docs/pictures/agents-light.png" alt="One task, shared out among three agents: the lead waits for their answers, the panel shows what each does and what it used, and an agent of another task asks a question">
</picture>

The same window runs in your browser, on recorded work, at [cosmoloom.ai](https://cosmoloom.ai).

</div>

> [!WARNING]
> **Cosmo is alpha software.** It works, but parts will still change, and there will be bugs. Keep your work in git, and tell us what goes wrong in the [issues](https://github.com/cosmoloom-ai/cosmo/issues). What is missing is in [`known_gaps.md`](docs/known_gaps.md).

## Why Cosmo

- **Any agent, one window.** Cosmo finds the agents you have installed and uses your own sign-in. Models and efforts come from the agents' own programs, so new ones are there the day they come out.
- **Agents that work together.** An agent hands parts of its work to others, of any kind. All answers come back in one message, so it starts one turn for them and not one for each.
- **Fewer tokens.** An index of your code, made on your computer and without a model, tells an agent where to begin, so it searches less. Your words reach the agent as you wrote them.
- **Yours.** Cosmo sends nothing about you anywhere. It goes online for its own updates and for services you sign in to.

## What it does

### Tasks that share themselves out

Describe what you want. An agent works on it in your folder, or in a git worktree of its own. When a part is better done by another, or you ask for it ("let Codex write the tests"), the agent hands it over. Each piece is a session you can open and talk to, and what it asks comes up in the chat you are in.

Set up a team if you like: one for the server, one for the pages, one that only looks, each with its own agent, model and limit of tokens. Or give the same task to several agents and take what you like best.

In every chat: queue messages, attach files and pictures, dictate, rewind, fork, hand over to another agent.

### Review beside the chat

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/review-dark.png">
  <img src="docs/pictures/review-light.png" alt="The changes of a task, with a note on a line">
</picture>

Write a note on a line and it goes to the agent. Stage, commit, push, open pull requests and see their checks and reviews. Conflicts have a three-way editor, and failed CI logs a *Fix with agent*.

Switch *Auto-fix* on for a pull request, and an agent takes care of failed checks and of what reviewers ask for, three times at most. Merging always stays with you.

### A browser that agents see too

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/browser-dark.png">
  <img src="docs/pictures/browser-light.png" alt="A page of the dev server, with a note on one of its buttons">
</picture>

Click an element and say what should change: the agent gets the element, its styles, its place in the source and a picture. Agents check their own work in the same browser. It has tabs, a console, phone sizes and developer tools.

### Diagrams, screens and contracts

Ask for one in the chat, then go on drawing yourself. A note on any of them goes to an agent, a box of a diagram leads to its code, and Cosmo shows where the two differ. Switched on for a project, they follow the code by themselves.

**61 kinds of diagrams** for software and hardware, from ER, UML and cloud to logic, RTL, circuits and wireless networks:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/diagrams-dark.png">
  <img src="docs/pictures/diagrams-light.png" alt="An ER diagram, a logic diagram, a circuit, a server rack, a hardware architecture and a timing diagram">
</picture>

**Screens that run**, for desktop, tablet and phone:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/screens-dark.png">
  <img src="docs/pictures/screens-light.png" alt="Two screens an agent designed: a shop on the web, and an order on a phone">
</picture>

**Contracts** of HTTP APIs, of events, and of TCP and UDP messages, byte by byte:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/contract-dark.png">
  <img src="docs/pictures/contract-light.png" alt="A UDP message as a table: offset, size, type, name and byte order of each field">
</picture>

### What it costs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/usage-dark.png">
  <img src="docs/pictures/usage-light.png" alt="Tokens for each day and agent of a project, with sample numbers">
</picture>

Tokens and estimated cost for each agent, model and day of a project, and the limits of every account. (The numbers in the picture are samples.)

### Also inside

| Where | What |
| --- | --- |
| **Code** | An editor with quick open and search; viewers for Markdown, notebooks, tables, PDF and pictures |
| **Terminals** | Split terminals that go on when the window is closed |
| **Home** | What waits for you, what runs and what finished; a board of your worktrees that agents keep up to date; every old conversation, found while you type; an inbox for questions and permissions; automations on a schedule |
| **Everywhere** | SSH and WSL machines, port forwarding, several accounts, MCP servers in one place |
| **More** | An Android emulator view, computer use, English and Turkish, dark and light |

## Get started

You need [Node](https://nodejs.org) 26 or newer and git. On Linux also `python3`, `make` and `g++`, because `npm install` compiles the terminal library there.

```sh
git clone https://github.com/cosmoloom-ai/cosmo.git
cd cosmo
npm install
npm run dev          # the app, with live reload
npm run dist         # the package for this computer, in dist/
```

| System | Processor | Package |
| --- | --- | --- |
| Windows | x64, Arm64 | setup `.exe` |
| Linux | x64, Arm64 | `.AppImage`, `.deb` |
| macOS | Apple silicon | `.dmg` |

Download the newest one from the [releases](https://github.com/cosmoloom-ai/cosmo/releases). The macOS app is signed and notarised. The Windows setup is not signed, so Windows warns of an unknown publisher.

[`ci.yml`](.github/workflows/ci.yml) tests every pull request and every change of `main`, and packs Cosmo on each of these systems. The packages of a run that passed are at the bottom of its page, unsigned.

Agents are not included: Cosmo shows how to install the ones you do not have.

<details>
<summary><b>Agents Cosmo knows</b></summary>
<br>

Claude Code, Codex, Antigravity, OpenCode, Grok, GitHub Copilot CLI, Cursor CLI, Kimi Code, Qwen Code, Kiro, Goose, Aider, Amp, Kilocode, Cline, Continue, Droid, Charm Crush, Auggie, Devin, Mistral Vibe, DeepSeek Harness, Reasonix, Qoder CLI, ZCode, CodeBuddy, Codebuff, Freebuff, Command Code, Pi, OMP, Prime Agent, Ante, Autohand Code, MiniMax Code, Muse Code, Hermes, Rovo Dev, OpenClaw, Trae, MiMo Code, OpenClaude, Jcode, and models that run on your computer with Ollama.

Any other command-line agent can be added in the settings.

</details>

## The `cosmo` command

The app puts it into the terminals and agents it starts, and into `bin` in its settings folder. Agents use it to talk to you and to each other, and you can use it in scripts.

```sh
cosmo ask --wait "One cache for each user, or one for all?"
cosmo task start --agent codex "Write tests for src/cache.ts"

cosmo agent start fixer --kind claude --prompt "Fix the flaky test"
cosmo agent wait fixer --until done
```

`cosmo help` lists everything, and most commands answer in JSON with `--json`. Over MCP agents have the same commands as one tool, `app`, and the browser as another.

## How it is built

Agents run as their own programs. Cosmo is connected to them directly: over the Agent Client Protocol where they speak it, over their own language with Claude Code and Codex. All others, and any you prefer to see there, run in real terminals. Programs live in a small process of their own, so agents go on when the window or the app is closed. The window itself has no Node, and reaches only the functions in `src/main/features`.

| Folder | What is in it |
| --- | --- |
| `src/core` | What Cosmo knows and does, without Electron: agents and their records, how they work together, git, terminals, diagrams |
| `src/cmd` | The `cosmo` command |
| `src/main` | The app's main process: windows, services, and what the window may call (`features/`) |
| `src/renderer` | The window, in React: `kit/` has the pieces, `features/` the pages |
| `src/shared` | Types and rules both sides use |
| `resources` | Texts, fonts, sounds |

| Read | About |
| --- | --- |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | how to report a bug, and how to send a change |
| [`SECURITY.md`](SECURITY.md) | how to report a security problem in private |
| [`architecture.md`](docs/architecture.md) | what Cosmo is made of, and why so |
| [`orchestration.md`](docs/orchestration.md) | how agents work together |
| [`harness.md`](docs/harness.md) | how Cosmo drives agents, and what it only believes |
| [`code.md`](docs/code.md) | how the code is written |
| [`window.md`](docs/window.md), [`design.md`](docs/design.md) | how the window is written, and how it should look |
| [`lessons.md`](docs/lessons.md) | mistakes that must not come back |
| [`benchmark.md`](docs/benchmark.md) | how Cosmo is measured against Claude Code alone |
| [`known_gaps.md`](docs/known_gaps.md) | what is missing, and what was never tried |

### Tests

```sh
npm run typecheck
npm test                              # all without a window, in about a minute
npm run test:screen                   # the real app in its window, as a person uses it: several minutes
npm run test:screen -- chat.test.ts   # one part of that
```

Tests never use your settings, your home folder or a real agent. With `COSMO_SHOTS=<folder>` the app tests leave pictures there.

## Licence

[Apache License 2.0](LICENSE). What others wrote is listed with its licences in [`THIRD_PARTY_NOTICES.md`](build/licenses/THIRD_PARTY_NOTICES.md).
