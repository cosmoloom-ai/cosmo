# QA: Code editor

Wave 10c. Code: `code_editor` native (`agents/code.rs`), gpui-component editor.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Opens source files with highlighting and line numbers; word wrap (Alt+Z, status line Wrap) wraps 300-column lines; light, dark, plum.
- Status line position, EOL, autosave paused; More menu options (final newline, EOL, format on save, formatter dialog).
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- None found.

## Tests

- covered by `code_viewer_markdown_table_and_pdf` (Source view) and `terminal_typing_and_code_lines_to_session_and_crew` (line selection).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s36.png / s37.png dark, long lines wrapped`
