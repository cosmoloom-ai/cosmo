# What is known to be missing or untried

Take a line out when it is no longer true.

## Never tried

* **The window on Windows.** GitHub tests the code there on x64 and Arm64 and packs the app (since 2026-12-25): terminals, the background core, process trees, file locks, git, PowerShell scripts, with stand-ins for the agents. Some 140 of the 4,000 tests are skipped there: most are written with scripts of a Unix shell, links or rights of files, or need an ssh server. On 2026-12-28 and 29 it was installed on a Windows 11 PC (x64, a screen scaled to 125 %), all tests of the window ran on its desktop, and computer use did with a stand-in agent. Nobody has updated it there, used the key store or a real agent, or opened the window on Arm64.
* **Linux** in part only. On 2026-12-25 all tests of the code and some of the app's ran on Ubuntu 24.04 (arm64, a virtual machine without a desktop), and a hard kill of Cosmo left no agent behind. On 2026-12-28 computer use ran on a small X desktop (Xvfb and Openbox on Ubuntu 26.04), with a GTK 3 window and an Electron one. On 2026-12-29 all tests of the code and of the app ran on Ubuntu 26.04 (x64, in WSL), the app's on X11 and on Wayland, and the AppImage, the program of the `.deb` and that of the `.tar.gz` started and ran some of them. GNOME and KDE, installing the `.deb`, an update there and the key stores were not tried. Ubuntu 24.04 does not let Electron from `node_modules` use its sandbox before `chrome-sandbox` there belongs to root with the mode 4755: `npm run dev` ends at once without that.
* **Real services**: GitLab, Azure, Linear, Jira, a real ssh server, 1Password, AWS, the models' own interfaces. Tests use stand-ins that answer like them. With the real `gh` everything that reads was tried on 2026-12-24 (pull requests, their talk, files and checks, issues, runs and the logs of jobs); nothing that writes: no pull request, comment, merge or new issue.
* **Auto-fix of a pull request** (`src/main/git/pull_follow.ts`) with the real GitHub and a real agent. It writes to an account, so it was tried with stand-ins only, over real git repositories. It works for GitHub alone, and only while Cosmo runs.
* **Agents over the ACP other than Antigravity and OpenCode**: Copilot, Cursor, Kimi, Qwen, Kiro, Goose, Cline, Auggie, Devin, Vibe, Qoder, Autohand, MiniMax and Muse. Their commands are from their documentation or the protocol's registry. One that does not work falls back to its terminal. Of the agents that the protocol's registry offers besides them, none was tried. Of Grok only its models, its levels and a one-word answer were tried (2026-12-25), not a task.
* **Long work of real agents.** Claude Code, Codex, Antigravity and OpenCode were tried on 2026-12-23, connected, with short messages: an answer, a permission, a stop, going on after an end, a change of effort, a small task with its report, and the way to the terminal and back. A real answer *in* its terminal was tried with OpenCode only. Work that Claude Code hands to other sessions of Claude Code was tried with the measurements of 2026-12-24 (`docs/benchmark.md`). The same day whole pieces of work were tried, each of a few minutes: a team of Claude Code, Codex and OpenCode, a team that Codex leads, work that goes on with Claude Code when the first agent is on its usage limit (that first agent was a stand-in for Codex), and work with a limit of tokens. Then all four were tried through the window itself, side by side, each in a worktree of its own: a command, a stop in the middle of one, going on after it and after a start of Cosmo, a pasted picture, a change with its commit, `/compact` (Claude Code, Codex), a rewind (Claude Code) and a hand-over to another agent. Work of hours was not.
* **The real keyboard and pointer of computer use on a Mac.** On 2026-12-28 it ran on macOS 27.3 with a window made with web technology, which was the only app the user had allowed: reading, pictures, buttons, fields, sliders and what opens work. Keys and clicks on a point need the permission for the whole Mac and were only seen to be refused. Apps that are not made with web technology were not tried.
* Phones and simulators, a real microphone, the global key for dictation.
* An update from one release to the next. (A signed and notarised package was made on 2026-12-28, and macOS accepted it.)

## Before a release

* A certificate for Windows. Its packages are not signed, by decision (2026-12-28): Windows warns of an unknown publisher.

## Missing

* Computer use: no dragging and no double click. On Wayland it reads windows and acts on their elements, but no key, no click on a point and no picture: there each of those asks the user. On a Mac a web page, in Chrome or in an app made with web technology, does not scroll by pages. On Linux a browser or another app made with web technology is listed only when it was started after the first use of `cosmo computer`, which turns the desktop's accessibility on and leaves it on; what is in its pages it tells only when started with `--force-renderer-accessibility`, and there its fields take real keys only.
* The iPhone simulator can be looked at, not touched.
* On Windows Cosmo stops the programs of its terminals one after the other, because node-pty 1.1 crashes when several end at once (T21). Several that end by themselves within the same few microseconds still could. node-pty 1.2, a beta on 2026-12-28, has the lock that is missing, but starts programs in another way: `src/core/term/pty.ts` has to follow it.
* An agent on Windows that runs `cosmo` in PowerShell or `cmd` goes through `cosmo.cmd`, and there double quotes, `%NAME%` and all after a line break are lost from its words. In Git Bash they arrive as they are, and so do those of agents that are connected directly (MCP).
* On a busy Mac the system now and then does not tell of a changed file: 6 of 178 changes in folders that had just been made never came, with `fs.watch` alone, without Cosmo. What is on screen then follows with the next change.
* In Git Bash on Windows letters that are typed while the shell starts can change places, and the first letter after the terminal got another size is lost about every third time. It does both without Cosmo, too (measured with node-pty alone); PowerShell and `cmd` do not.
* The MCP servers of the user's list go to Claude Code, Codex, OpenCode, Copilot and Amp, and to every agent that is connected over the ACP. Any other agent in its terminal gets none: it reads only its own files.
* An agent the user adds is connected or does not run: it has no terminal of its own, does not run on another machine, and signs in with its own command only. Those of the registry whose download has no checksum cannot be fetched by Cosmo.
* Automations run while Cosmo runs, and not after it was quit.
* What an agent left at work when its turn was over is not known of Codex, OpenCode and Antigravity in their terminals, and not of a command that hides itself (`nohup … &`): the session counts as at rest then, and an answer does not wait. Of a Claude Code in its terminal it is unknown for the rest of that turn when Cosmo itself was started again meanwhile.
* Grok names reasoning levels for the model a session starts on, if at all: its other models are offered without one. With the sign-in that was tried it names none.
* OpenCode does not say when a turn that it began by itself is over. Cosmo takes 15 seconds without a word for the end.
* When Cosmo is killed hard on Windows, the system ends the agents and the programs in terminals, but a command that one of them was running may finish.
* The files as they were before a message are kept while the agent begins, so that no message waits for it. An agent that changed a file within that time (some tenths of a second, more in a very big repository) would have its change kept as if it had been there before.
* Windows tells neither the folder of a program nor the variables it was started with. A server that was put into the background there (`start /b`) belongs to no agent and no terminal, and to the project only when its command names a file in it.
* Windows has no hangup: a program in a terminal that is closed there is ended without being asked first.
* The browser cannot read frames of other sites, its phone size has neither touch nor the phone's name, and what a site was allowed to do holds until Cosmo is quit.
* Mermaid: flow and sequence diagrams only.
* The icons of single cloud services (Lambda, S3 …) are not part of Cosmo: a box shows a plain one until the vendor's own package was imported on the diagrams page. Drawings of draw.io and Visio can be neither opened nor written.
* The index of a project knows the names in TypeScript, JavaScript, Python, Go, Rust, Java, C, C++ and PHP, and the headings of Markdown; of other languages only the paths and words of their files.
* PDF files have no search and no links. Files over 5 MB can be read, not edited. The editor has no small map.
* About 140 reasons of errors are English only: codes, and what agents read.

## Known and left so

* Two Azure organisations on dev.azure.com share one saved sign-in. `me@host` and `host` count as two machines.
* The prices of OpenAI's models before GPT-5.5 were not checked against today's; the later ones were on 2026-12-24, and Claude's the day before. What Codex writes to its cache is counted as fresh input: its records do not say more.
* What a project used (Home, Usage) lacks agents without records in two cases: when they run in a terminal, and in a turn they begin by themselves or that ends with an error, since only the answer to a message has the numbers. How Grok tells its numbers is taken from its documents, not yet seen from the real one. The prices of Google's and xAI's models are of 2026-12-25; that a very long request to Grok costs twice as much is not counted.
