# QA: Feature tip

Code: `ui/surfaces/tip.js, tips.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Bottom centre over the page; waits while something is over the page; Got it.

## Defects found and fixed

- The tip stayed bright over Quick Open's scrim. Cause: it only knew about the window's own overlay; it now also waits while anything was drawn over the window in the frame before (and one more frame is drawn when that goes).
- On a session page the tip covered the message box (and the prompt in Terminal and Tabs). Cause: it sat bottom centre on every page; it waits on the pages whose bottom is where one types.

## Tests

- e2e_tests::layers::the_feature_tip_waits_for_a_clear_page_and_got_it_dismisses_it (new; tips draw in that test only)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-main.png`
- `16-qo.png`
- `16b-after-qo.png`
- `24-session-notip.png`
- `NT-after-onb.png`
