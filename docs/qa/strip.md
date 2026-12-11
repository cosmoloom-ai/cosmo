# QA: Strip (breadcrumb, bell, Inbox, window controls)

Code: `ui/surfaces/strip.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Breadcrumb with a long session title; Show sidebar while the sidebar is hidden; count badges; tooltips with the shortcut.
- Window controls hover (close turns red).

## Defects found and fixed

- Clicking the bell quickly showed its "Notifications" label next to the panel it opened. Cause: GPUI's pending tooltip is not cancelled by a press; the shared `tip` native now drops a label whose element was pressed (jsui commit).

## Tests

- e2e_tests::shell::the_strip_opens_the_bell_and_the_inbox (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-main.png`
- `26-side-hidden.png`
- `24b-bell.png`
