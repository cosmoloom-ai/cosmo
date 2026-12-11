# QA: Mobile emulator

Code: `ui/surfaces/emulator.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- No adb (message), Escape, close.

## Defects found and fixed

- Without a device the message sat left-aligned under the centred icon. Cause: the kit's empty state did not centre a wrapping title (kit commit).
- Without a device an empty key bar and "Click the screen to tap there." showed. Cause: they are drawn only with a device (or an error) and a screen.

## Tests

- e2e_tests::pickers::emulator_pane_opens_and_closes (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-emulator.png`
- `DL-emulator.png`
- `LL-emulator.png`
- `NT-emulator.png`
