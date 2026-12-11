# QA: Toasts

Code: `ui/surfaces/toasts.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- The plain notice (Settings reloaded), long notices (five lines, the whole on hover), "finished"/"needs you" cards.

## Defects found and fixed

- A click on the plain notice went through to the page under it. Cause: the card had no shield; it has one now.
- A needs-you card's title cut at one line had no tooltip unless title and reason together passed 90 characters. Cause: the tooltip now shows for a title past one line or a reason past two.

## Tests

- e2e_tests::look::long_toast_text_stays_inside_the_toast, e2e_tests::finished_out_of_sight_is_unseen_until_opened (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `23-toast.png`
