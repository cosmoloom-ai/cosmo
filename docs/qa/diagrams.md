# QA: Project › Diagrams

The diagram page's chrome over the `diagram_canvas` native: tool strip, zoom pill, ask bar with its target menu, inspector, New diagram, Export.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Tool strip tooltips, zoom, the ask target menu opens over its trigger (shared `float` fix)

## Defects found and fixed

- The zoom pill and the "Ask an agent" bar overlapped in a narrow canvas. Fixed: they share the bottom edge in one wrapping row; with no room the bar goes under the pill.

## Tests

- `e2e_tests.rs` › `diagrams_import_arrange_undo_export`; `e2e_tests/design.rs` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-diagrams-dark-en-1000.png`
- `final/places-diagrams-dark-en-large.png`
- `final/places-diagrams-light-en-1000.png`
- `final/places-diagrams-light-en-large.png`
- `final/places-diagrams-named-en-1000.png`
- `sheets/c7.png (pill and bar at 1000x680 and 2560x1440)`
- `shots2/places-diagrams-dark-tr-1000.png`
