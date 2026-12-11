# QA: CSV / table view

Wave 10c. Code: `ui/surfaces/code.js` (`csv`), `code_csv` native (`agents/code.rs`), `editor/csv_doc.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Table / Source, toolbar (edit cell, rows, columns, sort menus, delimiter picker), selection label, sorted notice, 200 rows x 5 columns with an 80-character column.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- The grid had no scrollbars (neither down nor sideways). Fix: Vertical and horizontal scrollbars; the vertical one sits at the view's right edge.
- A wheel turn scrolled the table down and sideways at once. Fix: The sideways container takes only horizontal scrolling (`restrict_scroll_to_axis`); Shift+wheel or the scrollbar move it sideways.

## Tests

- added (in `code_viewer_markdown_table_and_pdf`): open, sort from the menu, Source and back.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s19.png before`
- `s39.png wheel scrolling both ways (before)`
- `s42.png after`
