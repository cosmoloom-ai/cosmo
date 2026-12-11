# QA: Sidebar

Code: `ui/surfaces/sidebar.js`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Rows with long titles (with and without spaces), session ages, tooltips on cut titles, the filter and rename fields, menus, the footer.
- Hover label on the settings gear when a click opens Settings.

## Defects found and fixed

- "1 hidden worktree(s)" in English. Cause: one string for every count; singular and plural keys now.
- The gear's "Settings · Ctrl ," label could show over the Settings scrim after a quick click. Cause: the pending label was shown after the dialog opened; labels waiting when something new is drawn over the window stay hidden (jsui commit).
- Session ages ("now", "5m") were English in Turkish. Cause: `cosmo_core::model::ago` was not translated; it reads `ago.*` now ("şimdi", "5 dk").

## Tests

- e2e_tests::sidebar_and_agents_page_open_sessions, e2e_tests::shell::sidebar_fields_take_the_keyboard_and_tooltips_show (existing)
- e2e_tests::layers::a_hover_label_waiting_when_a_click_opens_a_dialog_stays_hidden (new)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `21-side.png`
- `22-side-tip.png`
- `06-tipfix.png`
- `07b-tip-after.png`
