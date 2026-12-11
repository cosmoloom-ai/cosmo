# QA: Git place (Changes, History, Pull requests, Issues, CI)

The Git place's toolbar, branches column, history graph with the commit panel, pull requests, issues and CI with their detail panels. The Changes panel inside it is group 10c's.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Every tab; compact tabs with tooltips while a panel is open; the commit panel's actions

## Defects found and fixed

- Tabs cut / shifted (see Agents; same `place_tabs` fix).
- With a commit or PR panel open the page needed 710 px and the panel was cut off at 1000x680. Fixed: the branches column steps aside while a panel is open, the panel's buttons wrap, and a page narrower than list + panel scrolls sideways instead of cutting it.

## Tests

- `e2e_tests/source_control.rs`, `e2e_tests/review.rs` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-history-dark-en-1000.png`
- `final/places-history-dark-en-large.png`
- `final/places-history-light-en-1000.png`
- `final/places-history-light-en-large.png`
- `final/places-history-named-en-1000.png`
- `final/places-git-dark-en-1000.png`
- `final/places-git-dark-en-large.png`
- `final/places-git-light-en-1000.png`
- `final/places-git-light-en-large.png`
- `final/places-git-named-en-1000.png`
- `final/places-pulls-dark-en-1000.png`
- `final/places-pulls-dark-en-large.png`
- `final/places-pulls-light-en-1000.png`
- `final/places-pulls-light-en-large.png`
- `final/places-pulls-named-en-1000.png`
- `final/places-ci-dark-en-1000.png`
- `final/places-ci-dark-en-large.png`
- `final/places-ci-light-en-1000.png`
- `final/places-ci-light-en-large.png`
- `final/places-ci-named-en-1000.png`
