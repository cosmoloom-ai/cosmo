# QA: Command palette and jump palette

Code: `ui/surfaces/palette.js, palette.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Groups, keyboard row, no results, the jump palette, Escape.

## Defects found and fixed

- Typing a command's name and Enter could run another command ("Ports" ran "Jump to worktree or session"). Cause: matches kept the list's order; they are ranked now (the label itself, its start, a word's start, inside it, its letters, then detail/hint), groups by their best row.
- The Turkish "Go to" group was titled "Git", like the Git place. Cause: translation: "Şuraya git".

## Tests

- e2e_tests::pickers::palette_filters_moves_and_runs (existing)
- palette::tests::the_label_typed_ranks_before_scattered_letters (new unit test)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-palette.png`
- `L1000-palette-none.png`
- `DL-palette.png`
- `NT-palette.png`
- `16d-pal-ports.png`
- `16c-jump.png`
