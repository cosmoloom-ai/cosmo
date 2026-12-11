# QA: Task sources (Git › Issues source bar)

The issue sources over Git's Issues (the repository's own, GitHub Projects, Linear, Jira) with list, filters, detail panel; other forges' pull requests and CI.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Source bar, connect hint, list

## Defects found and fixed

- The list (320 px) and the detail panel (260 px) did not fit a narrow page together. Fixed: they shrink to 200 / 220 px.

## Tests

- `e2e_tests/pickers.rs` (existing, sources)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-issues-dark-en-1000.png`
- `final/places-issues-dark-en-large.png`
- `final/places-issues-light-en-1000.png`
- `final/places-issues-light-en-large.png`
- `final/places-issues-named-en-1000.png`
