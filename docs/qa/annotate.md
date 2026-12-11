# QA: Image annotation

Wave 10c. Code: `ui/surfaces/session.js` (`annotate`), `agents/annotate.rs` (`annotate_canvas`).

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Opens from an image waiting above the message (pasted or named in the draft).
- Pin and Box tools, numbered marks with a note field each, remove a mark, Cancel, Add to message (the marked copy replaces the original in the draft).
- Fits the window at 1000x680 and at the large size; dark and light.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- The dialog was drawn inside the chat column with a fixed 808 px width and 760 px height: beside Changes at 1000x680 it overflowed and was cut. Fix: It is a layer over the whole window now (`overWindow`), as wide as fits; the picture scales down to the dialog and the marks scale with the width it was drawn at.
- Esc while annotating interrupted the agent (the chat's Esc) instead of closing the dialog. Fix: Esc closes the annotation first, from the composer, the note fields and the chat.
- The hint was cut without a hover label. Fix: Added.

## Tests

- added `annotate_an_image_from_the_draft` (open, fits the window, Esc closes without touching the session, a pin, Add to message).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s24.png dialog at 1000x680 (light) after the fix`
- `s25.png after Esc`
