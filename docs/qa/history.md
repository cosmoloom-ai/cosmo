# QA: Agents › History

Conversations agents keep on disk: filter, Search inside sessions, scope, agent filter, a row's details (prompts, Resume, Copy command / ID / prompt, Show log). Seeded with fake transcripts (one with a 130-character title without spaces).

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Long titles cut with a tooltip; long branch names in the second line
- [x] Details open and close under the row

## Defects found and fixed

- Relative times in English in Turkish (see Agents).

## Tests

- `e2e_tests/pages.rs` › `history_usage_and_screens_pages_open_and_close` (new): a seeded conversation is listed, its details open and close

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-session-history-dark-en-1000.png`
- `final/places-session-history-dark-en-large.png`
- `final/places-session-history-light-en-1000.png`
- `final/places-session-history-light-en-large.png`
- `final/places-session-history-named-en-1000.png`
- `shots2/places-session-history-dark-tr-1000.png`
