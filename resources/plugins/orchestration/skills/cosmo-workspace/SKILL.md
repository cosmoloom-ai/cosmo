---
name: cosmo-workspace
description: "Find your way in Cosmo beyond your own task: look something up in past conversations, open a file or a diff in front of the user, tell them something without stopping, see the other projects, worktrees and ports, reach a machine the user saved, and check out only part of a large repository. Use when the user says we did this before, asks to be shown something, or when the work is on another machine or in another project. Only inside Cosmo."
metadata:
  short-description: old conversations, showing files, other projects, machines and ports
---

# cosmo-workspace

What Cosmo knows beside your task, and how to put something in front of the user.

## It was done before

```
cosmo search "discount rounding" --since 30d --limit 5
cosmo search "discount rounding" --folder <path>      # only conversations in that folder
```

This searches old conversations of every agent on this computer. Look here when the user says "like last
time" or a decision has no reason in the code or in memory. An old conversation says what was *said*: check
it against the code before you build on it, and put what still holds into memory (`cosmo memory add`).

## Show it to the user

| Need | Command |
| --- | --- |
| Open a file at a line | `cosmo file open src/cart.ts --line 42 --focus` |
| Open what changed in a file | `cosmo file diff src/cart.ts` |
| Tell them something and go on working | `cosmo notification show "Migration done" --body "3 tables, 0 errors"` |
| Need an answer | `cosmo ask --wait "…"`, not a notification |

`--focus` takes the user away from what they do: only when they asked to see it. A notification is for what
they wait for, not for progress.

## Around you

```
cosmo worktree list          # branches with a folder of their own, and whose they are
cosmo worktree set --comment "waiting for the API"   # one line the user sees at your worktree
cosmo repo list              # the user's projects
cosmo ports                  # what this project's programs listen on (--all: everything)
cosmo doctor                 # git, agents, remote and setup, when something does not work
```

Other projects and worktrees are to be read. Change something there only when the user asked for it.

## Another machine

```
cosmo machine list                       # what the user saved: ssh machines, WSL
cosmo machine status <machine>
cosmo machine ports <machine>
cosmo machine forward <machine> 5432     # prints the port to use here
cosmo machine unforward <machine> <local-port>
```

Use only machines the user saved. Do not add, rename or remove one unless you were asked to, and take back
the forwards that you made.

## Only a part of a large repository

`cosmo sparse list` shows the sets of folders the user saved. `cosmo sparse apply <name>` keeps only those in
your worktree; files elsewhere are then missing on disk, not deleted: `cosmo sparse off` brings them back.
Look there before you say that a file does not exist.
