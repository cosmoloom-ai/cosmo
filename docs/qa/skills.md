# QA: Project › Skills

Plugins and Skills tabs, a skill's view and editor, Sync to project and its review dialog.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Plugin cards, built-in tags, switches

## Defects found and fixed

- The skills list was a fixed 320 px column: the skill's view and editor got 170 px at 1000x680. Fixed: the list shrinks to 180 px, the detail keeps 280 px, the editor's header wraps.

## Tests

- `e2e_tests.rs` › `manifest_memory_and_skills_pages` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-skills-dark-en-1000.png`
- `final/places-skills-dark-en-large.png`
- `final/places-skills-light-en-1000.png`
- `final/places-skills-light-en-large.png`
- `final/places-skills-named-en-1000.png`
- `shots2/places-skills-dark-tr-1000.png`
