# UI scripts

Cosmo's interface is moving from Rust views to JavaScript **surface scripts** run by the
[`gpui-shell`](https://crates.io/crates/gpui-shell) runtime (QuickJS on GPUI, Apache-2.0). This page
describes the architecture; `crates/cosmo-app/src/jsui/` is the code.

- [What runs where](#what-runs-where)
- [A surface](#a-surface)
- [The window](#the-window)
- [The bridge](#the-bridge)
- [Natives](#natives)
- [The kit](#the-kit)
- [Tooltips and text fields](#tooltips-and-text-fields)
- [Theme, text, icons](#theme-text-icons)
- [Tests and selectors](#tests-and-selectors)
- [Scripts ship inside the binary](#scripts-ship-inside-the-binary)
- [Working on scripts](#working-on-scripts)
- [Performance](#performance)
- [Rules](#rules)

## What runs where

| Layer | Owns | Where |
| --- | --- | --- |
| `cosmo-core`, `AppState`, the orchestrator | all logic and state | Rust |
| the bridge (`jsui::bridge`) | snapshots of that state, actions on it, change events | Rust |
| surface scripts (`crates/cosmo-app/ui/`) | how a surface looks and what its controls do | JavaScript |
| the runtime (`gpui-shell`) | turning a script's description into GPUI elements | Rust |
| natives (terminal, editor, diff, canvas, web view, …) | heavy or platform views placed by scripts | Rust |

There is no web view, DOM or CSS. A script's `render` describes elements once; the runtime replays
that description into real GPUI elements every frame, so hover, scrolling and animations never enter
the script. `render` runs again only when something the surface reads changes.

The runtime is built without its web-view feature
(`default-features = false, features = ["gpui-pre", "quickjs", "components"]`).

## A surface

A surface is one script, `ui/surfaces/<name>.js`, that default-exports a subclass of `Surface`
(`ui/lib/surface.js`). Rust places it anywhere in its element tree:

```rust
crate::jsui::surface("confirm", "confirm-surface")
    .props(Props { title, body, action, danger })      // the call site's data (serde)
    .on("ok", move |_payload, window, cx| ok(window, cx)) // the call site's callbacks
```

The element keeps its script view while it is drawn under that id. When it is not drawn any more
the script view waits in a pool (per window and script) and the next surface of the same script
takes it: the script starts afresh, as after a load, but nothing is loaded again (a load is a new
module generation, which the script engine keeps until the app quits). `Surface` does it: the
mounted instance draws through a fresh instance of its class (`renew`; the surface draws nothing
for the one frame until it exists), and the one that drew before runs its optional `dispose()`
when the surface leaves the screen (`park`): a surface that holds timers or retained fields lets
them go there (the Inbox's reply fields, the pet's timer). While pooled a surface reads no topic,
hears no event and keeps no callbacks. Props are compared every frame; a change re-renders the
surface.

```js
import { Surface } from "../lib/surface.js";
import { btn, modal } from "../lib/kit.js";
import { t } from "cosmo";

export default class Confirm extends Surface {
  render(cx) {
    const th = this.theme();               // colours, shadows, fonts
    const { title, action } = this.props();
    return modal(th).child(title).child(btn("confirm-ok", action, "primary", false, th).on_click(() => this.emit("ok")));
  }
}
```

Every view is a script: the window itself is `app` (next section), the rest `toasts`, `confirm`,
`inbox`, `sidebar`, `session`, `changes` and the shell chrome: `strip` (breadcrumb, bell, Inbox
button, window controls; also the welcome screen's strip), `status_bar`, `ports`, `bell_panel`,
`tip`, `pet`, `crash` and `keymap`. The chrome's own pieces (the Cosmo mark, the count badge) are
in `ui/lib/shell.js`; keyboard hints and modal headers come from the kit.

Settings (`settings`) is one surface whose sections are pane modules in `ui/settings/` (General,
Agents with Accounts, Skills and Plugins, MCP servers, Integrations, Machines, Repositories,
Project, Notifications, Appearance, Terminal, Shortcuts); Workspace cleanup is the `cleanup` surface (below) the
pane places. `overlays/settings.rs` is the controller: the section, the search, each pane's Rust
state and work; every pane is a topic (`set.<pane>`) and one action (`set.<pane>` with an `op`).
Text the user types comes to Rust in those actions; Rust sets fields again with a value and a
counter (`rev`). Settings' own pieces (the search that filters rows, the settings row, a pane's
intro and group titles, a stepper, a colour swatch) are in `ui/lib/forms.js`; switches,
segmented choices, selects and their menus are the kit's. The agent sign-in panel (`login`) is a surface around a Rust terminal (the
`login_terminal` native).

The task overlays and pickers are scripts too: `launcher` (New task / New session), `worktree`
(New worktree), `crew` (the crew editor), `board` (Workspace Board), `resources` (Resource
Manager), `cleanup` (Settings › Workspace Cleanup, also inside the Resource Manager), `emulator`,
`onboarding`, `agent_picker`, `palette` (command and jump palette) and `quick_open`. Their Rust
views stay the controllers (state, git, saving): each `render` returns the surface with its props
and one `do` callback whose payload names the operation (`{ op: "start" }`). Their own pieces
(the controller's focus point, a view it registered, the crew editor's badge tile) are in
`ui/lib/tasks.js`. The palette and Quick Open lists are virtual (`v_virtual_list`) and keep the
keyboard's row in view.

The places and Project pages are surfaces too: `agents` (with the tabs `tasks`, `activity`,
`history`, `usage`, `automations`), `plan`, `project` (the Project column), `diagrams`, `screens`,
`manifest`, `memory`, `skills` and `git`. Their own pieces are in `ui/lib/places.js` (page
headers and frames, priority badges, counts, grids, and the menu state a page keeps on its view:
`toggleMenu`, `pick`, `select`, `viewMenu`), their natives in `places/natives.rs`: `place_view` (a
Rust view inside a page: Project's open view, the Plan's Manifest page, Git's Changes, a tab of the Agents page),
`place_text` (selectable text), `place_image`, `place_person`, `place_focus` (where the keyboard
goes back to when a dialog closes) and `place_tabs` (a page's tabs, `tabStrip` in `places.js`: the
kit's segmented box scrolling sideways in a narrow page, the chosen tab always in sight). Heavy views stay native: `diagram_canvas` (paints and
edits a diagram; the script lays its tool strip, zoom pill and ask bar over it), `screens_canvas` (the
web view's area; Screens has the same ask bar under it) and `git_diff`. The ask bar and the
progress list of a "Generate" that makes several things are shared: `ui/lib/ask.js`, with
`pages/ask.rs` on the Rust side. Long lists are virtual (`uniform_list`: Activity, Git history) and
come from topics (`activity`, `history`, `git`) so they are built once per change, not per frame.

The work places are surfaces as well: `terminal_place` (the Terminal place: header, split panes,
pane menus, rename in place), `tabs` (the Tabs place: groups, tab strips, the empty group's landing,
the Ctrl+Tab switcher), `floating_terminal`, `code` (the code viewer: file tree, bar, banner, status
line, Markdown contents, the table's toolbar, the send box, the formatter dialog), `file_search`
(Search in files) and `notebook`. Their Rust views stay the controllers (files, saving, shells,
layouts, keys) with one `do` callback; their own pieces (the place header, the `terminal` native)
are in `ui/lib/work.js`. Long lists do
not travel in props every frame: the file tree's rows come from the `code.tree` query and Search's
results from `search.rows`, asked again only when the props' fingerprint (`tree_sig`, `rows_rev`)
moves on, and both lists are virtual.

The session view (`session`) and the Changes panel (`changes`) are surfaces whose controllers
are `agents::AgentsView` and `agents::changes::ChangesPanel`; there can be several of each (a
pinned session per tab, the panel beside every session and in Git › Changes), so they use props
and one `op` callback rather than global topics. Each draw the controller builds the model its
script draws (`agents/model.rs`, `agents/changes/model.rs`); every click is an `op` the
controller runs with the same methods its Rust view called. The conversation is a virtualized,
tail-following list (gpui-component's `MessageScroller`): only the rows on screen are drawn,
each by the script; Rust says when to go to the end or to a row (find, the reply strip) with
counters in the model, and the script splices the list by row keys so the reader keeps their
place. Reasoning is not shown. Pieces only the two use (selectable text, +/− counts, the "needs
you" card, a scrolling box the app moves, path labels) are in `ui/lib/session.js`; the rows in `ui/session/chat.js`, the
composer in `ui/session/composer.js`, the panel's parts in `ui/changes/*`.

A surface that takes the keyboard when it opens (`keymap`, `ports`, `bell_panel`, `crash`)
makes its focus handle in `setup` and focuses it there; its Rust call site gives the app its focus
back when it closes. The confirmation dialog (`ui/confirm.rs`) takes the keyboard when it comes
(Escape cancels) and gives it back to where it was when answered. When the element with the
keyboard leaves the tree without handing it back, `CosmoApp::focus_lost` gives it to the closest
focusable element around it, else onboarding, else the open dialog, else the app.

**What a render keeps.** `Surface` wraps every `render`: first the bridge's
`cosmo.begin_render(sid)`, then `beginRender` (`ui/lib/surface.js`). A script never calls them,
but they forget what the last renders did not use, and a script has to work with that:

- **Topics.** `cosmo.begin_render(sid)` clears the surface's topic dependencies: from then on
  it depends only on the topics this render reads (`this.state(topic)`, `this.theme()`), and only
  a change to one of those renders it again. Read every topic the surface draws from inside
  `render`, on every render that draws from it. A read in a click handler, a timer or `setup`
  counts only until the next render starts. To hear about a topic the render does not draw from,
  `watch` it in `setup` (watches are not cleared). Parts (see [The window](#the-window)) read
  under the window's surface: their topics are the window's, begun by the window's render.
- **Enter keys.** `this.entered` (`EnterKeys`, the keys whose `enter` or `fade` animation has
  started) remembers the render that last used each key: `has` and `add` mark it used. A key no
  render used for two renders is dropped when the third starts, so the set does not grow by one
  for every menu, toast or row ever shown. Kit `enter` and `fade` call `has` on every render that
  draws them: an element drawn on every render keeps its key, and one away for longer animates
  in again when it comes back. A script that reads `this.entered.has(key)` itself (the sidebar's
  folds, the strip's slide) must call it on every render for as long as it keeps the key; a key it
  checks only now and then is dropped and its animation plays again. A slot whose key is
  replaced for good may `delete` the old one at once (`slotKey` in `ui/surfaces/app.js`).
- **Text fields.** A field's record in `this.fields` (its text so far, a pending `setField` or
  `focusField`, its handlers) lives while the field is drawn: one that a render did not draw is
  pruned when the next render starts, as its Rust input is gone too. Draw a field on every render
  for as long as it should keep its text, not only on some. A field drawn again after a gap
  starts afresh from its `value`; `fieldText` of a pruned key is `""`, `setField` and
  `focusField` on it do nothing, and its events are dropped.
- **Escape menus.** `this.escMenus` (the menus kit `escapes` noted, by their place in this
  render) starts empty. A part's `render` is called by the window, not through `beginRender`,
  so the toasts, the status bar and the tip empty their own at the top of `render`. No part
  draws a menu: Escape on a menu goes to the window's surface, which runs the window's own
  `escMenus`, so a part's menu would need the window's list.

## The window

The whole window is one surface, `ui/surfaces/app.js`. `CosmoApp` (`app.rs`) is its controller:
the state, the actions and key bindings, the timers, the needs and notices logic stay Rust, and
its `render` is the window's frame (focus, the `Cosmo` key context, every app action, Escape for
Settings and What's new, the web views' end-of-frame marker) around the surface with this frame's
props and one `do` callback (`app/root.rs`). The script lays the window out: the sidebar's column
(it slides when the sidebar hides or shows: its width runs between the page's 8 px gap and the
sidebar's width, then the sidebar sizes it again so its edge drag works without the script), the
strip, the sheet with the page (a new kind of place fades in, rising 6 px), the toasts, the status
bar, the Inbox drawer and the bell panel, a feature tip centred over the page (it waits while
a dialog, the drawer, the bell panel or a toast is in the way); over them the floating
terminal, the overlay layer, the confirm dialogs, an agent's sign-in, What's new, onboarding
and the pet. With
no workspace open it draws the welcome screen (Open folder with its shortcut, recent folders).
While onboarding shows, the shortcuts that open a dialog, panel or picker wait (they would open
under it); the feature tip and the pet wait while anything is drawn over the window, and the tip
also on the pages whose bottom is where one types (a session, Terminal, Tabs).

- **The open overlay is a topic**, `app.overlay` (`{ kind, top, closable, n }`, watched on
  `CosmoApp`). The script draws its layer: the scrim fades in, the dialog fades in settling 8 px
  down (once per opening, `n`), a click on the scrim closes it (not Settings), a short window
  lifts the dialog and caps its height. The overlay's controller (palette, New task, Settings, …)
  is the Rust view in the layer; closing gives the app its focus back as before.
- **Parts.** The strip, the toasts, the status bar and the feature tip keep their files in
  `ui/surfaces/` but are drawn inside the window's script (`part(Class, host, key)` in
  `ui/lib/app.js`): each reads its props under its key of the window's props and its callbacks
  arrive as `do({ op: "<key>.<event>" })`. A part costs no script load and no view of its own.
- **Rust views in the window** are the `app_view` native (`view(part)` in `ui/lib/app.js`):
  `sidebar`, `place` (the page's controller), `overlay`, `bell`, `inbox`, `floating`,
  `dialogs` (the app's confirmations), `login`, `whats_new` (the notes; the dialog around them
  is the script's), `onboarding`, `pet`.
- **Nesting.** Script views drawn inside one another share gpui-shell's depth budget (65
  levels: each view counts its whole description's height plus one). The window's description
  stays shallow (9 levels, toasts included); a surface placed inside it starts below that. The
  deepest chain measured, window › Tabs › session with a card › Changes, takes 10 + 12 + 14 +
  10 = 46. `perf_root` prints every surface's height.

Script loads (debug build, `perf_root`): 5 at start before the window was a script (sidebar,
strip, toasts, status bar, page; a feature tip made 6), 3 now (window, sidebar, page). A page
of another kind, an overlay or the Inbox drawer loads its script the first time it shows; after
that its script view comes from the pool (see [A surface](#a-surface)): a place switched back
to, a dialog opened again load nothing (`perf_root`: 0 loads per place switch and per reopen).

## The bridge

`jsui::bridge` is the whole Rust ↔ script contract, through the `cosmo` module scripts import
(wrapped by `Surface`):

| Script (`Surface`) | Rust | What |
| --- | --- | --- |
| `this.state(topic)` | `bridge::topic(cx, name, \|cx\| T)` + `bridge::watch(cx, name, &entity)` / `bridge::changed(cx, name)` | A read-only snapshot (any `Serialize` type). Built once per change and shared by every surface; a surface that read it re-renders only when the new snapshot differs. |
| `this.act(name, payload)` | `bridge::action(cx, name, \|P, window, cx\| …)` | A named command; the payload deserializes into `P`. Runs after the script's handler returns, with the surface's window. |
| `this.query(name, payload)` | `bridge::query(cx, name, \|P, cx\| R)` | Answers at once (no window). |
| `this.emit(event, payload)` | `.on(event, \|payload, window, cx\| …)` on the surface | The call site's own callbacks. |
| `this.props()` | `.props(T)` on the surface | The call site's data. |
| `this.watch(topic, handler, cx)` | (topics) | `handler(cx)` runs as a task on every change: the place to create retained state per item, which `render` may not. |
| (every render, `Surface`) | `cosmo.begin_render(sid)` | A render starts: the surface's topic dependencies are cleared, so it depends on the topics this render reads and no others (see [What a render keeps](#a-surface)). |
| (kit `field` handlers) | `bridge::post(cx, sid, event)` from a native | A native tells the script something (a text field's `change`, `enter`, …); every surface listens from `init`. |
| `Native.new(id, { kind, … })` | `bridge::native(cx, kind, \|props, children, window, cx\| AnyElement)` | A Rust element placed by the script; it may wrap script children. |

Topics are incremental: nothing is serialized while no surface reads a topic, a notify that changes
nothing re-renders nothing, and a change re-renders only the surfaces that read it.
`bridge::stats` counts snapshots built, unchanged notifies and re-renders.

## Natives

Built in (`jsui/natives.rs`): `agent_glyph`, `crew_glyph`, `clamp` (text cut after N lines with an
ellipsis), `shield` (swallows the mouse over its parent, Rust's `occlude`), `float_marker` and `cover`
(web views make room / hide), `float` (its children in a layer over the window: just under what
precedes it in a column, just over it with `up`, or at `{ x, y }`; a menu with no room below opens
over its trigger, `above` px up, never covering it; `priority` orders layers),
`layer` (its children over the whole window, sized as it: dialogs), `dots` (the working dots, with
a label), `tip` (a tooltip), `field` (a text field, `jsui/field.rs`) and `menu_esc` (an open
menu that Escape closes, see [The kit](#the-kit)). Every surface's menus,
pickers, dialogs and busy markers use these through the kit (`float`, `floatMenu`, `layer`,
`overWindow`, `dialog`, `dots`, `busy`); `tip` and `field` are what the kit's tooltips and `field`
place (below). Heavy views (terminal, code editor, diff, diagram canvas, web view) are registered by
the code that owns them and placed with `Native.new`.

A native may wrap script children. The sidebar's (`shell/sidebar/natives.rs`) show the patterns
gpui-shell has no script API for: `side_frame` (a box whose width follows a drag of its edge
without re-rendering the script) and `side_drag` (drag source and drop target around a row).
Settings' (`overlays/settings/natives.rs`): `set_frame` (the dialog's box: its size, the resize
edges and corner, Escape, and the keyboard when the field that had it goes away), `set_nav` (the
sections' column, scrolled to the chosen section when it or the column's height changes) and
`set_view` (a Rust view inside a pane).

The task overlays (`overlays/task_natives.rs`) add `task_focus` (a dialog's focus handle: what the
app focuses when it opens, before its text field is drawn, and where the keyboard goes when a field
goes), `task_view` (a Rust view inside a script: the Workspace Cleanup pane inside the Resource
Manager, the agent picker inside onboarding). The board registers `board_card`, `board_lane`, `board_lanes` and
`board_resize` (drag a card to a lane, resize the lanes without re-rendering the script); the
emulator pane `emu_screen` (the device's screen, a press taps there).

The work places register what paints itself or owns keys. `terminal` (`ui/terminal.rs`, shared:
any surface places a terminal view Rust registered with `ui::terminal::put(key, &view)`; drawing,
keys, the find bar, copy mode, menus and inline images are the view's own). The Terminal place
(`places/terminal.rs`): `term_frame` (its key context and actions, the pointer while a divider
drags), `term_split` (a split's children with draggable dividers, sized from the live layout so a
drag does not re-render the script), `term_grip` and `term_drop` (drag a pane by its grip onto
another; the drop zone shows). The Tabs place (`places/tabs.rs`): `tabs_frame`, `tab_split`,
`tab_group` (a press focuses the group), `tab_drag`, `tab_end` and `tab_body` (tab drag and drop
with the same zones); a tab's content is `terminal` or `task_view`. The code viewer
(`agents/code.rs`): `code_frame` (focus, keys, editor actions), `code_editor`, `code_markdown`,
`code_image`, `code_diff`, `code_csv` (the table's grid and its cell editor), `pdf` (a PDF's text,
page by page, selectable), `code_confirm`, `tree_drag` and
`tree_root` (move entries, take files from the system). Notebooks (`editor/notebook_view.rs`):
`nb_frame`, `notebook_cell` (a cell's editor or drawn source) and `nb_outputs`.

The session's (`agents/natives.rs`): `ses_view` (a Rust view the session owns: the agent's
terminal, the code viewer, the Changes panel — painting and keys unchanged), `ses_composer`
(the message box with its keys: Enter sends or picks, Shift+Enter a new line, Ctrl+Enter
steers, Shift+Tab the access mode, Up / Down, Tab, Escape, Ctrl+V of images), `ses_keys` (the
chat's keyboard: Y / N, number keys, Esc, Ctrl+F) and `ses_focus`, `sel_text` (text the mouse
selects, one run of the window's selection, with find and `code` tints), `ses_scroll` (a
scrolling box the app moves to a child), `ses_ring`,
`ses_img`, `ses_diagram`, `ses_diff`, `ses_arrive` and `annotate_canvas`. The Changes
panel's (`agents/changes/natives.rs`): `ch_diff` (the diff with its notes, line clicks and AI
marks, an image comparison, a PR file's diff) and `ch_keys` (F7, Ctrl+Shift+A). The panel's
Rust frame keeps its text selection apart from the chat's.

## The kit

`ui/lib/kit.js` is what surfaces import. It re-exports the kit's modules: `kit/base.js` (motion
durations, the type and spacing scales, `row`/`col`, the selectors `probe`/`hit`, `shield`, icons,
`withTip`, `withAlpha`, `ring`, `clamp`, the `enter`/`fade` animations), `kit/field.js` (text
fields), `kit/controls.js` (buttons, icon buttons, segments and segmented choices, switches, check
boxes, select triggers, chips, tags, keyboard hints), `kit/menus.js` (the menu box, menu rows,
labels and separators, `float`, `layer`, `popMenu`, `floatMenu` and the `Menus` bookkeeping: a
press outside shuts a menu, and the click on its own trigger that follows does not open it again;
Escape shuts the topmost open menu wherever the keyboard is, see below)
and `kit/blocks.js` (text styles, cards, empty states, modal headers and footers, `overWindow` and
`dialog` over the window, status dots, avatars, agent and crew logos, working dots and the busy
marker). A piece only one area draws stays in that area's file (`lib/forms.js`, `lib/tasks.js`,
`lib/places.js`, `lib/session.js`, `lib/sidebar.js`, `lib/work.js`, `lib/shell.js`); a piece a
second area needs moves into the kit.

**Escape on menus.** A page's menus open while the keyboard stays at the app root, so no key
handler of the menu's own would hear Escape. Every menu drawn with `popMenu` / `floatMenu` (or
`menu` with `opts.view`) carries the `menu_esc` native (kit `escapes`): while the menu is drawn
it is noted with its surface and its index in that surface's last render (`view.escMenus`). One
keystroke interceptor (`jsui/natives.rs`) sees Escape before the focused element does: when a menu
is open in that window it posts `menu_escape` to the topmost one's surface, which runs the menu's
`onClose` as a press outside would, and Escape goes no further (a select's menu in Settings closes
before Settings). With no menu open Escape goes on as before (dialogs, the composer, terminals).
Shut by Escape, the next click on the trigger opens the menu again (`shutByPress`).

One scale for every surface (`TEXT`, `LINE`, `SPACE` in `kit/base.js`): text is 10, 11, 12, 13, 14,
15, 16 or 20 px; wrapping text is 16 px apart at 11 px, 18 px at 12, 20 px at 13 (22 px for
reading text); gaps and paddings are 2, 4, 6, 8, 10, 12, 16, 20, 24 or 32 px.

## Tooltips and text fields

**Tooltips.** Write `el.tooltip(text)` (or kit `withTip(el, text)`, which skips an empty text) on a
div. The runtime's own tooltip needs its window root, which Cosmo's window does not have, so
`Surface` (`ui/lib/surface.js`) makes every element's `tooltip(text)` place the `tip` native: a box
over the element carrying the app's tooltip. The element keeps its own `on_hover`, hover style and
clicks (the two hover listeners are on two elements: GPUI takes one per element, and the
runtime's tooltip on an element with `on_hover` stopped the app). Kit `iconButton(id, icon, tip,
…)` shows its `tip`. Containers only: not on an `svg` or a text. While a menu or picker is open
(the `float` native), the hover labels of what lies outside it wait until it closes, judged by
where the element is and where the pointer is: a tab's label never covers the tab's own context
menu, also when the label was already waiting as a right-click opened the menu at the pointer. A
label still waiting to show when its element is pressed, or when something new is drawn over the
window (the dialog the click opened), stays hidden.

**Text fields.** Scripts cannot focus a text input of their own, so a field is a Rust input the
script places with the kit (one line or several):

```js
import { field, setField, focusField, fieldText } from "../lib/kit.js";

field(this, "name", {
  value: s.name, rev: s.name_rev,        // the text; set again whenever `rev` changes
  placeholder: t("x.name"), autofocus: true, select_all: true, h: 28, id: "name-field",
  onChange: (text) => this.act("x.name", { text }),
  onEnter: (text, cx, ev) => this.act("x.save"),   // ev.secondary / ev.shift: the modifiers
  onEscape: () => this.emit("close"),               // Escape then goes no further
  onBlur: (text) => …, onFocus: (text) => …,
});
// multiline: true, rows: 3, max_rows: 8 (grows), submit_on_enter: true; masked: true (secrets)
setField(this, cx, "name", "");   // set the text from the script (a clear after a submit)
focusField(this, cx, "name");     // give it the keyboard (or move the `focus` option)
fieldText(this, "name");          // the text so far
```

The placeholder (and `masked`) follow the script: a field on screen relabels when the language
changes. `key` names the field in its surface: while it is drawn under that key it is the same input; a
field drawn again after a gap (or under a new key, e.g. `rename-${n}`) is a new one and starts
from `value`. Handlers run as tasks (they may `act`, `emit`, `cx.notify()`). The script hears one
`enter` per key press and a `change` only when the text changed. The keyboard goes back to the app
when a field closes: the Rust side of the action that closes it focuses the app again (the
sidebar's `give_back_focus`). Text the app owns (a rename, a filter) comes to Rust in actions;
Rust sets it again through a topic value and a counter (`value`/`rev`, `focus`), as the sidebar's
rename does for a picked `:shortcode:`.

## Theme, text, icons

- **Colours.** The `theme` topic carries Cosmo's whole palette by name (`colors.fg`, `colors.accent`,
  `colors.st_wait`, …, the same names as `theme::Pal`), the shadows (`shadows.pop`, `shadows.modal`,
  …) and the fonts. Named themes, the accent and `[theme.custom]` overrides are already applied; a
  theme change (and every frame of its fade) re-renders the surfaces. The runtime's own semantic
  tokens (`cx.theme().colors`) follow the palette too.
- **Text.** `t(key, vars)` from `cosmo` reads the same locales as Rust (`locales/*.json`, then core).
- **Icons.** `ico("bell", 14, color)` draws the Lucide icon `icons/bell.svg`; Cosmo's own assets
  (`ui/ring-arc.svg`, `agents/*.svg`) load by path the same way.

## Tests and selectors

The headless UI tests find elements by debug selector (`ui.click("confirm-ok")`). Every interactive
piece of the kit (`btn`, `iconButton`, `seg`, `menuRow`, `hit`) carries its id as a selector through
`probe(el, id)`, a zero-size native covering the element (debug builds only), so a migrated surface
keeps the selectors the Rust one had and its tests run unchanged.

`jsui/tests.rs` covers the layer itself (broken scripts, hot reload, incremental topics,
tooltips next to `on_hover` and while a menu is open, the `field` native's keyboard, events and
placeholder, the dark scrim painted); `jsui::bridge::props_of` (tests only) reads the props a
surface was last given (`e2e_tests/chat_keys.rs` reads the session's find bar that way);
`e2e_tests/perf.rs` (`--ignored perf_`) measures it.

## Scripts ship inside the binary

`build.rs` embeds every `ui/**/*.js`. The runtime loads applications from a folder, so the app
keeps this build's scripts in `ui-staging/build-<hash>` under the user's own Cosmo folder
(`bundle::keep`): when the app starts, a thread of its own checks that every file there holds
exactly the embedded text, replaces any that does not (edited, damaged, missing) and, on Windows,
keeps the files open so that no other program can write, replace or remove them while the app runs;
elsewhere each load checks its own files first. Loads read from there. Without that folder (the
tests, or when it cannot be made) a load writes the scripts its entry needs (the surface's script
and everything it imports, directly or not: `bundle::needed`) into a new folder with an
unguessable name (owner-only on Unix, every file created new), loads them and removes the folder.
Either way what runs is always what was built in; scripts never use dynamic `import()`. Every
load is a new module generation that the script engine keeps until the app quits, which is why
surfaces are pooled rather than loaded again (see [A surface](#a-surface)). Users change colours
only (theme and overrides), never layouts or scripts.

## Working on scripts

Debug builds only: `COSMO_UI_DEV=1` loads `crates/cosmo-app/ui/` straight from the source tree
(or `COSMO_UI_DEV=<folder>`) and reloads every surface when a script is saved. A script that fails
to load keeps the view that worked, with the error over it; an error in `render` shows on the
surface; nothing takes the app down. A reload of the window's script gives the surfaces inside it a
new place in the tree, so they take a script view from the pool and load it again: each load hears
its events on a channel of its own (`bridge::fresh_events`), so the view it replaces, still waiting
for its `renew`, cannot take that event and leave the new one blank. In dev mode the runtime writes `ui/gpui-kit.d.ts`
(git-ignored) with every element, style method and the `cosmo` module's types for editors.

## Performance

`e2e_tests/perf.rs` measures the script layer (`cargo test [--release] -p cosmo-app --bin
cosmo-desktop -- --ignored perf_ --nocapture --test-threads 1`): app start, the Inbox drawer, the
window's surfaces and loads (`perf_root`), a sidebar with 50 sessions, a chat of 2 000 items,
Settings, a file tree of 10 000 files, a theme fade and `COSMO_PERF_CYCLES` (1 000) open/close
cycles of 13 overlays (private memory, and the process heap in use every 100 cycles). Each phase reports the draw alone and the whole cycle (the app's own work
included) as average/p95, the script renders and what they were for, named spans (`jsui::prof`)
and blocking work on the drawing thread (`cosmo_core::perf`, every file read included). Release
builds record no selectors, so there the tests check the app's state instead. The test platform
draws headless: a frame here is layout, prepaint and paint without the GPU.

Wave 9 (Windows, release build, the JIT on; "before" is `a477cd3` with the same tests, "after"
the branch's end). Single runs vary by ±15 % (the system scans every file the staging writes).

| Measure | Before | After |
| --- | --- | --- |
| Cold start, process start → first frame (real binary, median of 6; pre-script UI `ebf5ffe`: 348 ms) | 712 ms | 470 ms |
| Script loads at start (staging / evaluation of 3 surfaces) | 164.7 / 38 ms | 14 / 65 ms |
| One surface load (stage + evaluate + mount) | 71–161 ms | 25–55 ms |
| Settings opened again (key → frame) | 85–132 ms | 7–9 ms |
| Inbox drawer, first open | 85 ms | 42 ms |
| Loads per place switch / per overlay reopened (`perf_root`) | 1–2 / 1 | 0 / 0 |
| 1 000 cycles × 13 overlays: loads | 3 903 after 300 cycles | 14 |
| … open, average (p95) per overlay | 180–260 ms (535–711), growing | 14–37 ms (20–54) |
| … private memory after 10 cycles → at the end | 54 → 858 MB after 300 cycles (+2.7 GB at 1 000 by its slope) | 37 → 55.5 MB |
| Idle frame, no session on screen | 0.45–0.52 ms | 0.48–0.53 ms |
| Idle frame, session + Changes + 50-session sidebar (p95) | 4.94 ms (6.51) | 5.39 ms (7.29) |
| Chat of 2 000 items: still / scroll frame (p95) | 3.02 (3.78) / 2.89 (3.56) ms | 2.80 (3.54) / 2.33 (2.57) ms |
| Chat: state notify, whole cycle (p95) | 6.59 (7.85) ms | 5.00 (6.25) ms |
| Settings still / notify frame | 2.35 / 1.55 ms | 1.28 / 1.24 ms |
| File tree of 10 000: place open / listed / still frame | 143 / 887 / 0.69 ms | 61 / 665 / 0.92 ms |
| Theme fade, ms per frame (worst) | 8.29 (10.93) | 9.17 (12.98) |
| Script renders with nothing changed (still, notify, scroll phases) | 0 | 0 |
| File reads on the drawing thread per frame with a session on screen | 1 (`computer-use.json`) | 0 |
| Processes started for the setup guide's CLI check | PowerShell every 30 s | none (registry read) |

What changed and why:

- **Staging writes only what the entry imports** (`bundle::needed`). Every load wrote all 82
  scripts and removed them again; file creation, the system's scan and removal were most of a
  load. Sharing one staged folder between the loads of one frame was measured too (start: 12.9
  against 15.9 ms median) and left out: within the noise.
- **Surfaces are pooled** (see [A surface](#a-surface)). Every load is a module generation the
  engine keeps until the app quits (~206 KB each): reopening dialogs and switching places grew the
  app by ~0.8 GB per 300 cycles and slowed every open. A pooled script view reads no topic, hears
  no event and keeps no callbacks; its retained handles are released when it leaves the screen
  (the runtime holds at most 10 000).
- **The session header** read `computer-use.json` on every draw; it reads it again only when the
  file changed (`computer::session_allowed_cached`). The gate that answers an agent still reads
  the file each time.
- **The CLI-on-PATH check** started PowerShell every half minute; it reads `HKCU\Environment`.
- **An overlay's subscription** is held in one slot (`overlay_sub`, `bell_sub`) instead of a list
  that grew by one per opening.

Measured and left as it is (the gain is small or the cost is elsewhere):

- Topic snapshots: a sidebar snapshot of 50 sessions costs 0.3 ms to build and compare;
  `serde_json::Value` equality and the per-frame props compare (≤ 0.1 ms) do not justify hashing
  or per-field versions. A state notify that changes nothing renders no script; the one render in
  the first notifies after start is the sidebar's worktree list arriving from the background.
- Per-frame Rust work around the scripts is ≤ 0.35 ms (the session's model 0.2 ms, the window's
  props 0.02 ms); the rest of a frame is materializing descriptions (1–2 ms with a session) and
  GPUI's layout and paint.
- HostValue copies per `state()` read: only during script renders, which cost milliseconds.
- Theme fade: every frame re-renders the surfaces on screen (9 ms per frame with four); resolving
  colours natively would need the scripts to use token names.
- The `activity`/`git`/`ports` producers and the 400 ms tick: no blocking work on the drawing
  thread was recorded with an agent running (`gh pr list`, every two minutes, runs off it).

Build times seen on the way (16 cores, not on an idle machine; a clean and an incremental dev
build on an idle machine were not measured): a release build of the app and the CLI with every
dependency built 7 min 18 s (12 jobs); a release rebuild after a change in `cosmo-app` 2 min 7 s;
a debug test build after a change in `cosmo-app` 32–42 s.

Wave 11a (Windows, release build, the JIT on): the two targets wave 9 left open. "Before" is
`c8ef32e`, the pre-script UI `ebf5ffe`; every binary measured the same way, interleaved, on the
same day (wave 9's `coldstart.ps1`: `COSMO_PERF_TRACE` phases, a workspace with saved sessions in
worktrees, a session and its Changes panel on screen).

| Measure | Before | After |
| --- | --- | --- |
| Cold start, process start → first frame (median of 8; pre-script UI the same day: 338.8 ms) | 460.9 ms | 345.9 ms |
| … app view built → first frame (pre-script UI: 17.4 ms) | 133.1 ms | 58.6 ms |
| … runtime made → the window's four script loads done (app, sidebar, session, changes; before: the same build with the phases added) | 112–142 ms | 34.5 ms |
| … `git worktree list` waited for while the workspace opens | 39–50 ms | 1.2 ms |
| Overlay cycles (1 000 × 13), private memory after 10 cycles → end, three runs | +3.3 / +7.6 / +7.7 MB | +1.0 / −1.7 / +8.1 MB |
| … heap in use, cycle 110 → end, three runs | +3.6 / +3.6 / +3.6 MB | −0.8 / −0.7 / −0.8 MB |

(Wave 9's cycle numbers predate the next-frame fix to the test below: with the old test the
same build grew by +6.1 and +9.2 MB of private memory, the heap by ~0.5 KB per opening.)

What changed and why:

- **The scripts are kept on disk, checked and locked** (`bundle::keep`, see
  [Scripts ship inside the binary](#scripts-ship-inside-the-binary)). A load wrote its scripts
  into a new folder, and the system scanned each new file when the engine first opened it: about
  20 ms of every load on the drawing thread (reading the staged files once, before the engine,
  took 10–13 ms; the evaluation after it 6–8 ms). Checking the kept folder takes ~8 ms on a thread
  of its own, done long before the window's first load.
- **The worktree list is asked for ahead** (`worktrees::prefetch`). Opening a workspace checks
  its saved sessions' folders against its worktrees, which waited for `git worktree list` on the
  drawing thread (as the pre-script UI did); the workspaces to open start it when the process
  starts, and the list waits for that `git` instead of starting its own. This is not script
  work: it pays for what the script layer still costs at start.
- **The window's script forgets finished one-shot animations** (`slotKey` in
  `ui/surfaces/app.js`). The window's surface lives as long as the window; every dialog opened
  added two keys (`overlay-in-<kind>-<n>`, `scrim-in-…`) to its `entered` set for good, and every
  page switch and sidebar slide one. Each slot now keeps only its current key: the counter in a
  key only moves on, so a replaced key never comes back.
- **The cycles test delivers the next frame** as the platform does. The test platform has no frame
  loop: every `request_animation_frame` (a running transition asks for one per frame) stayed in
  the window's next-frame list, 2–4 small boxes per opening that only the test kept.

Measured and left as it is:

- What a load still costs at start: the runtime (6–8 ms) and, per surface, the engine's own work
  (resolving, reading and compiling the modules, 5–8 ms; best of eight in a loop: app 4.3, sidebar
  4.0, session 5.0, changes 5.8, confirm 2.4 ms). About half of it is per module file, not per
  byte: stripping comments and indentation (a quarter of the bytes) changed nothing measurable.
  The engine takes modules from files only (no bytecode, no shared modules between loads), so
  sharing the library between the four loads or loading compiled bytecode needs the runtime's
  support.
- Private memory moves by ±4 MB between samples (the script engine's collections, its compiled
  code): the cycles' private numbers above are noisy; the heap in use is flat after warm-up.

Open: the script layer itself still costs ~41 ms at start over the pre-script UI (the runtime,
6–8 ms, and the four loads with the first script renders, 34.5 ms); the worktree list moved off
the drawing thread covers most of it, so the first frame comes ~7 ms after the pre-script UI's.

## Rules

- A page fits its width; it never scrolls sideways as a whole (a sideways-scrolling box lays its
  row out at its widest content, pushing what follows past the edge). Columns shrink to a
  minimum and the less important ones give way; a strip of tabs or steps may scroll inside itself.
- A scrolling list in a column that shrinks fills a box that has the width
  (`div().w(200).flex_shrink(1).child(list.size_full().overflow_y_scrollbar())`): a scrolling box
  with its own width keeps its rows at that width.
- Logic stays in Rust. A script formats and lays out; anything that decides, persists or talks to
  the system is an action or a topic.
- Every colour from the `theme` topic, every string through `t`.
- Use the kit (`ui/lib/kit.js`) and keep the Rust UI's element ids: they are the tests' selectors.
  Sizes come from the kit's scale (above); no half pixel text sizes.
- Buttons are clickable divs: a click must not move the keyboard focus.
- A number passed to `line_height` is a multiple of the font size; write pixels as `"20px"`.
- `tooltip(text)` works on any div, also next to its `on_hover` (see above).
- An icon's colour is its own (`svg` does not inherit the text colour): an icon that changes
  colour under the pointer is two icons, one shown at a time (kit `hoverIco`; `iconButton` and a
  ghost `btnIcon` use it).
- Text fields are the kit's `field`, never a script-made `InputState` that has to take focus.
- An element that must not let clicks through gets a `shield()` (first child of a container; never
  inside the clickable element itself, wrap it instead).
- No dynamic `import()`, no storage, network, file or process access: scripts get no capabilities.
