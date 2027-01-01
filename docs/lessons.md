# What went wrong in the Rust app

Every mistake its history (302 commits without merges, read on 2026-12-22) says was made and corrected, as rules for this app. None may come back.
Each rule names its commit: `git -C ../cosmo show <hash>` has the cause and the correction. The Rust code as it is now has most corrections in it; a rewrite loses them easily, because the reason is only in the history.

**How to use it.** Take the sections of your part. For every rule: your code follows it and a test fails without it, or it cannot happen here and you can say why. Report the ids in three lists: *tested* (id → test name), *by design* (id → why it cannot happen), *open*.
Also read the history of the files you rewrite, `git -C ../cosmo log --no-merges -p -- <file>`, for what is too small to stand here. Report what you find that this list lacks.

## F · Files and state

- **F1** Never write without the lock: no lock, no write, an error the user sees; the value stays in memory and goes out with the next save. (24bc057, 52f11e7, b7ef785)
- **F2** One function replaces files: write beside, fsync, rename; keep symlinks, hard links and permissions; refuse when the file changed since it was read; leave no temporary file. (52f11e7, 038e538, ff55bb1)
- **F3** A value a newer Cosmo wrote (state, kind, effort, tab kind…) falls back to the default for that field; it never makes the file unreadable, and the rest is kept. What an agent sends over MCP is still checked strictly. (24bc057, 48453b8, 52f11e7)
- **F4** Write only fields that changed. (038e538)
- **F5** A lock is the operating system's or proves its owner: a reused pid after a restart is not "locked"; a dead process's lock is taken at once; nobody deletes a lock that someone else took over. (023cb67, 038e538, 24bc057)
- **F6** A cache by modification time also looks at the size: two writes in one clock step have one time. (c4a2d12)
- **F7** The home folder is read in one place (`home.ts`), and tests move it. No `os.homedir()`, `USERPROFILE`, `APPDATA` elsewhere. (fd31c05)
- **F8** CLAUDE.md / AGENTS.md blocks: a file that cannot be read or is not UTF-8 is not empty and is never overwritten; keep CRLF and symlinks. (24bc057)
- **F9** What belongs to a run (bus, cursors, decisions, MCP files, answers nobody waits for) goes when the run is deleted. (24bc057, ff55bb1, 023cb67)
- **F10** Everything kept in memory by a key has a bound or is dropped with its owner. (038e538, a675e83, da2ab99, d1951fd)
- **F11** What two of Cosmo may write at once (an index, a database) is looked up again inside the transaction, never taken from what was read before it.
- **F12** A path that is copied is written as the system writes it, and a link to a file of the project opens that file, not a second tab of it, also with `\` and another drive letter's case. (lib/paths)
- **F13** The address of a file (`file:///C:/…`) is made by `pathToFileURL` where the folder is known, never in the window by cutting a path at `/`: on Windows "Open index.html" in the empty browser did nothing. A path typed into the address (`C:\shop\index.html`) is opened, too: it was searched for on the web. (core/browser)
- **F14** In what an agent says, a path of Windows keeps its backslashes: Markdown takes the one before a dot away, and `C:\Users\ada\.claude` was shown as another folder. (kit/markdown)

## G · Git, worktrees, trust

- **G1** In a folder the user has not trusted, Cosmo starts no git, gh or glab by itself: one gate in the process layer, which knows sub-folders, linked worktrees and task folders. Names of worktrees and branches come from the `.git` files. What the user asks for by hand runs. (d92bedc)
- **G2** A `.git` file cannot borrow another repository's trust: check the back pointer of its gitdir. `include` paths cannot leave with `../..`. Tab commands from an untrusted repository do not run. (8aafd6d, 023cb67)
- **G3** Automatic reads never run a repository's programs: no fsmonitor, external diff or textconv, blame included. (906a3c5, 373289e, 023cb67)
- **G4** Every git call has prompts off and a time limit; fetch, push and gh can be cancelled. A limit ends by waiting on the process, not by polling. (8aafd6d, 906a3c5, 373289e)
- **G5** Deleting: "git could not tell" is not "nothing to lose". Refuse without force and ask. In a folder of several repositories check every member before touching the first. (023cb67, af57de8)
- **G6** Two branches whose folder names collide get two worktrees; an existing folder is used again only for the same branch; cancelling deletes only what this job made. (8aafd6d, 023cb67, 24bc057)
- **G7** Discard never deletes a nested repository. (8aafd6d)
- **G8** Rewind with files: only the session's folder; refuse, with names, while another session works there; keep the present files under a ref first and say how to get them back; "partly" when one file fails; a second click does nothing. A copy of git's index keeps its time: with a newer one git takes a file for unchanged that was written with the same size in the second it looked last, and the snapshot misses it. (24bc057, 52f11e7, 31bca2c)
- **G9** Accepting a conflict writes only if the file is still the one shown. Two clicks start one job. (24bc057)
- **G10** Counts are read again only for worktrees that changed, have a live agent or terminal, or are 60 s old; at most every 3 s; an untracked folder counts as one; ahead/behind only when a ref moved. (906a3c5, 373289e, 023cb67)
- **G11** The watcher reports within 1 s even under constant change, skips ignored folders at every depth, spares inotify, and does not tell about files Cosmo itself draws (thumbnails). (023cb67)
- **G12** A list is cut at 500 rows per group with the rest a click away; counting lines of untracked files is bounded. (386de20)
- **G13** The trust question names the folder: two projects can share a name. (2be9dc3)
- **G14** A PR's branch is moved forward to its present head. (8aafd6d)
- **G15** Searching refs starts no git per key; cancelling a search stops ripgrep. (13070d2)
- **G16** Conflict radar: compare hunks against one merge-base as git would, in the background; say a new conflict once. (8f3759d)
- **G17** Only the very same request is one with the one that runs: its commit, branch or stash belongs to the key. Others wait for their turn. Before, the second of two quick cherry-picks was told as done, and was not. (git_quick)
- **G18** Windows links files only for administrators and developers. Where a file cannot be linked into a task folder, it gets a second name, and on another drive a copy; before, `AGENTS.md` was simply not there. Such a file is no work of the folder as long as it says the same as the project's. (task_folders: "has the files of the project as another name…")
- **G19** Windows comes without git. The pages of a repository say that it is missing and how to get it; what fails before a page knows its repository is an answer, too, and no reason to wait. Issues of Linear and Jira need no git. (git_facts: "says on every page that git is missing…")
- **G20** What a page of a service shows of this computer (the worktree of a pull request's branch) follows this computer, not the next question to the service a minute later. (features/forge)

## T · Terminals and the background core

- **T1** Opening, splitting, restoring and restarting never wait: the pane shows "starting", keys and pasted text typed meanwhile arrive, and closing it meanwhile ends its shell. A starting shell counts as live. (b7ef785)
- **T2** A lost connection to the core loses nothing: reconnect, attach again, sync with a fresh screen. A client that lags is not dropped. A run whose core died is "interrupted", not "failed". (d1d2e41, 24bc057, b7ef785)
- **T3** Closing: SIGHUP, then SIGKILL to the whole process tree. (d1d2e41)
- **T4** A restored screen is given to the core too, or it is gone at the next restart. (29ec4ca)
- **T5** Several terminals attach with one listing; shells of workspaces in the background start when first shown; a project's environment is worked out once per workspace. (b7ef785, dae18a1)
- **T6** Synchronised output (DEC 2026) shows no half frame. Sixel decoding has a budget. (d1d2e41)
- **T7** Silence costs nothing: no polling of quiet terminals, no redraw of a page for terminal output, scrollback of idle terminals kept small. (d1d2e41, c752db7)
- **T8** A theme change opens no new connection and never waits for a core that does not answer; every live session still gets it. (29ec4ca)
- **T9** "Quit completely" waits at most 1 s for the core, then asks. (b7ef785)
- **T10** A new terminal starts at 60 × 12 or more. (7c8a450)
- **T11** Tab and Shift+Tab reach the program. Plain Ctrl+letter belongs to the program on Windows and Linux, so every app command also has a key that works there (Ctrl+Shift+P, Ctrl+Shift+W/O/E). (1a95a7f, d483638, e8773be)
- **T12** Option as Alt sends the ESC prefix on macOS where it types no character. (daecbad)
- **T13** Nerd Font icons show on every system. The font is picked from the installed monospace families. (b3594f7)
- **T14** The frame of the focused pane follows the focus at once. (7ea0b96)
- **T15** Find: the box fits a narrow pane and never covers the match; "1 match". (7c8a450, b055d4b)
- **T16** The core's socket path fits macOS's 104 bytes; the handshake has a time and a size limit. (daecbad, d1d2e41)
- **T17** On Windows the core runs from its own copy, so updates and installers do not touch it. (5a95c67)
- **T18** A hidden floating terminal says so in the status bar and opens from there. (ed525e8)
- **T19** Commands bound to keys can be run in a terminal again and again. (b7ef785)
- **T20** What the Microsoft Store installs (PowerShell 7) is on PATH as a link that can be started, but not followed: `stat` fails on it. Taken for no program, it closed every terminal at once. (terminals: "runs PowerShell, also the one of the Microsoft Store")
- **T21** On Windows programs in terminals are stopped one after the other, never at once: node-pty 1.1 changes its list of terminals in a thread per program and without a lock, and two ends at once took the background core down with everything in it (8 of 8 trials; none in turn). (term: "of many at once, as they start and at rest, takes nothing else down")
- **T22** A path that is dropped on a terminal is written for the shell that runs there: PowerShell, `cmd`, bash and WSL have quotes of their own, and WSL other names for the files. (term_signals: "are quoted for the shell that gets them")

## A · Agents, sessions, chat

- **A1** A Codex session file is looked for in the two newest folders by name, not by the folders' dates. History, statistics and quota do not skip by folder date either. (ba419de)
- **A2** An agent is ready when its input box is on screen; no fixed 20 s wait. (ba419de)
- **A3** A record over 8 MB without a line end is skipped; reading goes on. Records are keyed by file and byte, so reading again gives no doubles. The last position is kept at quit. (7893326)
- **A4** Long chats are trimmed in one go (5500 → 5000), and indexes are not rebuilt per message. (7893326)
- **A5** Queued messages have ids. Delete, move, steer and edit go by id; an edit of a message that has just been sent comes back to the box. (bff49ba)
- **A6** One press of Enter does one thing. Ctrl+Enter with text does not also send the first queued message. (e5b421a)
- **A7** A message that ends in `\` gets a space after it when it is typed into an agent. (90c3ef6)
- **A8** Every session has its own draft. When sending fails the text comes back. (386de20)
- **A9** The Working line is what the agent says: no input box, rules, key hints or "esc to interrupt". (88ed586)
- **A10** Changing the account or rewinding: the old reader never overwrites the new one's position. (24bc057)
- **A11** Models and efforts come from each agent's own CLI, asked in the background after every start, one at a time, saved only when changed. No list in the code where the CLI has one. A notice ("No models available") is not a model. The CLI also says which model is its default, in what order the levels go and what they are called: a level Cosmo has no word for is shown by its own name. Asked again when a picker opens and the answer is over an hour old, after a sign-in and when the account changes. (d4451ca, 9931458, 650478e, and the user on 2026-12-22)
- **A12** Only efforts the model takes are offered. Claude `/effort`; Codex steps with Alt+, and Alt+. reading the footer, and says so when it has to wait for the next resume; its default model is read from the footer; OpenCode `provider/model#variant`. (7004ec2, d2975a1, c04cf8a)
- **A13** A usage limit is recognised for Claude, Codex and Antigravity; one unreadable limit file does not hide the others. (2654ad3, dceb063, 7893326)
- **A14** Deleting an account removes its links first and never the shared chats. (2654ad3)
- **A15** A scheduled automation does not start while its last run goes on, and says so. (8aafd6d, c77bbe9)
- **A16** `ask_user`: the waiting tool takes only its own answer, and a cancelled one swallows none. (52f11e7, ff55bb1)
- **A17** An agent working for 5 s without output is not at once idle; the state and the reply can come in either order. (f54d641, 4515dea)
- **A18** Stopping all agents: written in words, red, beside the ones that run, only when some run, asks first with their number. (939518e, 0b2c5db)
- **A19** A session started from a page stays on that page when the page asks for it. (9506c2d)
- **A20** Old results never replace those of a newer choice (session, file, account, search). (386de20)
- **A21** What is asked again because something changed is asked again also while the old question is under way: its answer comes from before the change. (An account chosen while the models were being listed kept the models of the other one.)
- **A22** A command that is written out goes with the first Enter; the list of suggestions does not take that key. (chat_menus: "gives back what could not be sent…")
- **A23** An agent that is installed while Cosmo is open is there when the window is in front again, with its models. "Check again" and its page ask it, too, while it listed none: the button found Grok, and its list stayed empty. (main/agents: "an agent installed meanwhile…"; app/agents: the same in the window)
- **A24** Levels that differ by account or model come from the agent, never from a list of Cosmo's: Grok refused all four that were offered for it. (main/agents: the same)
- **A25** A sign-in file with nothing in it is no sign-in: Grok empties its file when it signs out, and the button to sign in again never came. (agent_auth: "counts login files and variables where no command tells")
- **A26** The window may load itself again, and nothing else. While that was forbidden, too, the dev server could not renew it after a change of code: half of it was old, and texts showed their keys. (window_rules: "loads itself again, and goes nowhere else")
- **A27** An agent whose command was changed to something that is not there stays in the list, with the name of that command and the way back to the usual one. It went to those that can be installed, and its settings with it: nobody found them again. (agents: "an agent whose command is not there stays in the list…")
- **A28** On Windows the `cosmo` command is two files: `cosmo.cmd` for PowerShell and `cmd`, and `cosmo` for Git Bash, in which Claude Code runs its commands and which finds no `.cmd` by its bare name. With the first alone an agent in its terminal could not ask, report or hand work on. (install_cli)

## R · Driving agents

The rules are those of `docs/harness.md`. These were broken in this app's first version (found by review, on 2026-12-22); each line names the test in `tests/core/orchestrator` that holds it now.

- **R1** A message the agent never showed is "unconfirmed", not sent; it goes again only by `sendAgain`. (delivery: "that the agent never shows is not confirmed…")
- **R2** A card says allowed or denied when the agent took the answer; one its hook did not wait for goes to the prompt, and nowhere when there is none. Requests are matched by tool and input. (permissions: "that its hook let go" (3), "that another tool’s end does not concern stays open")
- **R3** An agent that left a program running does not sleep, and says which. (background: "says what still runs, and does not sleep before that is over", "is looked at once more right before it sleeps") Helpers of its own that go on after its turn keep it at work. (connected: "are waited for, with what they find…") The answer of one that left its tests running waits for them; without that the one that asked was told "STARTED". (left_running: "waits until that is done and the agent said what came of it")
- **R4** Only waiting for the model can be a stall; the record tells, not the spinner. (time_rules: "that waits for the model for long is stuck, though its spinner turns…")
- **R5** What an agent can do is asked of `session/abilities.ts`, never of its name. (turn_cut: "is in its session; the rest is refused with the reason")
- **R6** On a usage limit nothing is typed, however the turn ended, and the limit is saved with the session. (limits: "holds what waits for the agent…", "is remembered by the next Cosmo…"; accounts: "opens a queue that a usage limit holds…")
- **R7** A command is a prompt of its own, in its place, and never goes into a running turn; a path is text. (commands: all)
- **R8** An agent cut off in a turn is told to look first, three times in ten minutes at most, and only when the caller wants it. (turn_cut: "is told to look before it repeats…", "is told three times in ten minutes at most…")
- **R9** A hand-over names the changed files, how much it left out and where the whole is. (lifecycle: "that take over know the plan, the changed files…")
- **R10** After a limit one session of an account goes first; the next follows when its turn went well. (limits: "wakes the sessions of an account one after the other")
- **R12** Work that went wrong is told as that, with why, and never as done. (delegation: "that went wrong says so, with why")
- **R14** A stop also ends the command that was running, where the agent itself does not. (link: "ends what a turn still runs when the user stops it…")
- **R15** A signal ends Cosmo in order and asks nobody; after a hard kill or a crash no agent goes on with its turn. (process: "leaves nothing behind that works on by itself…"; main/start_end: "ends in order by %s, and asks nobody")
- **R16** A warning that cannot be written is not warned about: without its terminal the background core would have done nothing else any more. (process: the same)
- **R17** What a check printed goes to agents without the folder of the project in front of its files, also on Windows, where programs write it with `\`, with `/` or as `file:///C:/…`: it cost tokens each time, and the same failure looked new in every worktree. (checks)

## P · Processes, control socket, MCP

- **P1** Every program Cosmo starts has a time limit, bounded output and no window on Windows, and is collected when it ends (no zombies). (ff55bb1, 8aafd6d, d1951fd)
- **P2** Control socket: a request line of 8 MiB at most, 64 connections, read and write limits; what a gone client asked for or subscribed to is dropped; every wait ends within an hour. It wakes the app at once. (023cb67, 038e538)
- **P3** A command on another machine reads the same in every shell there; ControlPath fits macOS's limit; forwards do not hang on the main connection. (8aafd6d, 023cb67)
- **P4** A word of others that names a folder is checked as a path: empty or `../..` can never delete one, like the version of an agent in the registry. (ff55bb1)
- **P5** Nothing rewrites the user's own MCP servers; their files stay links and keep their permissions. (ff55bb1)
- **P6** Header secrets are named by the server's id. A failing keychain is not "no token" for ever. (ff55bb1, 8aafd6d)
- **P7** On Windows the PATH entry keeps `%VARIABLES%` and REG_EXPAND_SZ, and reading it starts no PowerShell. (d1951fd, e50cafb)
- **P8** A `.cmd` on Windows sees at most 8191 characters of PATH. (2ef9bbc) `pathForCmd`
- **P9** Ports are matched on whole path parts: another project's server is never stopped. (d1951fd)
- **P10** Linux memory: threads are not processes. (2be9dc3)
- **P11** Keep-awake ends with Cosmo, and a failed start is not tried again each tick. (d1951fd, c77bbe9)
- **P12** The CLI works without the app where files are enough, and says when it needs the app. (89a190f)
- **P13** The folder on the command line may be relative or start with `~`; one that is no folder is reported. (ddf6630)
- **P14** `certificate-error` is answered after the event, not in it: for a request a page makes behind its back, Electron still reads what the answer frees, and the whole app ends without a word. (browser_edges: "shows a certificate that is not valid…")
- **P15** What the window can do and an agent has no way of its own for (unlike files and git) has a `cosmo` command, and with it agents can do it over MCP (`app`); not so accounts, and settings that would give an agent more rights. A command that only looks is entered in `LOOKS` (`src/cmd/agent_tool.ts`); without that a session that only plans cannot use it. (agent_tool.test)
- **P16** A page an agent works in is never hidden, also when no window shows it: the engine draws a hidden one once a second, and with Cosmo behind a window that fills the screen a picture of it never came (20 s each, and all that waited behind it). It stands outside of the window and reaches into its corner by two points, which its round corner leaves empty. While the agent works it counts as seen and as focused (`hold`): else a page that comes up behind another program's window paints nothing, and until its first paint the engine throws every press away, without a word. Playwright starts the engine so that this cannot be seen: it is tried in the app itself. (browser_agent: "keeps the page drawn…")
- **P17** In `replMode` the engine gives a promise back instead of waiting for it. (agent_tools: "gives an agent the browser with its tabs…")
- **P18** What an agent does in the browser costs a request of the model for every call, with the whole talk in it: several steps go into one call, the answer says once what came of them, and a picture is in the answer and need not be read from a file. (mcp_browser: "does several steps in one call…", "brings a picture with the answer…")
- **P19** The answer names the request that failed, not only that there was an error; and `wait` ends early once a request that was to change something was refused, nothing is under way any more and nothing moves on the page. Who waits again is taken at their word and waits to the end. (browser_commands: "says which request was refused…")
- **P20** Computer use says "done" only of what the system let through. macOS 27.3 lets the user allow single apps and drops keys and clicks without a word, Wayland gives an empty picture: both are asked before, and refused with the reason. A page made with web technology tells what is in it some seconds after it was asked, once. (desktops)
- **P21** Windows does not tell in which folder a program runs, and `node server.js` names none. What listens under a terminal or an agent of Cosmo belongs to the folder of that one; before, the browser waited for ever for the server it had started itself. (programs)
- **P22** Windows calls a program `node.exe`. What is asked by its name (whether it runs others, for one) is asked without that ending: every server of a project was called `node.exe` in Ports, not `vite`. (ports)
- **P23** One folder of PATH that the system does not let Cosmo read hides no program of the others: the search threw there, and with it all that starts a program. The list of all programs comes from Windows' kernel, never from WMI: that needed 200 ms for it instead of 7, and its client in PowerShell sometimes answered with nothing but "a general error", which Ports showed in red and asking again did not help. (process.ts, processes.cs)
- **P24** On Linux a program can hold the listening socket of the one that started it without using it. A port belongs to the one that opened it: taking any of them, the browser of a task opened a port of Cosmo itself as the page of its agent, and Stop in Ports could reach the wrong program. (ports)
- **P25** Windows gives the id of a program that ended to the next one, so nothing is ended by the id of a program that is known to be over. After an agent or a terminal had ended by itself, `taskkill` was still sent its id to find what it left: that could end a program of somebody else, with all it had started. What was left is found by its parent and its time. (process/tree)

## U · Updates, start, quit, packages

- **U1** Installing is only renaming, all or nothing, with the old version back when a step fails, and the reason shown at the next start. No installer is run. (3845edf, 91a56ad)
- **U2** The new version waits for the old one to end. Quitting during a download applies nothing. (3845edf, 8aafd6d)
- **U3** The manifest's signature is checked with the built-in keys; on macOS the package must carry the same team id. (61bc826, 8aafd6d)
- **U4** A failed check is tried again after 1, 2, 4 … 30 minutes. A new download clears the old failure note. (56d0d23, f113435)
- **U5** Closing the main window quits, once, and unsaved text is written first. Quit in a pop-out asks like the main window. (038e538, dae18a1)
- **U6** At start nothing waits for git, and only the 200 newest session records are read, plus those that ran at the last quit. (3d5bbe3, b7ef785)
- **U7** In the background (window not in front) no scans of ports, PRs, resources and counts. An idle window draws nothing. (038e538, 3611267, 9cb34d8)
- **U8** A macOS package is signed, notarised and stapled; codesign is tried again when Apple gives no timestamp; never name a variable `SIGN` in the Linux build. (f597352, 3b64eef, 2ca56d0)
- **U9** On Linux one set of window buttons: the system's or ours. (ddf6630)
- **U10** A window's place is kept only after the user moved or sized it. On a scaled screen Windows makes a window some points larger than it was asked to; kept as it was opened, a page in a window of its own grew with every start. (pop_outs)
- **U11** What lasts for a while on the screen counts from its first picture. A page chosen at the left kept still for 600 ms from the click: on a busy Windows PC it was drawn after most of that, and slid in after all. (kit/mark)
- **U12** A window or a pane that has to look first says that it looks. Windows lists its programs in a second or more, and until then Resources was an empty frame and the browser an empty page. (resources, browser/start)
- **U13** On Linux a window is shown when its page is loaded, not when Electron calls it ready: on Wayland a hidden window is not drawn, so it is never ready, and Cosmo ran there without any window. Tests did not see it, Playwright also works in a hidden window: one of them asks whether it is on screen. (windows)
- **U14** Windows and Linux draw the window's buttons into the page, at the upper right. They get a strip of their own, and the sheet begins below it: a page's head that only kept its end free still had them over the corner of the sheet, and little was left to take the window by. What only a Mac was looked at with is not done. (app/frame, windows)

## E · Editor, files, notes, notebooks

- **E1** Unsaved text survives closing the view, the app and a change of file or note; where it cannot be saved it goes to `.cosmo/runs/recovered/` and the user is told. Deleting a note uses the trash. (dae18a1, 13070d2)
- **E2** Saves of one file go one after another; the disk is read just before; a file that was changed, deleted or became binary is a conflict. (dae18a1)
- **E3** A formatter runs on manual save only, can be undone, and never empties a file (empty output, or it rewrote the file itself). (dae18a1, 13070d2)
- **E4** A file that is not UTF-8 opens read only. (dae18a1)
- **E5** Importing never copies a folder into itself, through links or letter case either. (dae18a1)
- **E6** Parsing CSV, Markdown, PDF, diffs and highlighting big files happens off the window's thread; a PDF stream is bounded at 256 MiB. (dae18a1, 13070d2)
  Here PDFs are read by pdf.js in two workers of their own, in parts; it offers no bound for one stream.
- **E7** Images in Markdown: relative to the file, `/` from the worktree, `data:`, `%20`. (2be9dc3)
- **E8** Quick Open fills when the files arrive, also when it was opened first. (5ae8a5e)
- **E9** The diff draws only visible lines, colours the whole width, and marks notes only when they change; a card in the chat shows 60 lines and then "more". (386de20, 96f2c19)
- **E10** Restarting a notebook's kernel does not add a polling loop. (13070d2)
- **E11** `Ctrl+Shift+Z` redoes in every text of Cosmo on Windows, too; the editor's own keys have only `Ctrl+Y` there. (editor)

## D · Diagrams, screens, contracts

- **D1** Replies of agents are read leniently: flags, numbers, lists and `{table, column}` where text was expected; one bad field never loses the diagram. (aecb598)
- **D2** Finding JSON or HTML in a reply survives closing marks before opening ones; new ids never collide; control characters do not reach SVG. (ab3c225, 7893326)
- **D3** Labels never lie on boxes, boxes never on arrows, arrow heads end on the drawn edge. Labels stay readable zoomed out (11 px, drawn from 3 px). (28cc0d3, 5b03af3)
- **D4** Wheel zooms at the pointer one step (× 1.2) a notch; a trackpad pans; Ctrl/Cmd + wheel and pinch zoom; middle button and Space pan, also when released outside. (28cc0d3, b675ecc)
- **D5** Adding a shape or opening the inspector keeps the view. The canvas stops fitting itself once the user touched it. (2be9dc3, 7c8a450, fc5e8a5)
- **D6** PNG export is bounded at 64 megapixels. A thumbnail browser has 30 s and one instance per picture; cleaning `home` leaves `home-page`. (f650df2)
- **D7** Pages read again only when their own folder changed, off the window's thread, and never over what was opened meanwhile. (d94bc14, 13070d2)
- **D8** Only the app's own pages talk to the app; an embedded site cannot. Links in a screen open in the system browser, and only after a click; never `file:`, `data:`, `javascript:`. (c1642d8, fac5e5d, fc5e8a5)
- **D9** Shortcuts work while a page inside the window has the keyboard, and the keyboard always comes back. (b9a3622, cebb1d5, c23c988, f4535e8)
- **D10** A new screen never overwrites one. Turkish letters in names become ASCII. (de5283e, 6c942af)
- **D11** Mermaid with non-ASCII text, and an unfinished block while it streams, break nothing. (d1951fd, 386de20)
- **D12** YAML contracts with the usual mistakes are repaired, and the page says which lines. (2f5cfc4)

## K · Keys, focus, hover labels

- **K1** Holding a toggle's key runs it once; a quick second press runs it again. In the window `event.repeat` says so. (85d6191, c487dae, 7c9305b)
- **K2** Whatever closes gives the keyboard back to who had it; the focus is never nowhere. (7df5986, 0846939, b62891f)
- **K3** Escape closes the topmost thing only: menu, then dialog; in a field it empties or cancels first; it never stops the agent while something is open. (a702f9c, 96f2c19, cbf546d)
- **K4** While onboarding or a question is open, shortcuts open nothing under it. (4388fd1)
- **K5** Hover labels: gone at a press, never over a menu or dialog that has just opened, never over an open menu's rows. (56ce1a5, 4ca76be, 207b748, 2c86e66)
- **K6** Recording a shortcut does not run it. (a0ee4ad)
- **K7** The new-terminal key inside Tabs opens a tab. (875bc87)
- **K8** The palette ranks: the name itself, starts with it, a word starts with it, contains it, letters in order, then details. (76f04f0)
- **K9** The key that opens a field does not go on into it: an Enter that opens a note would else be its first line. (menu_keys: "steps from change to change…")
- **K10** Going from task to task keeps the order it began with, though a task that was looked at moves to another group. (window_menus: "walks through finished tasks and back…")
- **K11** After Escape ends a drag, the click still comes when the button is let go: it opens nothing. (board: "shows the worktrees…")
- **K12** After a change of tabs the keyboard is somewhere: in the page, or in the address of an empty tab. Which tab is next is worked out where the tabs are, not in the window, which hears of them later. (browser_tabs: "opens several pages in tabs…")
- **K13** A key means one thing in one place. Terminals lie in tabs, and the tabs hear first: off macOS `Ctrl+Alt+]` was theirs, too, and never came to the panes. `Ctrl+Shift+F` in a terminal there finds in the terminal. (chord: "gives a key of terminals and tabs to one command each…")

## L · Layout and looks

- **L1** Every page works at 1000 × 680 with the sidebar open, in Turkish: nothing is cut at an edge, overlaps or leaves the window; toolbars wrap or shrink; the main button always shows. (51cd6bf, 661eb2d, 9f78ac5, f9acfdc)
- **L2** Paths shorten in the folders first; the file's name stays. Text that is cut shows whole on hover. (093fd21, f3996e9, 839deb6)
- **L3** Selected rows, tabs and sections are scrolled into view, by keyboard too. (4a649ab, a224af6, be9c8db)
- **L4** A menu without room below opens above; it never covers its button. Long lists scroll inside their dialog. (93c52e3, 468af38)
- **L5** Toasts do not cover what the user is about to press, do not pass clicks through, and go when answered. (621cdef, 6930021)
- **L6** Tips and the pet wait while anything is over the page, and never cover where one types. (a132a4b, 074f4aa, ad78634)
- **L7** Hiding the sidebar neither rebuilds it nor moves the title; the logo keeps clear of the macOS buttons. (ce8781f, aaed7d0)
- **L8** Singular and plural, in both languages; no English in Turkish ("5 dk", not "5m"); a language change reaches texts already on screen. (648e4e2, b055d4b, f861a7e, 6ff4cf0)
- **L9** A title stands once on a page. Buttons do not jump between steps. (e4c01ed, 4388fd1)
- **L10** Animations can be turned off, come to an end by themselves unless an agent works, stop out of sight, and never move the whole window at the screen's rate. Those that go on while an agent works change only `transform` and `opacity`, of boxes and not of an `svg`, and go in steps: the pet alone took 17 % of a core. Seconds of the processor mislead here, an idle Mac runs slowly: count how often the page is made anew. (dceb063, c77bbe9; they were off by default until the user asked for them on 2026-12-23)
- **L11** Italics slant on Linux: ship the italic face. (3e37707)
- **L12** An empty state offers what to do and no useless controls. (7c4d254)
- **L13** `showPopover` and `showModal` throw for an element that is in no page any more, and what throws while React draws took the whole window with it: a dialog closed in the moment it opened left it empty until the next start. Look at `isConnected` first; and the window as a whole stands in a `Boundary`, which offers to try again. (kit/toasts, window.tsx)

## S · Speed

- **S1** Nothing on the window's thread, nor on the main process's, reads files or waits for processes while something is drawn or typed. (8a12608, 386de20, 3d5bbe3)
- **S2** A change reaches only the views that show it. Saving a file does not reload every page. (038e538, 6fc0143, d94bc14)
- **S3** What is off screen neither reads nor draws. (386de20, 13070d2)
- **S4** Opening and closing dialogs a thousand times leaves the memory as it was. (98f08b0, 20f3fe2, da2ab99)
- **S5** Measured, not guessed: 50 sessions in the sidebar, 2000 chat entries, 10 000 files, 1000 openings. (09c32c6)
- **S6** What is known at once is shown at once. The worktrees stand in git's own files; their states take one `git status` each, 2.3 seconds for 40 of them on Windows, and all that time the list was empty. (git/trees)

## V · Voice

- **V1** A blocked microphone gives silence, not an error: half a second of zeros says where to allow it. (392e9d2)
- **V2** Models are checked against a pinned SHA-256. Nothing but the download leaves the computer. (97b8066)

## X · Tests and builds

- **X1** Tests never read the user's home, accounts or agents, and leave no folders behind. (fd31c05, 46e4dc3)
- **X2** A test waits for what it needs, not for a time; the fake agent's turn lasts while the test holds it. (5ca67b4, 4515dea)
- **X3** A test that could not run is not a pass. (408bbad)
- **X4** The CLI is built and tested by itself too. (27ae36b)
- **X5** Nothing the window loads needs Node, also not by a detour over a file of the core: types and code tests say nothing, and the window stays empty. (The agents a user adds were read from the disk in the catalogue, which the window reads for its names.)
