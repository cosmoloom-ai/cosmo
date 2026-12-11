# QA: Bell panel (notifications)

Code: `ui/surfaces/bell_panel.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Empty state, read/unread toggle, Mark all read, Clear, Escape, position under the bell.

## Defects found and fixed

- The bell's own label appeared beside the panel after a quick click. Cause: see strip (jsui commit).

## Tests

- e2e_tests::shell::the_strip_opens_the_bell_and_the_inbox (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-bell.png`
- `DL-bell.png`
- `NT-bell.png`
- `24b-bell.png`
