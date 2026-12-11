# QA: File tree

Wave 10c. Code: `ui/surfaces/code.js` (`side`, `treeRow`, `treeMenu`), `editor/tree.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Virtual list with a scrollbar, folders open / fold, git status letters and colours, picked row, new file / folder in place, rename, delete (system trash, confirm without one), Copy Path, Reveal, drag and drop.
- Long names (a 90-character module name, a 26-level path) cut with an ellipsis and the path as hover label.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- Folder rows had no hover label when their name was cut. Fix: Added (the folder's path).
- A hover label waiting on a row was shown over the row's own right-click menu, covering its first item (Open). Fix: Shared fix in the `tip` native (jsui): a label shows only when the element itself is not under an open menu, not only the pointer.

## Tests

- added `file_tree_opens_folders_makes_and_renames_one`.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s32.png before (label over the menu)`
- `s53.png after`
- `s37.png long names`
