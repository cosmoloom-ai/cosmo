# QA: Status bar

Code: `ui/surfaces/status_bar.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Resources, ports and keep-awake segments; the update pill; in a narrow window with the session segments.

## Defects found and fixed

- In a narrow window the bar clipped its right end: keep-awake and ports could disappear. Cause: every segment was `flex_none` in an `overflow_hidden` row; the session's context and limit segments now shrink with an ellipsis and a tooltip.

## Tests

- e2e_tests::shell::the_status_bar_keeps_awake_and_opens_the_ports (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-main.png`
- `NT-main.png`
- `DL-main.png`
