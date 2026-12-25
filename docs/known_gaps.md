# What is known to be missing or untried

Take a line out when it is no longer true.

## Never tried

* **Linux and Windows.** The code for both is written and its rules are tested, but the app has never run there. That includes the background core, `.cmd` programs, process trees, file locks, the key stores, PowerShell scripts and computer use. The script for Linux was run against a made-up desktop only.
* **Real services**: GitLab, Azure, Linear, Jira, a real ssh server, 1Password, AWS, the models' own interfaces. Tests use stand-ins that answer like them. With the real `gh` everything that reads was tried on 2026-12-24 (pull requests, their talk, files and checks, issues, runs and the logs of jobs); nothing that writes: no pull request, comment, merge or new issue.
* **Agents over the ACP other than Antigravity and OpenCode**: Copilot, Cursor, Grok, Kimi, Qwen, Kiro, Goose, Cline, Auggie, Devin, Vibe, Qoder, Autohand, MiniMax and Muse. Their commands are from their documentation or the protocol's registry. One that does not work falls back to its terminal. Of the agents that the protocol's registry offers besides them, none was tried.
* **Long work of real agents.** Claude Code, Codex, Antigravity and OpenCode were tried on 2026-12-23, connected, with short messages: an answer, a permission, a stop, going on after an end, a change of effort, a small task with its report, and the way to the terminal and back. A real answer *in* its terminal was tried with OpenCode only. Work that Claude Code hands to other sessions of Claude Code was tried with the measurements of 2026-12-24 (`docs/benchmark.md`). The same day whole pieces of work were tried, each of a few minutes: a team of Claude Code, Codex and OpenCode, a team that Codex leads, work that goes on with Claude Code when the first agent is on its usage limit (that first agent was a stand-in for Codex), and work with a limit of tokens. Then all four were tried through the window itself, side by side, each in a worktree of its own: a command, a stop in the middle of one, going on after it and after a start of Cosmo, a pasted picture, a change with its commit, `/compact` (Claude Code, Codex), a rewind (Claude Code) and a hand-over to another agent. Work of hours was not.
* **Computer use on a Mac** with real windows: this computer has not allowed the terminal it was built in to use other apps. What needs no permission was tried: the list of windows, the keys of the user's keyboard, characters outside it, places and sizes, pictures.
* Phones and simulators, a real microphone, the global key for dictation.
* A signed and notarised package, an update from one release to the next, and the workflow in `.github`.

## Before a release

* A key for signed updates: `node scripts/release-manifest.mjs keygen <file>`.
* The repository that releases come from.
* Certificates for macOS and Windows.

## Missing

* Computer use: no dragging and no double click. On Wayland it reads windows and acts on their elements, but no key, no click on a point and no picture: there each of those asks the user. On a Mac a web page in a Chrome window does not scroll by pages.
* The iPhone simulator can be looked at, not touched.
* The MCP servers of the user's list go to Claude Code, Codex, OpenCode, Copilot and Amp, and to every agent that is connected over the ACP. Any other agent in its terminal gets none: it reads only its own files.
* An agent the user adds is connected or does not run: it has no terminal of its own, does not run on another machine, and signs in with its own command only. Those of the registry whose download has no checksum cannot be fetched by Cosmo.
* Automations run while Cosmo runs, and not after it was quit.
* Which helpers of its own still work when its turn is over is known of a connected Claude Code only. In its terminal, and with Codex and the agents over the ACP, the session counts as at rest then.
* A helper whose turn ends while a command it started still runs in the background counts as done: its answer goes to the session that asked then, and what it says after the command does not. Cosmo cannot tell a long test from a server, which never ends.
* On Windows nothing ends the agents when Cosmo itself is killed or crashes: one in the middle of its turn finishes it. Elsewhere the guard does (R15), and a command that an agent runs in a process group of its own ends if the agent takes it along, as Claude Code does.
* The browser cannot read frames of other sites, its phone size has neither touch nor the phone's name, and what a site was allowed to do holds until Cosmo is quit.
* Mermaid: flow and sequence diagrams only.
* The index of a project knows the names in TypeScript, JavaScript, Python, Go, Rust, Java, C, C++ and PHP, and the headings of Markdown; of other languages only the paths and words of their files.
* PDF files have no search and no links. Files over 5 MB can be read, not edited. The editor has no small map.
* About 140 reasons of errors are English only: codes, and what agents read.

## Known and left so

* Two Azure organisations on dev.azure.com share one saved sign-in. `me@host` and `host` count as two machines.
* The prices of OpenAI's models before GPT-5.5 were not checked against today's; the later ones were on 2026-12-24, and Claude's the day before. What Codex writes to its cache is counted as fresh input: its records do not say more.
