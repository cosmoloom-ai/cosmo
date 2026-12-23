---
name: cosmo-computer-use
description: "Operate a local desktop app window through cosmo computer (computer use): list apps and windows, read the accessibility tree and a screenshot, click, set values, type, press keys, scroll, wait. Use only when a GUI must be driven and no CLI, file or API path can do the task, and only in a session the user allowed computer use for."
metadata:
  short-description: use desktop programs with mouse and keyboard
---

# cosmo-computer-use

Drive a local desktop app window through `cosmo computer`: read its accessibility tree (and a
screenshot), act on one element, read again. Prefer a programmatic path (shell, files, git,
HTTP, an app's own CLI) whenever it can finish the task; use this only when an app window
needs GUI control those cannot reach.

## Before anything

- It works only in an agent session the user turned **Allow computer use** on for (the
  monitor button in the session's header). If a command fails with
  `computer_use_not_allowed`, tell the user what you want to do and ask them to turn it on;
  do not retry until they say so.
- The user sees a sign over all windows while you use their computer, and can stop you at any
  moment: `stopped_by_user` means that they took the permission back. Say where you were and
  wait; do not go on another way.
- It works on Windows, macOS and Linux. `cosmo computer permissions --json` says in `missing`
  and `message` what the user still has to allow (macOS: Accessibility, and Screen Recording
  for pictures) or what this desktop does not let anybody do (Wayland: keys, clicks on a point,
  pictures). A command that fails with `permission_denied` says the same: tell the user, wait.

## Snapshot → act → snapshot

```
cosmo computer list-apps --json
cosmo computer get-app-state --app notepad --json
cosmo computer click --app notepad --element-index 12 --json
```

- Read the tree from `result.snapshot.treeText`. Each line is `<index> <role> <name>`, with
  `, Value: …` and `, Secondary Actions: …` when there are some; `(disabled)` marks disabled
  controls. Indexes may be sparse: never invent one from `elementCount`.
- Indexes belong to the latest `get-app-state` of that window. After navigation, focus
  changes, scrolling or anything that re-renders, read the state again. An action on an index
  whose element changed fails with `stale_element`: read again, never guess.
- Action results list only the lines that changed (`~` changed, `+` added, `-` removed);
  pass `--full-tree` for the whole tree.
- Large windows: `--query <text>` keeps matching lines and their ancestors, `--max-elements N`
  caps the output, `--element-index N` reads one element's subtree (use it on the parent
  where `... N more not shown (snapshot limit)` appears).
- `--no-screenshot` skips the picture; otherwise its path is `result.screenshot.path`.

## Selecting apps and windows

- `--app` takes a name from `list-apps` (`notepad`, `Notes`, `gedit`), the full path there, or
  `pid:<number>` when names collide.
- Several windows: `cosmo computer list-windows --app <app> --json`, then `--window-id <id>`
  (or `--window-index <n>`).

## Actions

```
cosmo computer click --app <app> --element-index <i>
cosmo computer set-value --app <app> --element-index <i> --value "text"
cosmo computer type-text --app <app> --element-index <i> --text "text"
cosmo computer scroll --app <app> --element-index <i> --direction down [--pages 2]
cosmo computer perform-secondary-action --app <app> --element-index <i> --action Toggle
cosmo computer press-key --app <app> --key Return
cosmo computer hotkey --app <app> --key Ctrl+S
cosmo computer wait --app <app> --text "Saved" [--timeout 10000]
```

- Prefer semantic actions (`click`, `set-value`, `perform-secondary-action`): they go through
  the accessibility interface without moving the pointer or taking the keyboard, and survive focus changes.
- Popup menus and combo boxes: `set-value` or `perform-secondary-action --action Expand`
  rather than clicking.
- Coordinates are those of the elements and windows, not of the picture: divide a place in the
  picture by `result.screenshot.scale` and add the window's `x` and `y`.
- Coordinate clicks (`--x --y`), clicks on elements without an accessibility action, typing
  without `--element-index`, and keys need the real pointer or keyboard: they are refused
  (`window_not_foreground`) while the window is not in front. Never add `--restore-window`
  on your own: ask the user first, because it brings the window forward over their work.
- `--key CmdOrCtrl+S` is Command on macOS and Ctrl elsewhere.
- `press-key` / `hotkey` refuse shortcuts that close the app or lock / end the session
  (`Alt+F4`, `Win+L`, `Cmd+Q`, `Ctrl+Alt+Delete`: `system_shortcut_blocked`). Do not pass
  `--allow-system-shortcut` unless the user asked for exactly that.
- Instead of sleeping, `wait` for what the app should show next (`--text`, `--enabled`,
  `--window-title`); it fails with `wait_timeout`.
- Each action result says `action.delivery`: `background`, or `foreground` when the window
  ended up in front.

## Sensitive input

Pass secrets on stdin, never on the command line:

```
printf '%s' "$TEXT" | cosmo computer set-value --app <app> --element-index 7 --value-stdin
```

`--text-stdin` works the same for `type-text`. Avoid sending secrets unless the task needs it.
