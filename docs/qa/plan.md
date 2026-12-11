# QA: Project › Plan

Intent, Requirements and Tasks as columns (or a step page), the stepper, Regenerate and the more menu.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] The columns keep their minimum widths and the page scrolls sideways in a narrow window (as designed)
- [x] Requirement selection marks its tasks

## Defects found and fixed

- The stepper sat above the header's centre (same scroll-area shift as the Agents tabs). Fixed: centred.

## Tests

- `e2e_tests.rs` › `plan_intent_requirements_tasks_and_traceability`; `e2e_tests/design.rs` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-plan-dark-en-1000.png`
- `final/places-plan-dark-en-large.png`
- `final/places-plan-light-en-1000.png`
- `final/places-plan-light-en-large.png`
- `final/places-plan-named-en-1000.png`
- `shots2/places-plan-dark-tr-1000.png`
