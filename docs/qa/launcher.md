# QA: New task / New session

Code: `ui/surfaces/launcher.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Agent list (scrolls), model and effort menus, access and place segments, branch line, attach, disabled Start, Escape (menu first).

## Defects found and fixed

- Opened under the onboarding with Ctrl+N. Cause: see app root.

## Tests

- e2e_tests::launcher_runs_in_new_worktree_and_on_current_branch and others (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-launcher.png`
- `28-la-model.png`
- `DL-launcher.png`
- `NT-launcher.png`
- `LL-launcher.png`
