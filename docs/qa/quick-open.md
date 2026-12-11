# QA: Quick Open

Code: `ui/surfaces/quick_open.js, editor/quick_open.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Ctrl+P from another place, the list, ignored files, Escape, the scrim over the whole window.

## Defects found and fixed

- Opened from another place (Ctrl+P before the Code place listed its files) it said "No matching files" and found nothing whatever was typed. Cause: it kept the empty file list it was given; the Code place hands it the files when they arrive.
- Its dialog dropped in from above while every other dialog rises. Cause: enter offset −6 → 8 px, as the palette.

## Tests

- e2e_tests::pickers::quick_open_finds_and_opens_a_file (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-quickopen.png`
- `16-qo.png`
- `DL-quickopen.png`
- `LL-quickopen.png`
- `NT-quickopen.png`
