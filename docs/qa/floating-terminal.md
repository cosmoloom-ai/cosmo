# QA: Floating terminal

Wave 10c. Code: `ui/surfaces/floating_terminal.js`, `ui/floating_terminal.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Ctrl+Alt+A shows and hides it, tabs (titles cut with hover labels), + new shell, hide; terminal keys unchanged.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- None found.

## Tests

- existing: `terminal_panes_swap_cycle_rename_find_and_float` (shown and hidden by the key).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s35.png dark 1000x680`
