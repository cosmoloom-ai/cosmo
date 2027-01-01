# Contributing to Cosmo

Cosmo is alpha software: it works, parts of it still change, and some of it was never tried by anybody. This page says what helps most, how to report what goes wrong, and how to send a change.

## What helps most now

[`known_gaps.md`](docs/known_gaps.md) lists what is missing and [what was never tried](docs/known_gaps.md#never-tried). You need no code for these:

- **Use it on a real Windows or Linux desktop.** GitHub tests the code on both, and the window's tests ran on one Windows 11 PC and on Linux without a desktop of its own. Nobody works with it there every day yet.
- **Use an agent that nobody tried.** Claude Code, Codex, Antigravity and OpenCode were tried. Copilot, Cursor, Kimi, Qwen, Kiro, Goose and others are connected as their documentation says, and no more is known.
- **Connect a real service**: GitLab, Azure, Linear, Jira, a machine over SSH. The tests only have stand-ins for them.

"It works" is news too. Say it in an issue ("I tried it"), or send a pull request that takes the line out of the list.

Do you want to write code? Issues with [good first issue](https://github.com/cosmoloom-ai/cosmo/labels/good%20first%20issue) are small and say where to begin. Those with [help wanted](https://github.com/cosmoloom-ai/cosmo/labels/help%20wanted) are larger. Write in the issue that you take it, so that no two people do the same.

How we treat each other is in the [code of conduct](CODE_OF_CONDUCT.md).

## Report a bug

Open an [issue](https://github.com/cosmoloom-ai/cosmo/issues/new/choose): what you did, what you expected, what happened. Add what fits:

| What | Where it is |
| --- | --- |
| The version | *Settings › About*, the copy button beside it. Add your system and its version |
| The agent | Its name and version, and whether Cosmo is connected to it or runs it in its terminal |
| The crash report | After a crash Cosmo offers it by itself: *Copy report* |
| The log | *Settings › About › Log* |
| Missing programs and sign-ins | *Settings › General › Check this computer* |

When Cosmo does not start, look for `cosmo.log` and `crash-report.txt` in its settings folder: `~/Library/Application Support/cosmo` on macOS, `~/.config/cosmo` on Linux, `%APPDATA%\cosmo` on Windows.

Cosmo sends none of this by itself. **Read it before you paste it**: the log and the report can name your folders and projects, and quote an agent. Take out keys, tokens and private code.

**Security problems do not belong in a public issue.** [Report them in private](SECURITY.md).

## Before a larger change

Send a fix right away. For anything larger, such as a feature, another look or a different way of doing what is there, open an issue first. Much was [decided for a reason](docs/architecture.md#what-was-decided-and-why), some things were left out on purpose, and parts are still moving. It is better to hear that before the work than after it.

## Run it from source

You need [Node](https://nodejs.org) 26 or newer and git. On Linux also `python3`, `make` and `g++`, because `npm install` compiles the terminal library there. The commands are the same on macOS, Linux and Windows:

```sh
git clone https://github.com/cosmoloom-ai/cosmo.git    # or your fork
cd cosmo
npm install
npm run dev              # the app; the window follows what you save. The first time it fetches Electron
```

Changes outside the window (`src/main`, `src/core`) need a new start, or `npm run dev -- --watch`. `npm run dist` makes the package for your computer, in `dist/`.

**When it ends at once**

- On Ubuntu 24.04 the system does not let Electron use its sandbox until this is done, and again after each new version of Electron:

  ```sh
  sudo chown root node_modules/electron/dist/chrome-sandbox
  sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
  ```

- Another Cosmo is open. Only one runs at a time, and yours has the same settings as an installed one. Give it folders of its own to keep them apart:

  ```sh
  COSMO_CONFIG_DIR=/tmp/cosmo/config COSMO_ELECTRON_DATA_DIR=/tmp/cosmo/data npm run dev
  ```

  In PowerShell set each one first: `$env:COSMO_CONFIG_DIR = 'C:\Temp\cosmo\config'`.

The agents you start in it are your real ones, with your sign-in, and they use your tokens.

## Where things are

| To change | Look in |
| --- | --- |
| What the window shows | `src/renderer/features`, made of the pieces in `src/renderer/kit` |
| What the window may ask for | `src/main/features` |
| What Cosmo knows and does: agents, git, terminals, diagrams | `src/core` |
| The `cosmo` command | `src/cmd` |
| A text | `resources/locales` |

`tests` has the same folders, and `tests/app` for the real window. [`architecture.md`](docs/architecture.md) says how the parts work together, and why.

## Rules a change is held to

[`code.md`](docs/code.md) has them all on one page. Read it before your first change. These are the ones that are easy to miss:

- **Own code only.** Nothing is copied from other projects, and no other product of this kind is named: not in code, texts, comments or tests. The agents Cosmo runs are of course named.
- **Every text in English and Turkish**, in `en.json` and `tr.json`, and never put together from pieces. The tests do not notice a missing Turkish text. If you cannot write one, say so in the pull request.
- **No Node in the window.** Code in `src/renderer` asks the main process, through `src/main/features`.
- **No tokens without a reason.** What Cosmo adds to a message, or to the tools of an agent, is paid for by the user in every turn. [Tests hold the limits](docs/architecture.md#what-it-may-cost).
- **One way to do a thing.** Files are written through `src/core/store.ts`, programs started through `src/core/process.ts`, and only `src/core/home.ts` knows the home folder. Look for a helper before you write one.
- **Small functions, no dead code**, no options that nobody uses.
- **After you add or update a package**, run `node scripts/notices.mjs`. It writes the list of licences anew, and a test compares it.

For the window read [`window.md`](docs/window.md) and [`design.md`](docs/design.md) too. Before you touch files, git, terminals or how agents are driven, read that part of [`lessons.md`](docs/lessons.md): mistakes that were made once and must not come back. The commits it names are from an older repository and not in this one.

## Test it

```sh
npm run typecheck
npm test                                    # the code, without a window: about a minute
npm test -- tests/core/i18n.test.ts         # one file of it
npm run test:system                         # only what can go another way on another system
npm run test:screen -- chat.test.ts         # the window: one file of tests/app
```

`npm run test:screen` builds the app and uses it in real Electron windows. All of it takes several minutes, and GitHub runs it only at night. So run the files that belong to your change, and say in the pull request which ones.

No test starts a real agent or touches your home folder, settings or keychain. Keep it so: `tests/core/util/sandbox.ts` and `tests/app/harness.ts` give a test folders of its own, and `tests/app/agents.ts` has a stand-in for agents. [More about tests](docs/code.md#tests).

On Windows some tests make symbolic links. They fail with `EPERM` unless Developer Mode is switched on in the settings of Windows.

**A bug fix comes with a test that fails without it.** Take the fix out once and see it fail.

## Send it

Push a branch to your fork and open a pull request against `main`.

- One topic for each pull request. Commit messages are in English.
- Say what the user notices, and how you tested it: on which system, with which agent.
- Add pictures of what one can see, dark and light. With `COSMO_SHOTS=<folder>` the window's tests leave some there. What to look at is in [`design.md`](docs/design.md#before-a-view-is-done).

GitHub then checks it, and *CI passed* has to be green. For your first pull request it waits until we allow it.

| | when | what |
|---|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | every pull request and every change of `main` | the type check and `npm test` on Linux, `npm run test:system` on Windows and macOS. Where the change could matter for it, also the package of every system, which is started once |
| [`nightly.yml`](.github/workflows/nightly.yml) | at night, after a day with changes | `npm test` on every system, and the tests in the window on Linux. It holds nothing up |
| [`release.yml`](.github/workflows/release.yml) | by hand | the tests of `ci.yml`, then the signed packages in a draft |

## Licence

Cosmo is under the [Apache License 2.0](LICENSE), and so is what you send: section 5 of the licence says that. There is nothing to sign.
