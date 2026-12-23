# What makes Cosmo an orchestrator

Many programs open several agents side by side. Cosmo brings one piece of work to its end with several agents, and the user can trust the result without watching.

## The rule everything follows

**Agents think and write; Cosmo keeps the books.** Which step may start, who has which files, whether the checks pass, what goes back for a fix, when the user is asked, in which order work is merged: that is plain code (`src/core/missions`), tested without an agent. An agent that forgets, ends or claims too much cannot break it.

* A report is a claim. Cosmo runs the checks itself, in the agent's worktree.
* An agent that ends without a report has failed, never succeeded.
* Work that fails goes back to the same agent with the exact output, then to a fresh attempt that is told what went wrong, then to the user. Each has a limit.
* Two steps that change the same files never run at the same time.
* Everything is merged into the mission's own branch, one step at a time. The user's branch changes only when the user says so.
* **The user's words arrive as they are.** Every agent gets the goal word for word. A planner that writes it anew loses points of it and makes it four times as long (measured on 2026-12-23).
* Beside that, agents get what they need and no more: their step, their files, the reports they build on, what failed before (`missions/brief.ts`).
* **Who has read the project goes on.** The session that writes the plan has a worktree from the start and does the first step itself (`missions/planner.ts`, `by_planner`). A plan of one step therefore costs one agent, not two.
* **A second pair of eyes where it pays.** The review `large` looks at a step from 400 changed lines of code on; tests, texts and lock files do not count.
* Every token counts towards the mission, lost races and failed attempts too. A limit pauses it and asks.

## Three sizes of work

| | What happens | For |
| --- | --- | --- |
| **Task** | One agent, one worktree, checks after its report | most work; nothing is added that costs tokens |
| **Race** | Two or more agents do the same, the user picks | an open question of design, a hard bug |
| **Mission** | A plan of steps, several agents, checks, review, merge | what is too large for one session |

Cosmo proposes the size and says why in one line; the user can change it. A task must not become a mission because the app can do missions.

## How a mission goes

1. The user writes a goal. A planning agent decides whether it is work for one agent or for several, reading no more than it needs for that. For one, the plan is a check (`cosmo mission plan <id> --alone --check …`). For several, it is steps: brief, files, needs, checks, and who does it (a strong model where it is hard, a cheap one where it is not).
2. The plan is one page: steps in the order they can run, what runs side by side, what is wrong with it (`problems`). The user changes what they like and says **Start 3 agents**.
3. The planner takes the first step and Cosmo starts agents for the others (`progress.advance`). Installed packages come along into each worktree (`worktree_setup/dependencies.ts`). The user sees every step with its state, its agent's last line and its tokens, and opens any of them as a normal task.
4. Cosmo asks only at a choice, a stuck step or the token limit. All three can be answered in place.
5. At the end there is one branch, one diff and one report: what each step brought, what was checked, what it cost. Then **Open pull request**.

## What Cosmo has, and what comes

Here already: 40+ agents with chat or terminal, worktrees with setup and cleanup, crews, messages between agents, decision gates, a coordinator that may answer permission prompts, shared memory, line notes on a diff sent to the agent, idle agents put to sleep, several repositories in one workspace, several accounts, SSH and WSL machines, scheduled automations, MCP servers in one place, computer use, emulators, plugins and skills, planning, diagrams and screens.

**Without a window**: `cosmo mission run <id>` works on a mission in a terminal or a script, with the same driver as the app; with `--detach` it goes on when the terminal or the connection is gone, and `cosmo --machine <name> mission run <id> --detach` does that on another computer, so work goes on when the laptop sleeps. `--unattended` ends with exit code 3 when only the user can say how to go on.

**A browser in the task**, one for each worktree, on the project's dev server. The user clicks an element and writes what should change; the agent gets the element, its styles, its place in the source and a picture. Agents check their own work in the same browser with `cosmo browser`. They reach only the browser of their own task, and a site that is not local asks first.

**One feed of what happened** over all projects, for coming back after an hour: finished, asked, failed, merged.

What comes, each its own decision:

1. **Missions of another computer in the app**: their page and their questions, over the same commands with `--json`.
2. A phone app, and starting work from Slack or an issue: they need servers or accounts.

## Where ideas come from

Other products are looked at for what they can do and how it feels to use them. For the harness (`docs/harness.md`) the public source of one was also read, to understand which problems come up and how they can be solved; whoever read it wrote down ideas in our own words and no code, and those who write Cosmo's code work from that. Nothing is copied, and no other product's name appears in this project. Every line here is our own, under Apache 2.0; packages we use are in the notices.
