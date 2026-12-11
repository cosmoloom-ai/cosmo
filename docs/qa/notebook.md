# QA: Notebook

Wave 10c. Code: `ui/surfaces/notebook.js`, `editor/notebook_view.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Toolbar (run all, interrupt, restart, clear outputs, + Code, + Markdown), kernel status, Python picker; banners; cells with tools on hover, outputs (stream, error), long source and long Markdown cells.
- 1000x680 with the sidebar open and 1706x960; light, dark, plum.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- Known open item: when the toolbar wrapped, the vertical separator started the second line. Fix: The buttons wrap as two groups; the separator belongs to the second group and sits in the gap before it, so it falls outside the clipped row when that group starts a line. A group wider than the line wraps inside itself ("Clear outputs" was clipped in a first attempt).

## Tests

- added `notebook_adds_and_deletes_a_cell`.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s15.png first attempt`
- `s29.png after, 1000x680 dark (three lines, no separator at a line start)`
- `s30.png 1706x960 dark (one line, separator between the groups)`
- `s50.png Turkish`
