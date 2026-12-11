# QA: Pop-out window

Wave 10c. Code: `places/popout.rs` (the Tabs surface in a second window).

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Tabs > Pop out opens the worktree's tabs in a window of their own with the system title bar; panes and tabs work there; the main window keeps working.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- None found.

## Tests

- existing: `tabs_split_drag_switch_and_restore` (a pop-out window opens).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s51-0.png the pop-out window`
