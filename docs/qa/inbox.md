# QA: Inbox drawer

Code: `ui/surfaces/inbox.js, overlays/inbox.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- Questions with a reply field, reports, answered items, the Needs you filter, long bodies, the drawer over a session page.

## Defects found and fixed

- Answered approvals read "Allowed once" / "Denied" / "Answered in the terminal" in Turkish. Cause: the stored reply (English) was shown as is; the app's own replies are translated when shown.
- Ages ("10h") were English in Turkish. Cause: see sidebar (`ago`).
- The pet sat over the drawer. Cause: see app root.

## Tests

- e2e_tests::permission_card_and_inbox_clear_together, question_answered_from_inbox_and_from_chat, e2e_tests::shell::the_strip_opens_the_bell_and_the_inbox (existing)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-inbox.png`
- `DL-inbox.png`
- `NT-inbox.png`
- `LL-inbox.png`
