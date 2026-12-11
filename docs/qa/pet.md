# QA: Pet

Code: `ui/surfaces/pet.js, pet.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Corner position over the status bar edge, moods, hidden under dialogs.

## Defects found and fixed

- Drawn over the crash report's scrim, the Inbox drawer and other layers. Cause: see app root.

## Tests

- e2e_tests::shell::the_pet_and_the_crash_report (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `D-large-crash.png`
- `DL-main.png`
- `DL-inbox.png`
