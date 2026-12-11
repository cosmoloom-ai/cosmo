# QA: Project › Screens

The UI design canvas page: the describe field, device segments, Generate, the board, a screen's side panel.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Board with a seeded screen, zoom pill

## Defects found and fixed

- The describe bar did not fit a narrow page: Generate was cut off. Fixed: the bar wraps (devices and Generate under the field).

## Tests

- `e2e_tests/pages.rs` › `history_usage_and_screens_pages_open_and_close` (new): opens, draws without an error, closes

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-screens-dark-en-1000.png`
- `final/places-screens-dark-en-large.png`
- `final/places-screens-light-en-1000.png`
- `final/places-screens-light-en-large.png`
- `final/places-screens-named-en-1000.png`
- `shots2/places-screens-dark-tr-1000.png`
