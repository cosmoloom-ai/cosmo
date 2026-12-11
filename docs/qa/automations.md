# QA: Agents › Automations

Templates when there are none; the list (search, this workspace / all), an automation's details (enable, Run now, Edit, Delete, runs) and the editor dialog.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Editor from a template at 1000x680: fits, fields and selects, Create
- [x] Details of a new automation

## Defects found and fixed

- A run's row (status, time, trigger, detail, Open session, Rerun) was 360 px of fixed cells and cut in the narrow details column. Fixed: the cells wrap; the list shrinks to 220 px first.

## Tests

- `e2e_tests/automations.rs` › `due_missed_prechecked_unavailable_and_run_now` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-automations-dark-en-1000.png`
- `final/places-automations-dark-en-large.png`
- `final/places-automations-light-en-1000.png`
- `final/places-automations-light-en-large.png`
- `final/places-automations-named-en-1000.png`
- `t-auto-editor.png`
- `t-auto-detail.png`
- `shots2/places-automations-dark-tr-1000.png`
