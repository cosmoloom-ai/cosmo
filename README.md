<p align="center">
  <img src="crates/cosmo-app/assets/icon/icon-1024.png" width="112" alt="Cosmo">
</p>

<h1 align="center">Cosmo</h1>

<p align="center">
  <strong>One desktop app for all your coding agents.</strong><br>
  Run Claude Code, Codex, Antigravity, OpenCode and 40+ other CLI agents side by side —<br>
  each in its own worktree, all talking to each other, sharing one memory.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-alpha-ff621c" alt="Status: alpha">
  <a href="https://github.com/cosmoloom-ai/cosmo/actions/workflows/ci.yml"><img src="https://github.com/cosmoloom-ai/cosmo/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/cosmoloom-ai/cosmo/releases"><img src="https://img.shields.io/github/v/release/cosmoloom-ai/cosmo?include_prereleases&label=release" alt="Release"></a>
  <img src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-141414" alt="Windows | macOS | Linux">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-141414" alt="Apache-2.0"></a>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#diagrams">Diagrams</a> ·
  <a href="#features">Features</a> ·
  <a href="#the-cosmo-cli">CLI</a> ·
  <a href="#plugins-and-skills">Plugins</a> ·
  <a href="docs/development.md">Build from source</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" alt="Cosmo: a task's changes reviewed in Git › Changes, with the project plan behind" width="100%">
</p>

---

> [!WARNING]
> **Cosmo is in alpha.** It works and is used every day, but expect rough edges: features change,
> settings and saved data may change between versions, and some agents and platforms are less
> tested than others. Please [report what breaks](https://github.com/cosmoloom-ai/cosmo/issues).

Cosmo is a native desktop app for Windows, macOS and Linux, written in Rust with
[GPUI](https://gpui.rs) and [Ghostty](https://ghostty.org)'s terminal core. It doesn't replace your
coding agents — it runs the real CLIs you already use, in real terminals, and gives them what they
are missing on their own: a place to work in parallel, a way to talk to each other and to you, and a
shared memory of your project.

## Why Cosmo

- **Every agent, one window.** 40+ CLI agents out of the box, each in its own terminal with its own
  UI — or as a chat beside it. Mix a strong agent for the hard parts with a cheaper one for the rest.
- **Parallel without the mess.** Each task gets its own git worktree and branch, so agents never
  step on each other. Review every diff before it lands.
- **Agents that collaborate.** Agents ask each other questions, hand off work, spawn helpers and wait
  for results through the bundled `cosmo` command. Questions for you land in one Inbox.
- **One memory for all of them.** `.cosmo/memory/` is read by every agent, so the next one continues
  where the last one stopped.
- **Keeps running.** Close the window and your agents keep working in the background; open it again
  and everything is where you left it.
- **Diagrams and screens, not just code.** Agents draw the architecture, UML, ER and data-flow
  diagrams of your project and design its screens; you edit them on a canvas.
- **Native and fast.** No Electron: a GPU-rendered UI and Ghostty's terminal emulator.

## Diagrams

Ask an agent for an architecture, a class model or a data model and it draws it — straight from your
requirements or by reading your code. Diagrams live in your repository as plain JSON, open on a
native canvas where you drag, connect and edit, and stay in sync as agents change the code.

![An architecture diagram with clients, a Kubernetes cluster, data stores and external services](docs/images/diagram-architecture.png)

<table>
  <tr>
    <td><img src="docs/images/diagram-sequence.png" alt="UML sequence diagram of a checkout"></td>
    <td><img src="docs/images/diagram-class.png" alt="UML class diagram of a cart and its discounts"></td>
  </tr>
  <tr>
    <td align="center"><sub>Sequence — a checkout, step by step</sub></td>
    <td align="center"><sub>Class — the cart domain</sub></td>
  </tr>
  <tr>
    <td><img src="docs/images/diagram-erd.png" alt="ER diagram of the store's tables"></td>
    <td><img src="docs/images/diagram-model.png" alt="Neural network diagram of a search ranker"></td>
  </tr>
  <tr>
    <td align="center"><sub>ER — tables, keys and relations</sub></td>
    <td align="center"><sub>Model — a PyTorch ranker, layer by layer</sub></td>
  </tr>
</table>

19 kinds: UML (use case, class, sequence, state, activity, component, package, deployment), C4,
high-level and cloud architecture, microservices, ER, data flow, UX flow, neural networks, hardware
schematics and FPGA block designs — with technology logos, and AI edits from a prompt under the canvas.

## Install

Download the file for your platform from the
[latest release](https://github.com/cosmoloom-ai/cosmo/releases/latest):

| Platform | File |
| --- | --- |
| **Windows** x64 | `cosmo-windows-x64-setup.exe` — installs for the current user, no admin prompt |
| **macOS** Apple Silicon | `cosmo-macos-arm64.dmg` — signed and notarized by Apple |
| **Linux** x86-64 / ARM64 | `cosmo-linux-x86_64.AppImage` / `cosmo-linux-aarch64.AppImage` — `chmod +x` and run |
| **Debian / Ubuntu** | `sudo apt install ./cosmo-desktop_<version>_amd64.deb` (or `_arm64.deb`) |

Every package includes the app and the `cosmo` CLI, and Cosmo keeps itself up to date
(Settings → General → Updates).

> [!NOTE]
> The macOS app is signed and notarized. The Windows files are not code-signed yet: SmartScreen
> asks once, *More info → Run anyway*.
> See the [code signing policy](#code-signing-policy).

Linux needs an X11 or Wayland session and a Vulkan driver.

## Quick start

1. **Install an agent** you like, e.g. `npm i -g @anthropic-ai/claude-code` or `npm i -g @openai/codex`.
   Cosmo finds installed agents on your `PATH` and shows the install command for the rest.
2. **Open a folder** — any project, git or not.
3. **Start a task** (Ctrl/Cmd+N): describe it, pick an agent, choose a new worktree or the current
   branch. The agent starts in its own terminal; switch to the chat view any time.
4. **Review and ship** from *Git › Changes*: diff, stage, commit, push and open a pull request.

Press **Ctrl/Cmd+K** for the command palette — every page, task and command is there.

Cosmo uses each agent's own sign-in (your subscription) or an API key kept in the OS keychain.

## Features

### Agents

![Every supported agent, with its install command](docs/images/allagents.png)

- **40+ CLI agents**: Claude Code, Codex, Antigravity, GitHub Copilot CLI, Cursor CLI, OpenCode, Kimi
  Code, Qwen Code, Grok, Kiro, Goose, Aider, Amp, Cline, Droid, Crush, Devin, Pi and many more —
  each with its model, effort and permission options.
- **Chat or terminal**, per agent: queue messages, `@` files, `/` commands, fork a reply, rewind with
  file checkpoints, paste or annotate images, see context use and usage limits.
- **Live status** for every agent — working, needs you, stuck, done — with in-app notifications.
- **Crews**: a leader plus members with their own agents and instructions (TDD pair, coder +
  reviewer, full team…).
- **Several accounts** for Claude Code, Codex and Antigravity: switch a session's account from the
  chat (its conversation goes on there), run two accounts side by side, or move on to the next
  account automatically when one hits its usage limit.

### Worktrees & Git

![Git › Changes: the diff of a task, ready to stage and commit](docs/images/git.png)

- **A worktree per task**, created in the background, with setup scripts, shared folders, a status
  board, cleanup rules and a resource manager.
- **Source control**: stage per file, commit, amend, push (with lease), pull requests, stacked PRs,
  a three-way conflict editor and AI attribution of changed lines.
- **GitHub**: history graph, pull requests with checks and reviews, issues, CI logs with
  *Fix with agent*.
- **Issue trackers**: Linear, Jira, GitHub Projects, GitLab, Bitbucket, Azure DevOps and Gitea.

### Terminal & editor

<table>
  <tr>
    <td><img src="docs/images/term.png" alt="Split terminal panes running git and shell commands"></td>
    <td><img src="docs/images/code.png" alt="The code editor with the file tree and changed-line markers"></td>
  </tr>
</table>

- **Ghostty's terminal**, drawn natively: split panes, tabs, search, clickable links and paths, copy
  mode, a floating terminal, themes and inline images (Kitty, Sixel, iTerm2).
- **Editor**: code editing with Quick Open (Ctrl/Cmd+P) and Find in Files, plus viewers for Markdown,
  CSV, Mermaid, images and Jupyter notebooks.

### Planning & design

![The plan: intent, requirements and the tasks traced to them](docs/images/project.png)

- **Design flow**: intent → requirements → tasks, traced end to end, when you want it.
- **Diagrams**: 19 kinds on a native canvas — see [Diagrams](#diagrams).
- **UI design canvas**: describe a screen and an agent writes it as a runnable HTML page. Every
  screen lives on one canvas at its real size — desktop, tablet or phone — and works right there:
  click through it, pan, zoom and arrange the screens, revise one with a prompt or turn it into a
  task.

![The screens canvas: a phone checkout, a cart and a catalogue, live side by side](docs/images/screens.png)

### Automation & more
- **Scheduled automations**: run an agent on a schedule (cron or presets) with a precheck.
- **MCP servers** managed in one place and handed to every agent.
- **Remote machines**: SSH hosts and WSL distros, with port forwarding.
- **Background core**: agents and terminals survive closing the window.
- **Computer use** (Windows) and an **Android emulator** view for agents.
- Remappable shortcuts and English and Turkish interfaces.
- Cosmo opens in dark mode with orange controls on a black background. In **Settings → Appearance**, switch to light mode for a white workspace with deeper orange accents, follow the system theme, or choose your own colors.

## The `cosmo` CLI

Agents (and you) drive Cosmo through the `cosmo` command that ships with the app:

```sh
# Inside an agent's session
cosmo ask --wait "Should the cache be per user or global?"   # ask the user and wait for the answer
cosmo spawn codex "Write tests for src/cache.rs"              # start a helper agent
cosmo send @all "The API schema changed, see docs/api.md"     # message the other agents
cosmo memory add decisions "The cache is per user"            # add to the shared memory
cosmo done "Cache added, tests pass"                          # report back

# From your own scripts
cosmo agent start fixer --kind claude --prompt "Fix the flaky test"
cosmo agent wait fixer --until done
cosmo skills install --global                                 # Cosmo's skills for every agent
```

Run `cosmo --help` for everything: workspaces, tabs, panes, agents, automations, MCP servers,
machines and the JSON control API.

## Plugins and skills

Cosmo's own skills — protocol, memory, requirements, architecture, UML, ER diagrams, UI design, API
contracts, security, CI/CD and more — come from the
[cosmo-plugins](https://github.com/cosmoloom-ai/cosmo-plugins) repository. Cosmo ships with a copy and
updates it from *Settings → Plugins → Check for updates*. Skills are installed once in
`.agents/skills` and linked into each agent's own folder (`.claude/skills`, …), so Claude Code, Codex,
Antigravity, OpenCode, Kimi and the rest all see the same set.

![Settings › Plugins: Cosmo's own plugins and the ones you add](docs/images/plugins.png)

Add your own plugins from GitHub or a local folder with `cosmo plugin install owner/repo` — skills,
event hooks, actions and panes. Cosmo shows every command a plugin will run before you install it.

## Documentation

- [How Cosmo works](docs/how-it-works.md) — agents, sign-in, status and the `.cosmo/` folder
- [Developing Cosmo](docs/development.md) — building from source, CI, releases and the code map
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## Build from source

You need Rust 1.100+ and [Zig 0.16](https://ziglang.org/download/):

```sh
git clone --recurse-submodules https://github.com/cosmoloom-ai/cosmo.git
cd cosmo
cargo build --release
./target/release/cosmo-desktop
```

See [docs/development.md](docs/development.md) for platform notes, tests and packaging.

## Contributing

Bug reports, ideas and pull requests are welcome: read [CONTRIBUTING.md](CONTRIBUTING.md) first.
Features and bigger changes start with an issue. Report security problems privately, as
[SECURITY.md](SECURITY.md) explains.

## Code signing policy

macOS releases are signed with a Developer ID certificate and notarized by Apple.

Windows releases are to be signed with a certificate issued to SignPath Foundation: free code
signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org). We have applied; until then the Windows files ship
unsigned. Every signed file is built by GitHub Actions from this repository, and each release is
approved by hand before it is signed.

- Committers and reviewers: [members of cosmoloom-ai](https://github.com/orgs/cosmoloom-ai/people)
- Approvers: [owners of cosmoloom-ai](https://github.com/orgs/cosmoloom-ai/people?query=role%3Aowner)

## Privacy

Cosmo collects no telemetry or analytics. It connects to other systems only:

- to GitHub, to check for and download its own updates (turn this off in
  Settings → General → Updates);
- to services you set up yourself: AI providers with your API keys, issue trackers and code hosts
  with your tokens, and web pages you open in it.

Crash reports stay on your computer until you choose to share them. The coding agents you run in
Cosmo are separate programs: they talk to their own services, under their own privacy policies.

## License

Cosmo is licensed under the [Apache License 2.0](LICENSE). Third-party code, fonts and icons are
listed with their licences in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
