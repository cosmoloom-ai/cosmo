# QA: Agents › Tasks

Every task by state (running, open, failed, done), who works on it, its branch; a row opens its session, Start for a task without one.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Rows, Start (does not open the row), branch with its tooltip

## Defects found and fixed

- Turkish: the "Open" group and state read "Aç" (the verb) instead of "Açık". Fixed in `locales/tr.json`.
- Relative times in English in Turkish (see Agents).

## Tests

- `e2e_tests.rs` › `broadcast_reaches_every_running_session` (opens Tasks, finds the rows)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-tasks-dark-en-1000.png`
- `final/places-tasks-dark-en-large.png`
- `final/places-tasks-light-en-1000.png`
- `final/places-tasks-light-en-large.png`
- `final/places-tasks-named-en-1000.png`
- `shots2/places-tasks-dark-tr-1000.png`
- `sheets/c8.png (Turkish times)`
