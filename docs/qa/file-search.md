# QA: Search in files

Wave 10c. Code: `ui/surfaces/file_search.js`, `editor/search.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Query with case / word / regex toggles, include / exclude, folder scope, grouped results (virtual list with a scrollbar), fold a file, open a match, back to files (Esc).
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- A match row cut its text without a hover label. Fix: The whole line is the hover label.

## Tests

- existing: `quick_open_finds_and_opens_a_file` (Quick Open); added `file_search_finds_opens_and_goes_back`.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s31.png dark 1000x680`
