# QA: Ports panel

Code: `ui/surfaces/ports.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Empty state, Look again, Escape and the close button, the list's scroll.

## Defects found and fixed

- Typing "Ports" in the palette and Enter ran "Jump to worktree or session". Cause: the palette did not rank its matches (see palette).

## Tests

- e2e_tests::shell::the_status_bar_keeps_awake_and_opens_the_ports (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-ports.png`
- `DL-ports.png`
- `NT-ports.png`
- `LL-ports.png`
