# QA: Confirmation dialog

Code: `ui/surfaces/confirm.js, ui/confirm.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Skip onboarding?, quit and remove questions; Cancel, the scrim, the action; Escape.

## Defects found and fixed

- Escape did not cancel it and it never had the keyboard. Cause: the dialog took no focus; it takes the keyboard when it comes (`shown`), Escape cancels, and the keyboard goes back to where it was when it is answered.

## Tests

- e2e_tests::layers::onboarding_keeps_the_keyboard_and_its_confirmation_answers_escape (new)
- callers' tests use confirm-ok / confirm-cancel (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `10b-onb-skip.png`
- `10c-onb-skip-esc.png`
- `13-onb-esc.png`
- `13b-onb-esc2.png`
