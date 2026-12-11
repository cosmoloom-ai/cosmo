# QA: Project › Plan

Manifest, Intent, Requirements, the optional design steps and Tasks, each a page of its own (listed
under Plan in the Project column and in the stepper), the platform chip, the way on at each page's
foot, Regenerate and the more menu. Until the Plan pages, Intent, Requirements and Tasks were three
columns of one page and the Manifest a Project item of its own.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] The columns fit the page: in a narrow window they shrink to their minimums and the Project column gives way; nothing scrolls sideways (wave 11b)
- [x] Requirement selection marks its tasks; across pages since the Plan pages: an open requirement's
  "n tasks" link opens Tasks with them marked (a banner to clear the marks), a selected task links to
  its requirements

## Defects found and fixed

- The stepper sat above the header's centre (same scroll-area shift as the Agents tabs). Fixed: centred.

- Wave 11b: beside the Project column at 1000x680 (sidebar showing) the three columns needed 800 px of 490 and the page scrolled sideways. Root cause: fixed column widths in a sideways-scrolling box. Fixed: the columns shrink (Intent 260 → 150, Requirements 300 → 190, Tasks the rest, at least 190) and the Project column gives way for Plan (200 → 150); headers cut their title and button labels (whole in tooltips), Refine's label is cut, a ready task's Run button shows over the row's end on hover instead of taking room from the title.

- Plan pages: the "next" button at a page's foot sat at the bottom right, under the app's notices
  ("3 requirements"), and a click went to the notice. Fixed: it is on the left.

## Tests

- `e2e_tests.rs` › `plan_intent_requirements_tasks_and_traceability`; `e2e_tests/design.rs` (existing)
- `e2e_tests/fit.rs` › `git_and_plan_fit_the_smallest_window_beside_the_sidebar` (wave 11b; since the Plan pages): each page ends inside the page beside the Project column, whose rows fit it

## Screenshots

Wave 11b, in `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w11\11b\shots`: `plan-before-1000.png` (before), `plan-after-light-tr-1000.png`, `plan-after-light-tr-large.png`, `plan-after2-1000.png` (Run on hover), `final-plan-dark-en-1000.png`, `final-plan-dark-en-large.png`.

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-plan-dark-en-1000.png`
- `final/places-plan-dark-en-large.png`
- `final/places-plan-light-en-1000.png`
- `final/places-plan-light-en-large.png`
- `final/places-plan-named-en-1000.png`
- `shots2/places-plan-dark-tr-1000.png`
