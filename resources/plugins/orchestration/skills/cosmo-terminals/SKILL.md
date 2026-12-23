---
name: cosmo-terminals
description: "Run and watch long-lived programs in Cosmo's own terminals through cosmo terminal and cosmo pane: dev servers, watchers, logs, REPLs, a program that asks questions. The user sees them and they outlive your turn. Use when a command keeps running, when the user should see a program run, or to read what a terminal of theirs shows. Only inside Cosmo."
metadata:
  short-description: keep a dev server or watcher running where the user sees it
---

# cosmo-terminals

Your own shell tool is right for commands that end. Use a Cosmo terminal for what keeps running (a dev
server, a watcher, a tunnel), for programs that need a real terminal, and for what the user should see.

## Look before you start one

```
cosmo terminal list                         # id, name, running or exited, folder
cosmo terminal read <id> --limit 80
cosmo ports                                 # what this workspace's programs listen on
```

A dev server that already runs is the one to use. Starting a second one takes another port and leaves the
user with two.

## Start, wait for a sign, go on

```
cosmo terminal create --cwd <folder>        # prints the new terminal's id
cosmo terminal rename <id> "web dev server"
cosmo terminal send <id> "npm run dev" --enter
cosmo pane wait-output <id> --regex "localhost:[0-9]+" --timeout 60000
```

- Wait for the text that means *ready*, not for a number of seconds. Match what appears on failure as
  well (`--regex "ready in|error|EADDRINUSE"`), so that a crash does not cost the whole timeout; then read
  which of them it was.
- Without such a text, `cosmo terminal wait <id> --for idle --quiet-ms 2000` returns once the terminal
  was quiet, and `--for exit` once its program ended.
- `cosmo pane send-keys <id> ctrl+c` stops a program; `cosmo terminal close <id>` closes the terminal.
- Terminals open behind the user's work. `--focus` brings one to the front: only when the user asked to
  see it.

## Read economically

`cosmo terminal read <id> --limit 40` after each step is enough for nearly everything. For more, write the
program's output to a file and search in it instead of printing hundreds of lines.

## Other agents

Most agents of Cosmo have no terminal: Cosmo is connected to them directly. `cosmo agent read <agent>` then
gives the conversation, `cosmo agent send <agent> "…"` sends a message, and `send-keys` is refused with
`agent_has_no_terminal`.

## Rules

- The user's terminals are theirs: read them when that helps, but type into one, or close one, only when
  the user asked for it. In those you made yourself you are free.
- Never type passwords, tokens or one-time codes into a terminal. Ask the user to do it there and wait.
- Close what you started once it is no longer needed. What should stay (the dev server the user goes on
  with) belongs in your report, with its name and address.
