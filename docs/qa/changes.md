# QA: Changes panel and diff

Wave 10c. Code: `ui/surfaces/changes.js`, `ui/changes/*.js`, `agents/changes/*` (`ch_diff`).

Checked in a debug build with fake agents only (scratch config, scratch PTY daemon), at the
minimum window (1000x680 logical) and at 2560x1440 physical (1706x960 logical at 150 %), light,
dark and a named theme with colour overrides (`plum` dark scheme, accent `#e05a9a`, warning
`#ffcc33`), English and Turkish. Input went to the window as posted messages (no real mouse).

## Checked

- Beside a session (336 px) and wide in Git > Changes: header, counts, PR chip, tree / list, refresh, open in code viewer, close.
- Commit area, linked work, notes, file sections with hover actions (stage, unstage, discard), right-click menu, the diff with its toolbar (compare, previous / next, options), image comparison.
- Long paths cut with an ellipsis and hover labels; light, dark, plum.
- Hover, focus and disabled states of the controls; tooltips on icon buttons; menus close on a pick, a press outside and Esc.
- Animations come from the kit (`enter` / `fade`) and stop with reduced motion.

## Defects found and fixed

- Beside a session the file list always took 260 px, leaving a gap under few files and squeezing the diff. Fix: The list is as tall as its files (at most 260 px, then it scrolls with a scrollbar).
- In the wide view at 1000 px the diff toolbar's file name shrank to nothing next to the comparison chip. Fix: The name keeps at least 64 px; the comparison's label gives way.
- Notes, the base branch and option labels were cut without hover labels. Fix: Added.

- Wave 11b: in Git › Changes at 1000x680 the panel was cut on the right (the diff's toolbar, the options button). Cause: the Git page's sideways-scrolling box gave the panel the width of the longest diff line; fixed in `git.js` (see git.md). Long paths in the file list were clipped without an ellipsis and hid the file name. Cause: `pathLabel` kept the folders at full width. Fix: the folders give way first (cut with an ellipsis), then the name; the whole path in the tooltip.

## Tests

- existing: `changes_stage_all_unstage_all_and_tree_view`, `paused_merge_shows_the_conflict_row_and_aborts_on_the_second_click`, `failed_commit_offers_fix_with_ai`, `conflict_review_accepts_both_sides_and_marks_resolved`; added `changes_panel_beside_a_session` (toggle, select a file, diff options, close).

## Screenshots

Wave 11b, in `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w11\11b\shots`: `git-changes-before-1000.png`, `git-changes-after2-1000.png`, `final-git-dark-en-1000.png`, `final-git-dark-en-large.png`.

Folder: `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10c\`

- `s05.png before (gap under the list)`
- `s10.png after`
- `s40.png Git > Changes 1000x680 dark (before the toolbar fix)`
- `s52.png plum 1706x960`
