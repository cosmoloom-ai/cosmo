# QA: Agents › Usage

Rate-limit windows from the agents' own records and tokens per day and model with an estimated cost.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Empty limits, the day chart with tooltips, the models table

## Defects found and fixed

- None found.

## Tests

- `e2e_tests/pages.rs` › `history_usage_and_screens_pages_open_and_close` (new): opens, Reload

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-usage-dark-en-1000.png`
- `final/places-usage-dark-en-large.png`
- `final/places-usage-light-en-1000.png`
- `final/places-usage-light-en-large.png`
- `final/places-usage-named-en-1000.png`
- `shots2/places-usage-dark-tr-1000.png`
