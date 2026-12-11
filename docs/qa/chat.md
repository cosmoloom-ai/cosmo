# QA: Chat (conversation, find, steer, long content)

Wave 10c. Code: `ui/session/chat.js`, `ui/surfaces/session.js` (list, find bar, menu), `agents/chat.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Rows: user bubbles (long, with quoted code), agent text with code blocks (long lines wrap), tool cards (fold/unfold), diff cards, plan, notes, approval and question cards, working / limit rows, Earlier steps.
- 500-character bodies and paths without spaces wrap inside the bubble; code blocks wrap; tool inputs and names cut with an ellipsis.
- Virtual list (MessageScroller) with a scrollbar; it follows the end; a 2 000-item chat is measured by `perf_chat_long`.
- Find (Ctrl+F): matches tinted, n / m, previous / next, Esc closes.
- Right-click menu (Copy, Add to chat, Reply, Copy message), Fork / Rewind on hover.
- Steer and queue: queued cards with Steer / Edit / move / Delete (keys unchanged: Enter sends, Shift+Enter new line, Ctrl+Enter steers).
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- The diff card's file name was clipped at the edge with no ellipsis when the chat was narrow. Fix: The name could not shrink (`flex_shrink_0`); now the folder gives way first (shrinks 20x faster) and the name is cut with an ellipsis, whole in its hover label.
- Truncated tool names and inputs, note lines, the quoted file's name, the steps row's last step and the working row's label had no hover label. Fix: Added hover labels with the full text.
- Added / removed lines in the code viewer's diff (shared `diff_row`) were tinted only under their text. Fix: Rows are full width now.

## Tests

- existing: `ctrl_f_finds_in_the_chat`, `composer_enter_sends_shift_enter_breaks_ctrl_enter_steers` (`e2e_tests/chat_keys.rs`), `permission_card_and_inbox_clear_together`, `chat_working_row_follows_the_turn`, `chat_text_copies_and_sidebar_removes_an_agent`.

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s09.png light, long message, code block, tool cards`
- `s11.png find bar`
- `s12.png light 1706x960 with wrapped code block`
- `s23.png diff card after the fix (light 1000)`
