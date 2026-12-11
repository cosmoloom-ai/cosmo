# QA: Composer

Wave 10c. Code: `ui/session/composer.js`, native `ses_composer` (`agents/natives.rs`), `agents/composer.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Text area keys unchanged: Enter sends (or picks), Shift+Enter new line, Ctrl+Enter steers, Shift+Tab access mode, Up/Down, Tab, Esc.
- Font follows the chat text size (composer included) - `composer_follows_the_chat_text_size`.
- @ / / picker (scrolls, keeps the row in view), reply / edit strip, side-chat pill, images waiting (Annotate, Remove), model and access chips (menus open upwards), context ring, Send.
- Narrow composer: chips give way with an ellipsis and a hover label; Send stays.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- An image named in the draft with a relative path (`@images/shot.png`) showed an empty thumbnail and Annotate failed to read it. Fix: The path was read relative to the app's working folder; it is resolved under the session's folder now (the draft keeps the name as typed).
- The placeholder "Claude ajanını yanıtla ya da yönlendir" (Turkish) was clipped at the edge of a narrow composer. Fix: The composer's width is measured; when the long form does not fit, the short form without the agent's name is shown.
- The reply strip body, picker rows, queue head and plan line were cut without a hover label. Fix: Added hover labels.

## Tests

- existing: `composer_enter_sends_shift_enter_breaks_ctrl_enter_steers`, `shift_tab_in_the_composer_cycles_the_access_mode`, `ctrl_v_pastes_a_copied_image_into_the_message`, `composer_follows_the_chat_text_size`; added `annotate_an_image_from_the_draft` (`e2e_tests/work.rs`).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s22.png / s23.png image named in the draft (before / after)`
- `s47.png Turkish placeholder clipped (before)`
- `s49.png Turkish placeholder after the fix`
- `s52.png 1706x960 plum`
