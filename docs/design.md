# How Cosmo looks and works

Pictures: `docs/design/`. They are drawn by `tests/gallery/study.tsx` from the kit, on sample data.

One person runs many coding agents at once. The window answers three questions, in this order: **who waits for me, what is going on, what came out of it?** Everything else is a step away, never in the way.

## Four ideas

1. **Orange means your turn.** The accent marks only what waits for the user: an agent's question, the unread mark, the answer button, the place of the keyboard, the mark of the app. Nothing else is orange: not selection, not "working", not ordinary buttons. A glance at the window finds the orange.
2. **A task is one place.** Its conversation, its changes, its terminal and its branch are one page side by side, not five pages. Whoever reads "I changed cart.ts" sees cart.ts beside it.
3. **State before structure.** The sidebar lists the work by what it needs (your turn, working, to review, earlier), not by folder; what the user pinned stands under "your turn". Folders and worktrees are a way of looking one can choose.
4. **Surfaces, not lines.** Depth comes from three shades (window, page, card). A line stands only between two things that scroll by themselves. No box in a box in a box, no title said twice.

## The frame

* **Sidebar** (272): project switcher, New task, the five places (Home, Plan, Code, Git, Terminals), then the tasks by state. Two lines a task: its title and age; who works on it and what it is doing or asking right now. Settings, the bell and the account at the foot.
* **Page**: one sheet from the top edge to the bottom. Its header (52) is also the window's title bar: title, state and branch at the left, at most three controls at the right, the rest under "…". There is no second bar of crumbs.
* **Side panel** in a page (review, details): opens beside the content, resizes, closes with Escape, and is remembered.
* **Status bar**: only what is out of the ordinary (an update, a limit near its end, a hidden terminal). When all is well there is none.

* **Below 1200 wide** the side panel takes the page's place instead of squeezing it; its button in the header goes back and forth.

## The way of a task

New task (what, by whom, where) → the agent works → it asks, you answer → it finishes → you review beside the chat → **one button leads on**: Commit 3 files, then Open pull request, then Merge, then Clean up. The view offers only the step that comes next; the others are in "…".

## Colour

| Token | For |
| --- | --- |
| `--backdrop` `--sheet` `--card` | window, page, card |
| `--fg` `--fg2` `--fg3` | text, secondary text, hints. `--fg4` is for shapes, not text |
| `--accent`, `--wait` | your turn |
| `--run` | an agent works |
| `--done` | finished, passed |
| `--err` | failed; deleting |
| `--add` `--del` | lines of a diff, and their counts |

Agents' logos are grey wherever agents are not what is being chosen, so that no logo looks like a question. Ligatures are off in code: a command is read as it will run.

A state is told by shape and word too, never by colour alone. Primary buttons are ink (`--fg` on the page), so they are strong without a colour. One primary button a view.

## Type

Geist for the interface, JetBrains Mono for code, paths, branches and terminals. Sizes: 11 counts only · 12 secondary · 13 the interface · 14 reading (chat, documents) · 16 page titles in content · 22 the one greeting of a page. Weights 400, 500, 600. No capitals for labels; numbers that change use `tabular-nums`.

## Space and shape

Steps of 4. Rows 32, task rows 52, controls 30 (26 small), page header 52, page margins 24. Reading columns are at most 720 wide. Corners: controls 8, cards 12, dialogs 16, the page 12. What is inside a corner has a smaller one.

## Behaviour

* **Answer where you see it.** A question can be answered from the task, Home, the sidebar row, a toast and the bell, with the same buttons and keys (Y, N).
* **Show the work, folded.** Steps of an agent fold into one line ("Worked 3 min · 12 steps"); what failed and what asks stays open.
* **Buttons say what happens** ("Commit 3 files"), the result says the same ("3 files committed"), and offers Undo where there is one.
* **The pointer says what a click does**: a hand over everything that takes one, the text cursor where text is written or selected, else the arrow. `base.css` gives it by element and role, so a new row needs a role, and `tests/app/pointer.test.ts` walks every page.
* **An icon alone** only where everyone knows it (close, search, settings, more, copy). Everything else has a word.
* **Actions on a row** come on hover and on keyboard focus, at its right end, over the age, so nothing moves.
* **Empty places** say in one line what will be here and have the button that starts it.
* **Waiting**: under 200 ms nothing; then what is known already with the rest in place; never a spinner over a whole page.
* **Everything by keyboard**: arrows in lists, Enter opens, Escape goes back; the key stands beside the action in menus and labels.
* **Movement** only shows where something came from (panel, dialog, folded steps), 120 to 200 ms, off when the user or the system wants none.

## Before a view is done

Look at it dark and light, at 1440 × 900 and 1000 × 680, in English and Turkish, empty, full and broken. Then ask: what is the first thing the eye finds, and is that the first thing the user needs? What can go?

## Skills and plugins

Cosmo's own set (`resources/plugins`, 11 plugins with 27 skills) is there from the first start; nobody has to look for it.

* **Settings › Agents › Add an agent…** says of each agent of the registry what adding it does: the command that will run, or the server a program is downloaded from. What cannot be added has the reason in the same place, not a grey button.
* **Settings › Skills & plugins** is one page: *Added by you* and *From Cosmo*. What an agent brings itself, its own skills and MCP servers, is the agent's: Cosmo neither shows nor switches it off. A row is the name, one line of what it does, what it costs in tokens, and a switch; opening it shows its skills, and for a plugin that runs commands every command, before it is turned on.
* **Everything has a switch**, each plugin and each single skill, Cosmo's core too: what an agent has to know to ask the user and to report is in its brief. The switch in the list counts in every project; on the page behind it a second one leaves something out in this project only. Off in either is off.
* **The cost stands where the switch is**: the line that goes along with every session, and the text an agent reads when it opens the skill.
* **Where the work is** the skills show up by themselves: `/` in the composer lists them with their descriptions, and the Plan, the diagrams and the review start an agent with the right skill from their own buttons ("Plan the tasks", "Review this change"). The user never needs to know a skill's name.
* A chat shows which skill an agent opened as one quiet step line.
* *Make your own* starts an agent with `cosmo-plugin-maker` and what the user wrote; the result opens in the editor.
