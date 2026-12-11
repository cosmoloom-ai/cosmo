# QA: Project › Memory

Shared memory notes: the list, the note's name and body, Save, Delete, Link agents.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Selected note, editing, a long note body scrolls

## Defects found and fixed

- The editor was cut on the right at 1000x680 (Save not visible). Root cause: list 300 px (min 200) + editor min 320 px > the page's 489 px. Fixed: the list shrinks to 180 px, the editor keeps 280 px, its buttons wrap under the name.

## Tests

- `e2e_tests.rs` › `manifest_memory_and_skills_pages` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-memory-dark-en-1000.png`
- `final/places-memory-dark-en-large.png`
- `final/places-memory-light-en-1000.png`
- `final/places-memory-light-en-large.png`
- `final/places-memory-named-en-1000.png`
- `shots2/places-memory-dark-tr-1000.png`
