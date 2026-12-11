# QA: Sign-in panel (agent sign-in)

The sign-in panel (`login` surface around the `login_terminal` native): an agent's own sign-in or sign-out in Cosmo's terminal, the link (Open in browser, Copy), the device code (Copy code), the slash command button, the status and Check again. Opened from Settings › Agents and from a chat that asks to sign in. Only fake agents ran.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Fits the 1000x680 window (card 760x560 under the 72 px top)
- [x] The terminal has the keyboard from the moment the panel opens; Escape goes to the sign-in (does not close Settings)
- [x] Done / Cancel close it; the keyboard goes back to what had it (Settings, or the app after a chat)

## Defects found and fixed

- After a sign-in opened from the chat closed, nothing had the keyboard: Ctrl+K and the other shortcuts did nothing until a click. Root cause: the panel's terminal had the focus and the panel never gave it back (Settings re-took it by itself, the app did not). Fixed: the panel remembers what had the keyboard when it opened and focuses it on close.

## Tests

- `e2e_tests/sign_in.rs` (existing, extended): after Done, Escape closes Settings; after the chat's sign-in, Ctrl+K opens the palette

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `t-login.png (1000x680, dark)`
- `t-after-login.png (Done, then Escape closed Settings)`
