# How the code is written

Read `docs/lessons.md` too: mistakes that were made once and corrected. None of them may come back; `docs/lessons_tests.md` names the test that keeps each away.

## Simple

* Small functions with clear names, one job per file, files of at most about 500 lines. A larger topic is a folder, and the file of the same name beside it exports what others use.
* One way to do a thing: look for a helper in `src/core` before you write one.
* No dead code, no unused options, no layers that only pass calls on, no function that only tests use.
* Everything is written by us: no code from other projects, and no names of other products of this kind, in code, texts, comments or tests.

## Fast

* Nothing blocks the event loop for more than a few milliseconds. What can be large or slow is asynchronous, or done in slices. `store` is synchronous on purpose: its files are small and its locks short.
* Events, not polling. A timer only where nothing can tell us, and then slow, and stopped when nobody needs it.
* Read on from where you were (transcripts only grow), keep what was read by time and size, and never read or parse the same thing twice.
* One process instead of many: ask git for much at once, share an answer between callers that ask at the same moment, and bound how many run at a time.
* `Map` by id, no quadratic loops over sessions, files or lines.
* What is seldom used is loaded when it is needed (`await import`).
* A notice of a change says what changed and which id, so that a view draws only what moved.

## Right

* Every `await` is a place where the world may have changed: check again what you rely on.
* Nothing starts a program in a folder the user does not trust. git goes through `src/core/git/read.ts` and `git_ops`, which see to that.
* Every file goes through `store.ts`: a lock, a new file beside the old one, and a rename. Skip a write when nothing changed. Fields that are not known are kept: a newer Cosmo wrote them.
* An error is never lost: it is handled, logged, or shown where the user did something.

## Names and types

* Files, and fields of data that is saved or sent, are `snake_case`; everything else in TypeScript is `camelCase`. A name TypeScript reserves gets `_` (`import_`, `new_`).
* Data is an `interface` or a union of strings, with a constant of the same name for what belongs to it: `RunState.isLive(s)`, `Seat.default()`, `Seat.from(raw)`. `from` reads anything, and what it does not understand becomes the default.
* Things with a state are classes with `on(event, listener): () => void`.
* Something that may be missing is `null`, not `undefined`. Durations are in milliseconds, moments in Unix seconds.
* An error that callers tell apart is a class of its own, or has a `kind`.

## Style

TypeScript strict, no `any`. No semicolons, single quotes, 2 spaces, lines up to about 140 characters. A comment says what the code cannot: why.

Texts live in `resources/locales`, always in English and Turkish. Texts are never put together from pieces.

## Systems

macOS, Linux and Windows, told apart while the program runs (`process.platform`). The window has no Node: of the core it loads only what works without (`shared`, `providers/catalog.ts`, …), and asks the main process for the rest. Where Windows needs its own functions, a small PowerShell script with a time limit calls them.

## Tests

* A test uses temporary folders, never the user's home, settings, keychain, agents or network. `tests/core/util/sandbox.ts` and `tests/app/harness.ts` see to that.
* Never start a real agent: `tests/app/agents.ts` has a stand-in that does what a small script says.
* Test what a user or another part relies on, not how it is done.
* The app's tests start and end the app only through the harness.
* Wait for what should happen (`vi.waitFor`, `expect.poll`), never for a time, and give no limit of your own: `tests/limits.ts` has one for all. GitHub's computers are now and then ten times slower than yours. What measures how fast something is asks for `within(…)`, and a folder is removed with `clear(…)`.
* In the window, what a drag or a key changed is asked for until it is there. What shows only under the pointer is pressed with `pressOver(…)` (`tests/app/menu_kit.ts`): the row may still be moving.
* A test that asks which system it is on, or starts a terminal, runs on Windows and macOS for every change. The others do so only at night.
