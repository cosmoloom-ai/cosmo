# The window and its features

How the main process and the window are built, for whoever writes a feature. `docs/code.md` says how all code is written, `docs/design.md` how a view should look.

What must not go wrong again is in `docs/lessons.md`; its sections K, L and S are for every view.

## Where things are

| Folder | What |
| --- | --- |
| `src/core/` | The domain, plain Node, never imports `electron`. |
| `src/main/app.ts` | `App`: the services every feature uses, one field each: `prefs` (`app.json`), `settings` (`config.json`), `keys`, `workspaces` (`get(root)` for the open one a call names), `messages.tell(…)` for a toast that nobody asked for. |
| `src/main/features/<name>.ts` (or a folder) | What the window may ask for: `export const gitFeature = (app: App) => ({ call: {…}, live: {…} })`. |
| `src/main/ipc/` | The two ways across: calls and live values. Do not add a third. |
| `src/shared/` | Types and pure functions both sides use: theme, prefs, chords, shortcuts. |
| `src/renderer/kit/` | The pieces every view is made of. Look here first; the gallery shows them all (`npx vite tests/gallery`). |
| `src/renderer/lib/` | `ipc` (`api`, `live`, `useLive`, `follow`), `nav`, `commands`, `prefs`, `i18n`, `theme`, `highlight`. |
| `src/renderer/features/<name>/` | One feature's views, with CSS modules beside them. |
| `src/renderer/app/` | The frame around the page, and the tables of pages and dialogs. |

## Across the processes

* **Call**: `await api.git.commit(root, message)`. Errors arrive as `RemoteError` with the message to show, and `kind` / `data` when the core throws an error that carries them.
  Something the user clicked goes through `attempt(() => api.…)`, which shows a toast when it fails.
* **Live value**: `const status = useLive(live.git.status, root)`; `undefined` until it is there, `null` as the key follows nothing. In main: `snapshot(read, watch)`: `read(key)` works it out, `watch(key, changed)` calls `changed` when it may
  have changed and returns how to stop. Nothing runs while nobody looks. Read from what the core already knows; listen to its events (`ws.events.on('change', …)`); never poll in the window. What only polling can tell (ports, CPU) is polled inside `watch`, slowly.
* **Stream**: `stream((key, send) => stop)` with `{ set }` first and `{ patch }` after, read with `follow`: chats, terminals. Not for anything else.
* Send what the view shows, not whole domain objects with everything in them. Unchanged parts keep their identity in the window (`lib/reuse.ts`), so `memo` on rows works by itself. A component in `memo` that shows a text calls `useLocale()` first, or it keeps the old language when the user changes it.
* The window imports from `src/core` only types, and modules that import nothing from Node (`session/composer_text`, `diagrams/…` where so stated).

## Views

* Function components, hooks, no classes, no context except where the kit has one. State lives as low as it can. Shared window state is a small zustand store in the feature's folder.
* A file holds one idea and stays under about 400 lines. A component that needs a long comment is two components.
* CSS modules with the variables of `base.css`: colours only from the theme, sizes from the scale (`--small`, `--body`, `--base`…), spacing 2 4 6 8 10 12 16 20 24 32, radii 4 6 8 10 12. Layout words `row col grow cut scroll gapN` come from `base.css`. No inline styles but for computed numbers.
* Every text through `t('key')`; they are in `resources/locales/app`, then `core`. A new key goes to `en.json` and `tr.json` both. Texts are never put together from pieces.
* Long lists use `VirtualList`. Typing, scrolling and dragging never wait for the main process; dragging changes styles directly and saves at the end. Nothing over 16 ms of work at once in the window.
* Real elements: `button`, `input`, `nav`, headings. Everything clickable can be reached with Tab and has a name. `data-testid` only where a test finds it no other way.
* Clicks on buttons do not take the keyboard from a field (`window.tsx` sees to that). A dialog gives the keyboard back when it closes.
* A file or a folder is shown with `FileIcon` or `FolderIcon` (`kit/file_icons`), wherever it is: in the tree, a tab, a search, the chat. `names.ts` says what stands for which name; the drawings are Cosmo's own (`glyphs.ts`), the logos are files (`resources/assets/files` and `tech`). `tests/renderer/file_icons.test.ts` finds a name without a picture, one that is there twice, and a colour that cannot be read.
* Hover labels: `data-tip="…"`, or `tip` on the kit's buttons; `Cut` for text that may not fit. Never `title`.
* Everything that opens and closes does it with an animation, and all of them are off when the user turned them off or the system asks for less motion: `var(--quick)`, `var(--normal)`, `var(--slow)` are 0 then, and `isMoving()` (`kit/leave.tsx`) says so to code.
  * Opening is CSS: `animation: global(appear | rise | drop | slide) var(--normal) var(--ease)`.
  * A page's tabs are `Segments` with a `label`, first in its `PageHead`. Each view may draw them itself: the mark slides on from where it was, and the view comes from the side of its tab (`arrive`). The mark is the `::before` of what is chosen (`kit/mark.ts`).
  * What is chosen in a list of pages at the left (the sidebar, the settings) is there at once: neither the list nor the page moves (`useStill`). Instead the button shows where it is pressed.
  * All that can be pressed does that, by itself: a wave goes over it from the pointer or, for a key, from the middle (`kit/ripple.ts`, one listener for the whole window). It finds buttons, tabs and rows by what they are, and cards by the pointer's hand, so nothing has to be added to a new one. Round a switch and a box to tick it goes outside. Fields, links in a text and what is drawn (diagrams, terminals) have none.
  * The wave is painted on the ground of the button, and nothing is put into it. Where a picture or a surface of its own covers that ground, `data-wave` on the button or on the picture brings the wave to the top; such an element must not use its `::after`. `tests/app/pointer.test.ts` finds what was forgotten.
  * A view that is loaded when it is first shown is made with `laterView` (`app/page_head.tsx`), anything else with `later`. Not with React's `lazy`: it keeps a view back for 0.3 s, and nothing moves meanwhile.
  * Closing is `useLeave()` on the element's `ref`, or `<Leaving>` for one that is drawn only sometimes (a hook cannot be called there). The element is gone at once, so no key, click or test waits; what the user still sees is its look, playing the opening backwards. Dialogs, menus, messages and hover labels do it by themselves.
  * What unfolds under a line is a `<Fold open>`, which takes a line of its own (a class goes to what is in it, not to its place); `<details>` does it by itself. A list whose rows change place uses `useGlide` (`kit/glide.ts`), a `VirtualList` with rows that fold has `folds`.
  * A movement says something (this is new, this moved, this waits for you) and comes to an end; only work that goes on may move without end, with `[data-motion='on']` in its rule.
* The head of a page moves the window: the system keeps the clicks there. A button in it is `no-drag`, and dialogs and popovers are as a whole, but never their `::backdrop`: it covers the window, and nothing would move it any more (`base.css`). Styles do not tell what the system makes of them: `tests/app/drag.test.ts` asks Electron for the region it uses.
* Links and files are opened by the main process (`api.app.openLink`), which decides what may be opened. Never `innerHTML`; text from agents, repositories and the web is data.

## Commands and keys

`useCommand('task.new', run)` offers a command while the component is on screen; its key, the palette and the menu all run it by its id (`src/shared/shortcuts.ts`). An element says which keys apply inside it with `data-context="terminal"`.
Keys that belong to one view only (arrows in a list, Enter in a field) are `onKeyDown` there.

## Pages and dialogs

`lib/nav.ts` has the page on screen (`goTo({ place: 'git', view: 'history' })`, `goToPlace('design')` for where it was left) and the dialog (`openOverlay('launcher', { prefill })`). `app/pages.tsx` and `app/overlays.tsx` map them to components, loaded when first needed.

A page gets `PageProps<'git'>`: the workspace on screen and the page with its options. It starts with `<PageHead title controls>`, which is the window's title bar too, and fills the rest of the sheet. A page has views as `Segments` in its head, not as a second sidebar.
What the user did in a page that is not saved anywhere (a filter, a scroll place) may be lost when they leave it; what they wrote may not.

A question before something that cannot be taken back is `Confirm`, drawn by the view that asks; `careful` when it comes without being asked for.

Where everything is:

| Place | What |
| --- | --- |
| Home | who waits, what works, what is to be reviewed, over all projects · Board: the worktrees of all projects by their status, moved by drag or keys, with statuses of the user's own · Activity: what happened · History: old conversations to search and resume; what is typed is looked for in all they say, and one that was found opens at that place · Automations · Usage: the tokens and the cost of each agent in this project · Session DB: the tables in `.cosmo/runs`, to look into and search, not to change |
| Task | one session: its chat, changes, branch, pull request. Work handed to others stands in its talk as cards, each the way to that session; what they ask is over the message box. Beside the talk stands one of three: the changes, the browser, the agents at work with what each used (`docs/orchestration.md`) |
| Diagrams & Screens | diagrams (61 kinds, all about software or hardware, found by name, purpose or group, with or without Turkish letters) · screens · contracts of HTTP APIs, events and messages in bytes, each with a box to ask an agent for one or for a change; a box of a diagram leads to its code; what Cosmo updated by itself says so and can be taken back |
| Code | files, editor, search |
| Git | changes · history · pull requests, with a switch that has an agent repair one (`docs/orchestration.md`) · issues · CI |
| Terminals | terminals and panes, also split |
| Browser | the browser of the project's folder, without a task; what is noted on a page there begins one. Each worktree has its own beside its task |
| Settings | everything that is set once: general, appearance, agents and accounts, teams, MCP servers, machines, integrations, terminal, editor, notifications, usage over all projects, shortcuts, about; and of the open project its variables, secrets, worktrees and what is updated after the code changed |

## Done means

* Every action has a way there, a key where it is used often, and a text in both languages; empty, loading and failed look like something.
* `npm run typecheck` is clean, and there is a test: `tests/main/<name>.test.ts` for the feature in the main process, and `tests/app/<name>.test.ts`, which uses the real app as a person would.
* You looked at pictures of it: `await t.shot('name')` takes one when `COSMO_SHOTS` names a folder, `await t.shotOther('name')` takes the same view light, in Turkish, at 1000 × 680. Held against `docs/design.md`, improved, and looked at again.
