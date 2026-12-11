# QA: Tabs and panes

Wave 10c. Code: `ui/surfaces/tabs.js`, `places/tabs.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Header (worktree menu, new tab menu, split right / down, pop out), groups with tab strips (close, middle click, rename, menu), empty group landing with search, splits with dividers, Ctrl+Tab switcher.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- The Ctrl+Tab switcher's list had no scrollbar and the picked row could leave the view with many tabs. Fix: It scrolls with a scrollbar and keeps the picked row in view.
- The empty group's landing list (search results) could move the keyboard's row out of view. Fix: Same: the row stays in view.
- The landing rows' hints were cut without a hover label. Fix: Added.

## Tests

- existing: `tabs_split_drag_switch_and_restore`, `terminal_panes_drag_to_swap_and_move_out` (`e2e_tests/tabs.rs`).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s33.png landing (dark)`
- `s34.png two groups (dark)`
