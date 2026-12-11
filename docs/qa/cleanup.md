# QA: Workspace cleanup

Code: `ui/surfaces/cleanup.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Rules, steppers, preview, run disabled state, inside the Resource Manager.

## Defects found and fixed

- Ages were English in Turkish. Cause: see sidebar (`ago`).
- Inside Settings the pane repeated its title under the pane's header (wave 11b). Cause: the script always drew its title, which only the Resource Manager's tab needs. Fixed: `titled` in the props (off in Settings).

## Tests

- e2e_tests::pickers::resource_manager_tabs_and_cleanup_rules (existing; the title shows in the manager)
- e2e_tests::pages::settings_panes_open_their_controls_and_close (no second title in Settings)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `27b-res-rules.png`
