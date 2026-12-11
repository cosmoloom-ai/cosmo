# QA: Code viewer (bar, Markdown, image, diff)

Wave 10c. Code: `ui/surfaces/code.js`, `agents/code.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Bar: breadcrumb, Preview / Source, Table / Source, zoom, +/- with File / Diff, open outside, More menu; status line (blame, position, EOL, Wrap).
- Markdown preview with its contents list, front matter toggle; image zoom; diff view; changed-on-disk banner; send box and its menu; formatter dialog.
- Light, dark, plum; 1000x680 and large.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- At 1000x680 the breadcrumb was squeezed to a chevron and one letter by the controls. Fix: The controls move to a second line (right-aligned) when the path would have less than 200 px; the folders give way first and the file name is cut with an ellipsis.
- The Markdown contents list took a fixed 220 px, leaving a narrow reading column in a small window. Fix: It takes at most a third of the viewer.
- The diff view tinted added / removed lines only under their text. Fix: Full-width rows (`diff_row`).
- Banner text, CSV labels, the send box label and the send menu rows had no hover label when cut. Fix: Added.

## Tests

- existing: `terminal_typing_and_code_lines_to_session_and_crew` (send box); added `code_viewer_markdown_table_and_pdf`.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s18.png before (breadcrumb squeezed, contents wide)`
- `s27.png after (light)`
- `s28.png dark`
- `s14.png diff tint before`
