---
name: cosmo-automations
description: "Create and care for Cosmo automations: prompts an agent runs on a schedule (hourly, daily, weekdays, weekly, cron or RRULE), with a precheck that skips runs with nothing to do. Use when the user wants something done regularly by an agent, such as a nightly dependency check, triaging new issues or a weekly report, or asks why a scheduled run did or did not happen."
metadata:
  short-description: run an agent on a schedule
---

# cosmo-automations

An automation is a prompt with a schedule. The open app starts it as a normal session, which the user can
read, answer and stop. Nothing runs while Cosmo is closed; a run missed by less than its grace time is
made up for.

## Before you add one

Settle these with the user, because each run costs tokens and works while nobody watches:

- **What and when**, in their time zone.
- **Where.** A run that changes code gets a new worktree each time (`--new-worktree`); one that only reads
  can use the main checkout.
- **What it may do without asking.** Default to "prepare and report". Pushing, merging, publishing and
  messages to other people need the user's clear yes, and then stand in the prompt word for word.

See `cosmo automation list` first: change an existing one rather than adding a second.

## Add

```
cosmo automation add --name "Dependency check" --trigger weekdays --time 08:30 --agent claude --new-worktree --precheck "npm outdated | grep -q ." --prompt "<the prompt>"
```

- `--trigger` takes `hourly`, `daily`, `weekdays`, `weekly` (with `--day mon`), a cron line
  (`"0 */4 * * *"`) or an RRULE. `--timezone Europe/Istanbul` when it is not this computer's.
- `--precheck` is a shell command that runs first: exit code 0 starts the agent, any other code skips the
  run. Use one whenever a cheap command can tell that there is nothing to do.
- `--reuse-session` goes on in the previous session while it lives, for work that builds on the last run.
  Otherwise every run starts fresh and knows only its prompt.

A prompt for a run nobody watches says where to look, what to do for each finding, what never to do, how
to end when there is nothing to do, and what the report contains. It cannot refer to this conversation.

## Try it and look after it

```
cosmo automation run <id>                   # now, without the precheck
cosmo automation history <id> --limit 10    # when, how it ended, which session
cosmo automation show <id>
cosmo automation edit <id> --time 07:45
cosmo automation disable <id>
```

Run a new one once while the user is there, and read the result together before leaving it to the
schedule. If a run failed or was skipped, `history` says why. `cosmo automation rm <id>` also deletes its
history: prefer `disable`, and remove one only when the user says so.
