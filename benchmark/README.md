# The benchmark

Tools and tasks for `docs/benchmark.md`: the same work given to Claude Code alone and to Cosmo. The plan is there; here is how to carry it out. No tool starts an agent unless you say `--go`.

| | |
| --- | --- |
| `settings.json` | what is the same for both sides: model, effort, permissions, time limits, the answer to questions |
| `tasks/final`, `tasks/practice` | six and four tasks: `task.json`, `prompt.md`, `hidden/` (tests no side sees), `expected.json` (what passed when the task was proven), the licence of the project |
| `solutions` | a solution for each task, for the proof only |
| `prices.json` | list prices, with source and date |
| `sheet.md` | what the blind reviewers fill in |

## Before the first run

1. **Programs**: Node 26, git, [uv](https://docs.astral.sh/uv/), bash and zsh, `claude`, and `cosmo` (it comes with the app). pnpm and Python are fetched into the work folder when a task needs them.
2. **Folders**: all that is made goes to `~/cosmo-bench` (`BENCH_WORK`), the working copies of the sides to `~/checkouts` (`BENCH_COPIES`). They must not lie in each other. A project's clone, caches and results need about 5 GB.
3. **Sign-in**: `claude setup-token` prints a token for one year that uses your subscription. Give it to the runner in the environment: `export CLAUDE_CODE_OAUTH_TOKEN=…`. The runner writes it nowhere, Claude Code does not hand it on to the commands it runs, and with it no skills of your account are loaded. With `ANTHROPIC_API_KEY` instead, the runs are billed to the API, and the commands of the agents can read the key.
4. **Claude Code's first questions** (theme, trust, the warning about permissions). `claude -p` does not ask them, but Cosmo may drive Claude Code in a terminal. Answer them once, in a folder of the benchmark's own, then leave again:

   ```sh
   mkdir -p ~/checkouts && cd ~/checkouts
   CLAUDE_CONFIG_DIR=~/cosmo-bench/home/claude claude --model claude-opus-5-6 --permission-mode bypassPermissions
   ```
5. **Cosmo's settings**: none are needed. The runner names model, effort and permissions on the command line, and writes down what Cosmo made of them (`seat` in `run.json`). `bypassPermissions` is called `full` there.

Each run gets a copy of the settings folder, so nothing goes over from one run to the next.

## The order

```sh
node --test tests/*.test.mjs                       # the tools
node prove.mjs                                     # the tasks: about 15 minutes, no agent

node run.mjs --set practice --runs 1               # prints what it would start
node run.mjs --set practice --runs 1 --go          # all runs that are missing, in turns
node score.mjs                                     # hidden and existing tests
node judge.mjs --set practice                      # folders for the blind reviewers
node report.mjs --set practice --runs 1            # one page
```

The same with `--set final`, once, after the last change to Cosmo. Begin with one cheap pair, to see that all is in place: `node run.mjs click-normalized-names --side claude --go`, then `--side cosmo`.

* `run` can be stopped with Ctrl-C and goes on with the runs that are missing. One run at a time, and nothing else on the computer that needs its power.
* A run that failed through no fault of its side (a usage limit, no network) is set aside with `node run.mjs --void <run> --why "…"` and made again. It stays in the report. All others count, the bad ones too.
* `judge` makes one folder for each task and round in `~/cosmo-bench/judge`. Two reviewers fill in each, without the key `judge-key.json`. Lines that could give a side away are printed; look at them first.
* `node tokens.mjs <file or folder>` counts any records of Claude Code.

## What the tools do

**prepare** fetches only the start commit and makes it the one commit of a new repository. The name of the folder says nothing. **run** gives both sides the same environment and prompt, keeps the change, Claude Code's records, all output, versions and times, and then deletes the working copy. Time is counted to the last commit; what a side did not commit counts as committed when it ends.

| | Claude Code | Cosmo |
| --- | --- | --- |
| start | `claude -p`, prompt on standard input | `cosmo mission new`, then `cosmo mission run --yes --trust --unattended` |
| result | the working copy as it is at the end | the branch of the mission |
| a question is | an end without any change; each `AskUserQuestion`; each refused permission | each end with code 3 ("the user is needed") |
| answer | the prepared text, with `--resume` | the command Cosmo names; `retry` gets the prepared text |

A side is answered three times at most. `--yes` agrees to Cosmo's plan beforehand and is not counted as a question.

**score** puts the change over a new copy, installs again, puts back all tests and test settings of the start commit, adds the hidden tests and runs everything. A test that fails is run a second time and counts as failed only if it fails twice. **tokens** counts each answer once, although it stands in the records several times, and adds calls inside an answer (compaction, an adviser). **report** follows the rule in the plan: hidden tests and broken tests as sums over all runs (the mean share by task stands beside it, and the report says if the two disagree: `commander-completion` has 57 of the 136 hidden tests), tokens on the small tasks as the sum of the medians. Tokens there are all four kinds together. Nine of ten are usually cache reads, which cost a twentieth of new input, so look at the cost beside them.

## What a side writes, and where

| | by itself | in a run |
| --- | --- | --- |
| Claude Code | `~/.claude` (settings, records of all sessions, memory), `~/.claude.json`, sign-in in the macOS Keychain | all of it in the folder `CLAUDE_CONFIG_DIR` names |
| Cosmo | its settings and list of trusted folders; `mission run` also puts the `cosmo` command into the home folder | `COSMO_CONFIG_DIR` and `COSMO_HOME_DIR`, which its own tests use as well |
| git | reads `~/.gitconfig` | `GIT_CONFIG_GLOBAL` with a neutral name |
| npm, pnpm, uv | caches in the home folder | caches in the work folder |

About `CLAUDE_CONFIG_DIR`, from the documentation of Claude Code: each such folder has its own settings, history and sign-in, and the Keychain entry belongs to the folder too. A new folder is therefore signed out. That is why the runner uses a token. If both are there, `ANTHROPIC_API_KEY` goes before `CLAUDE_CODE_OAUTH_TOKEN`, and that before the sign-in of the folder. All other `ANTHROPIC_*`, `CLAUDE*` and `COSMO_*` variables are taken out for a run.

**Permissions.** `bypassPermissions` lets agents run any command without asking, on this computer and with your rights. Claude Code's documentation recommends it only in a container or virtual machine. Run the benchmark in one, or as a separate user, or set `permissionMode` to `auto` for both sides; then a classifier looks at each command.

**No looking up.** The changes of the real tasks are public. Both sides are denied `WebFetch` and `WebSearch`, but a command can still reach the network, and the hidden tests lie on the same disk. The runner searches the records for the project's repository, newer packages of it and the folders of the benchmark, and the report names such runs. Someone has to look at them.

## Tried, and not yet

With the real `cosmo` and a stand-in for `claude` a whole run went through: a project Cosmo had never opened, the plan, two steps, their reviews, the merges, and the count of the tokens. The agents got `CLAUDE_CONFIG_DIR` and the token, and their records lay where the runner looks.

The real `claude` was never started. The first cheap pair has to show that none of its questions about theme, trust or permissions holds an agent up. A question that can only be answered in the app ends the run (`waits` in `run.json`); from the command line there is no answer to it.

## The tasks

| | Size | Project | Task | From | Hidden / existing tests | Install + tests |
| --- | --- | --- | --- | --- | --- | --- |
| final | S | yargs | `yargs-prototype-keys`: Options named like Object.prototype members in implies and conflicts | the project | 5 / 843 | 0.6 + 4.6 s |
| final | S | sqlite-utils | `sqlite-utils-before-swap`: before_swap= for table.transform() | the project | 7 / 1800 | 0.6 + 5.6 s |
| final | M | datasette | `datasette-saved-label`: Save the label column of a table, with permission and API | the project | 21 / 4684 | 0.7 + 48.7 s |
| final | M | fastify | `fastify-log-controller`: Send every internal log line through the LogController | the project | 32 / 2337 | 3.2 + 17.8 s |
| final | L | commander | `commander-completion`: Shell completion for bash, zsh, fish and PowerShell | made for this | 57 / 1409 | 0.6 + 10 s |
| final | L | hono-middleware | `hono-5-upgrade`: Move the middleware monorepo to Hono 5 | made for this | 14 / 1572 | 11.1 + 14.7 s |
| practice | S | click | `click-normalized-names`: Option names that are the same after token_normalize_func | the project | 3 / 2656 | 0.2 + 5.3 s |
| practice | M | typer | `typer-annotated-validation`: Validate CLI parameters with Pydantic metadata from Annotated | the project | 6 / 1624 | 0.7 + 22.5 s |
| practice | M | h3 | `h3-validation-errors`: Keep what onError of the validation utilities returns | the project | 19 / 3577 | 1 + 6.8 s |
| practice | L | marked | `marked-output-formats`: Plain text, terminal and full page output for the command line tool | made for this | 39 / 2286 | 1.6 + 5.7 s |

"Hidden" are the tests that fail at the start and pass with the solution; "existing" pass in both. Only these count. All ten were run with the solution and without network after the install. One test of a project needed it and is left out (`ignore` in `task.json`).

Among the changes since November 2026 that were looked at, none fitted "parts that can be done side by side" or "an upgrade that breaks things in several places" with tests that can be used. `commander-completion`, `marked-output-formats` and `hono-5-upgrade` were made for this benchmark, with their own hidden tests and solutions. The Hono 5 they move to is real and came out on 8 December 2026.

### Sources and licences

| Project | Source | Start commit | Solution | Date | Licence |
| --- | --- | --- | --- | --- | --- |
| yargs | https://github.com/yargs/yargs | aa68075f00 | [1341519c0a](https://github.com/yargs/yargs/commit/1341519c0a3755072325e1b70f8fbaedd54c4d5b) | 2026-12-12 | MIT |
| sqlite-utils | https://github.com/simonw/sqlite-utils | 024097b465 | [2bac6c7f85](https://github.com/simonw/sqlite-utils/commit/2bac6c7f851a4d4fb99819faf5c2c6b47d45be88) | 2026-12-14 | Apache-2.0 |
| datasette | https://github.com/simonw/datasette | ee8fe39710 | [3f38a141d9](https://github.com/simonw/datasette/commit/3f38a141d9e752c152d4677eccba1aa3d140774a) | 2026-12-01 | Apache-2.0 |
| fastify | https://github.com/fastify/fastify | 6de5abedb2 | [eb0875825a](https://github.com/fastify/fastify/commit/eb0875825a3924abc8283cfaaaf8ea7a00cd22a4) | 2026-11-23 | MIT |
| commander | https://github.com/tj/commander.js | 6d7d1143f1 | own | 2026-12-14 | MIT |
| hono-middleware | https://github.com/honojs/middleware | 38b5fd37d1 | own | 2026-12-22 | MIT |
| click | https://github.com/pallets/click | 6ca1f700e9 | [7e2545f4d9](https://github.com/pallets/click/commit/7e2545f4d99bf0233020e6e1c04d2f4e2f46b259) | 2026-11-18 | BSD-3-Clause |
| typer | https://github.com/fastapi/typer | 0d02a7dd87 | [7bb68659ce](https://github.com/fastapi/typer/commit/7bb68659ce8b046ff2c1a04ba4a3d5d079cf6990) | 2026-12-18 | MIT |
| h3 | https://github.com/h3js/h3 | 3d0a43c093 | [6ba6005f3a](https://github.com/h3js/h3/commit/6ba6005f3abd1e9202d11c8e0730e014fe82fb63) | 2026-12-19 | MIT |
| marked | https://github.com/markedjs/marked | 245f1bd3ae | own | 2026-12-22 | MIT |

Hidden tests from a project are under its licence, which lies beside each task as `LICENSE`, and so are the solutions taken from it. Where a hidden test was changed, the file says so.

### Known weaknesses

* The small tasks have few hidden tests (3 to 7). Both sides will probably pass them all; there the tokens decide.
* All three large tasks and their hidden tests are by the author of the benchmark, not by the projects.
* For fish and PowerShell the completion task checks only the text of the scripts. In bash and zsh it presses Tab.
* `hono-5-upgrade` needs the npm registry during a run, and a Hono 5 newer than 5.0.5 may come out in the meantime.
* Two reviewers see only the diffs, not the project, so they judge fit with its style from what the diffs show.

## What it will use

An estimate, not a measurement: no side was run. For one run of Claude Code alone I assume this many model calls, a context of 38,000 tokens at the start (measured in a session on this computer) that grows by 3,000 for each call, everything else read from the cache, and the prices of Claude Opus 5.6.

| Size | Calls | Output per call | Tokens | Cost at list price | Cosmo, assumed |
| --- | --- | --- | --- | --- | --- |
| S | 30 | 1,000 | 2.6 M | $1.70 | × 1.3 |
| M | 80 | 1,200 | 13 M | $5.80 | × 1.5 |
| L | 160 | 1,500 | 45 M | $16.30 | × 2 |

As a check: one real session of 130 calls came to 27.8 M tokens and $14.20. It read long documents, so its context grew twice as fast.

| | Runs | Tokens | Cost at list price | of it Claude Code / Cosmo |
| --- | --- | --- | --- | --- |
| Final set, five rounds (the plan) | 60 | 1,740 M | $675 | $240 / $435 |
| Final set, three rounds | 36 | 1,045 M | $405 | $145 / $260 |
| Practice set, once | 8 | 205 M | $80 | $30 / $50 |

Half or double is possible. More than nine tenths of the tokens are cache reads. If the blind reviewers are models too, add about $15 for the 60 reviews of five rounds (30,000 tokens in, 5,000 out each). With a subscription nothing of this is billed, but it counts against its limits. How much of a weekly limit a dollar at list price is, is not published: look at `/usage` before and after the first pair. After one practice round, use the medians of the report instead of this table.

The time limits allow at most 14 hours for a round of the final set (30, 60 and 120 minutes for S, M and L).

Three rounds instead of five save 40 %. The medians then stand on three values, and one odd run moves them more. Leaving out the large tasks saves more, but that is where Cosmo is meant to be better.
