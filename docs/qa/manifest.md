# QA: Project › Plan › Manifest

No manifest: project type cards; with one: rules, presets, sub-projects. Since the Plan pages it is
the Plan's first page (`ProjectView::Manifest` opens it there); Web, Mobile and Desktop fix the
platform, shown under the cards.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Cards wrap in two columns, hover ring

## Defects found and fixed

- None found.

## Tests

- `e2e_tests.rs` › `manifest_memory_and_skills_pages` (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-manifest-dark-en-1000.png`
- `final/places-manifest-dark-en-large.png`
- `final/places-manifest-light-en-1000.png`
- `final/places-manifest-light-en-large.png`
- `final/places-manifest-named-en-1000.png`
- `shots2/places-manifest-dark-tr-1000.png`
