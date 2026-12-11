# QA: PDF viewer

Wave 10c. Code: `ui/surfaces/code.js` (`pdf`), `pdf` native (`agents/code.rs`), `editor/pdf.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Note bar with Open in PDF viewer, pages as selectable text with a scrollbar, unreadable / no-text states.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- None found.

## Tests

- added (in `code_viewer_markdown_table_and_pdf`): a PDF opens with its text and the viewer button.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s20.png light 1000x680`
