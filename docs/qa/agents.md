# QA: Agents (Sessions, Crews, All agents)

The Agents place: the tab strip and the header's action, Sessions (running and recent, the broadcast bar with its target menu), Crews and the agent catalogue. The other tabs have their own checklists (tasks, activity, history, usage, automations).

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Every tab opens; the chosen tab fades in
- [x] The broadcast target menu opens over its trigger at the bottom of the page (shared `float` fix)
- [x] Catalogue rows: In menus switch with its tooltip, New session, Install / Check again

## Defects found and fixed

- The tab strip was cut under the header's button in the smallest window ("Automatio…", the chosen tab half hidden) and sat 9 px above the header's centre. Root cause: a scrolling div around the kit's segmented box: the scroll area's bar shifted it up and nothing scrolled the chosen tab into view. Fixed: `place_tabs` native (segmented box that scrolls inside itself, the chosen tab moved into sight when it or the strip's width changes).
- Relative times showed English "47m", "2d" in Turkish. Fixed in `cosmo_core::model::ago` (localized: "47 dk", "2 g").

## Tests

- `e2e_tests.rs` › `sidebar_and_agents_page_open_sessions`, `broadcast_reaches_every_running_session` (existing)
- `e2e_tests/pages.rs` › `history_usage_and_screens_pages_open_and_close` (new): the chosen Automations tab clears the header's button at 1000x680

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/places-agents-dark-en-1000.png`
- `final/places-agents-dark-en-large.png`
- `final/places-agents-light-en-1000.png`
- `final/places-agents-light-en-large.png`
- `final/places-agents-named-en-1000.png`
- `final/places-crews-dark-en-1000.png`
- `final/places-crews-dark-en-large.png`
- `final/places-crews-light-en-1000.png`
- `final/places-crews-light-en-large.png`
- `final/places-crews-named-en-1000.png`
- `final/places-catalog-dark-en-1000.png`
- `final/places-catalog-dark-en-large.png`
- `final/places-catalog-light-en-1000.png`
- `final/places-catalog-light-en-large.png`
- `final/places-catalog-named-en-1000.png`
- `shots2/places-agents-dark-tr-1000.png`
- `sheets/c4.png (Automations tab in sight)`
