# QA: Window (app root, welcome screen)

Code: `ui/surfaces/app.js, app/root.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Sidebar column slide (hide/show), the sheet, the overlay layer (scrim fades, dialog rises 8 px), What's new, layer order (overlay, confirm dialogs, sign-in, onboarding, pet).
- Welcome screen with 14 recent folders and paths without spaces at 1000x680 and 2560x1440.
- Keyboard focus after an element with the keyboard goes away.

## Defects found and fixed

- Ctrl+N (and every shortcut that opens a dialog, panel or picker) during onboarding opened the launcher under the onboarding card. Cause: the overlay layer is drawn under onboarding and nothing stopped the shortcuts; they now wait while onboarding is shown (`onboarding_shown`).
- Welcome screen: at 1000x680 a long recent list ran off the bottom of the window. Cause: the list's column could not shrink; it now scrolls in the room left.
- When the focused element left the tree (a field closing, the agent picker's step ending) no element had the keyboard: shortcuts and Escape died until a click. Cause: nothing handled GPUI's focus-lost; `CosmoApp::focus_lost` gives the keyboard to the closest focusable ancestor, else onboarding, else the open dialog, else the app.
- The pet stayed over the crash report, confirmations, onboarding, What's new, the Inbox drawer and the bell panel. Cause: its `show` only looked at the overlay; it now also waits for those and for anything drawn over the window.
- Page menus (a place's `viewMenu`, the sidebar's menus, a composer chip's menu) closed on a press outside but not on Escape (wave 11b). Cause: the keyboard stays at the app root while such a menu is open, so no key handler of the menu heard Escape. Fixed in the kit: every kit menu notes itself while drawn (`menu_esc`), and one keystroke interceptor closes the topmost one on Escape before the focused element sees the key; with no menu open Escape is unchanged.

## Tests

- `e2e_tests/menus.rs` › `escape_closes_page_menus_and_a_select_before_its_dialog` (wave 11b: Plan's more menu, Git's branch menu, a select in Settings)
- e2e_tests::shell::the_window_script_lays_out_its_layers (existing)
- e2e_tests::layers::the_welcome_screen_opens_a_recent_folder (new)
- e2e_tests::layers::onboarding_keeps_the_keyboard_and_its_confirmation_answers_escape (new)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-main.png`
- `DL-main.png`
- `LL-main.png`
- `NT-main.png`
- `25d-welcome-fixed.png`
- `25c-welcome-large.png`
- `26-side-hidden.png`
