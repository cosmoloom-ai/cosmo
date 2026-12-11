# QA: Terminals (Terminal place and the agent's terminal)

Wave 10c. Code: `ui/surfaces/terminal_place.js`, `places/terminal.rs`, `terminal` native (`ui/terminal.rs`).

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Header with the long folder path cut and its hover label, new terminal / quick commands menu, split, zoom, open in tabs, close; pane menu (right-click) fits the window; key handling unchanged (the native owns keys).
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- The agent line in the header was cut without a hover label. Fix: Added.

## Tests

- existing: `plain_terminal_opens_closes_and_kills_its_shell`, `terminals_split_focus_resize_zoom_and_close`, `terminal_panes_swap_cycle_rename_find_and_float`.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s44.png Terminal place (dark)`
- `s45.png pane menu`
