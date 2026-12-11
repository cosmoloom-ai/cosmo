# QA: Project column

The Project place's column (Plan, Diagrams with its diagrams, Screens, Manifest, Memory, Skills) beside the open page.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Selected and hover rows, counts, a long diagram title cut with its tooltip

## Defects found and fixed

- Wave 11b: Plan beside this column did not fit a 1000x680 window (see plan.md). Fixed: for Plan the column gives way (200 → 150 px). Its list now fills a box that shrinks: a scrolling box with its own width kept its rows at that width, which hid the Diagrams count when it was narrower.

## Tests

- `e2e_tests.rs` › `manifest_memory_and_skills_pages`, `e2e_tests/pages.rs` › Screens (new)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-plan-dark-en-1000.png`
- `final/places-plan-dark-en-large.png`
- `final/places-plan-light-en-1000.png`
- `final/places-plan-light-en-large.png`
- `final/places-plan-named-en-1000.png`
