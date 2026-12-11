# QA: Session view

Wave 10c. Code: `ui/surfaces/session.js`, controller `agents/mod.rs`, `agents/model.rs`.

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Header: avatar, title (click renames), meta line, Hand off and chat look menus, computer use, Chat / Terminal, Changes toggle with +/- counts, Stop and Restart.
- Body switches: chat, agent terminal (live and saved log with the composer), code viewer (and the chat beside it after a send), sub-agent view.
- Empty state (no session) with New session / New task.
- Long titles and branches cut with an ellipsis and a hover label; nothing overlaps the header buttons at 1000 px with the sidebar at 342 px and Changes open.
- Theme switch (light, dark, plum + overrides) repaints the header, segments and badges.
- Keyboard: Ctrl+F opens find, Esc closes it; Ctrl+\ toggles Changes; Turkish labels fit.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- The meta line (state, branch, agent, access, time) was clipped half-way at the right edge in a narrow header (the time showed as a stray mark). Fix: Every part had a minimum width and the row only clipped. Now state and branch come first (the branch is cut with an ellipsis) and the other parts wrap onto a hidden line as whole parts.
- The terminal view's command line and the sub-agent title were cut without a hover label. Fix: Added the labels.

## Tests

- existing: `sidebar_and_agents_page_open_sessions`, `stop_close_reopen_and_follow_up`, `chat_shows_the_terminal_until_the_agent_is_ready` (`e2e_tests.rs`).

## Screenshots

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s05.png light 1000x680 chat + Changes`
- `s10.png light 1000x680 after the header fix`
- `s12.png light 1706x960`
- `s13.png / s21.png terminal view`
- `s14.png code view in the session`
- `s46.png dark 1000x680`
- `s47.png / s49.png Turkish`
- `s52.png plum + overrides 1706x960`
