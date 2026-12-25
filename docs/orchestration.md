# How agents work together

You talk with one agent. It does the work, and when a part of it is better done by others it hands that part over. Cosmo starts them, shows them, and brings their answers back.

## The rules everything follows

* **The agent decides, the user is not bothered.** Cosmo adds no step of its own: no plan to approve, no review nobody asked for, no page between the user and the agent. Large work with parts that do not depend on each other is worth handing over; anything else one agent does faster and cheaper. The description of the tool says so, and that is all an agent hears about it, unless the user chose that the work is to be divided.
* **The user's words arrive as they are.** The first message of a task is what the user wrote, word for word, and the talk shows that and nothing else. After it Cosmo may put what it knows and the agent would have to look for: where in the project to begin, and what was decided there. It is marked as Cosmo's, it is short, and both can be turned off (Settings → General).
* **What is paid for with every turn is kept small.** An agent gets eleven tools in under 9,000 characters, a helper six in under 4,900 (`tests/core/mcp_server.test.ts` and `tests/cmd/agent_tool.test.ts` hold that). One of the eleven, `app`, takes any `cosmo` command: so an agent can do all the app can (terminals, other sessions, worktrees, automations, machines, usage, showing the user a page …) and pays for one description, not for a hundred; how a command is used it asks for (`help terminal`). Claude starts without the built-in tools that do nothing in Cosmo; one that was handed work also without those for handing it on, and keeps its cache for five minutes instead of an hour, which costs less to write (all three: Settings → General, *Leave out tools that do nothing here*). What is long (how a diagram is written) is read when it is needed (`design_guide`). Cosmo has no skills and no plugins, and installs nothing for an agent.
* **Cosmo keeps the books.** Who works for whom, who still owes an answer, when an answer is given: that is plain code (`src/core/orchestrator/delegation.ts`), tested without an agent. An agent that forgets, ends or breaks cannot lose the work of another.

## Three ways to work

They are chosen where a task is written, and can be changed in its talk at any time.

* **Alone** is what happens when nothing is chosen. One agent does all of it.
* **Plan**: what the agent may do is set to *Plan*. It looks and proposes, and changes nothing.
* **Divided**: among agents like the one that leads, or among a team of the user's. The lead is told, unseen, that it may divide the work, and among whom. It still decides what is worth handing over. The words are in `src/core/orchestrator/teamwork.ts`; they are told once, and again only when the team changes.

## Teams

A team is a name, members, how many of them work at once, and how often work goes back after somebody looked at it (Settings → Teams; five to start from). It belongs to the user and not to a project. A member has

* a **role**, by which the lead calls it (`to` in `delegate_task`), and what it takes care of: the lead divides by it, and the member begins with it;
* an **agent, model and effort**, or those of the lead;
* **only looks**: it is told to change nothing, and Claude gets no tools for changing files;
* **a worktree of its own**, always; otherwise the lead decides;
* **a limit of tokens** for one piece of work, or none, which is how it starts (Settings → General has one for all helpers).

Members do not run until they are handed something, and what a member may do is never more than what the lead may.

## Handing work over

**Dividing goes through Cosmo, whatever the way.** Claude Code, Codex, OpenCode and Antigravity have subagents of their own. Those have no page the user can open, no limit, and nobody goes on for them when their agent stops on a usage limit. So the instructions of Cosmo's server and the description of `delegate_task` both say that work is divided with it. Antigravity does not get to see either: it puts both into files that it opens only when it looks for a tool of Cosmo's. It has a place for rules instead, and gets the sentence there when its session opens (`src/core/orchestrator/connect.ts`). It would also ask the user before each call of Cosmo's own tools; Cosmo says yes to those by itself, as it lets Claude Code use them without a question. They do no more than the session may. The agent keeps its own tool, for quick searches and for the user's own agents and skills. The habits that cost time or tokens when they are missing stand in that description as well, where every lead reads them when it needs them: read only enough to see the parts, fix the names they share, do one part itself, hand over the others in one step and about equally large, give each files of its own, do not read again what a part did well.

An agent calls `delegate_task` (or `cosmo task start`) with everything the other one has to know. It may name another agent, a model, how hard it thinks, and a git worktree and branch of its own. What it leaves out is as the member of the team is set up, else as in its own session.

1. **Each piece is a session like any other**, with a page of its own where the user can read along, write to it, change its model or stop it. In the talk of the one that asked stands a card with its name and what it does now; the head of the page opens *Agents* beside the talk: what each does, what it waits for, how long it took and what it used, itself included. Theirs leads back.
2. **In the same folder**, as long as nobody else changes the same files; that costs nothing to bring together. With `worktree` it starts from the last commit of the one that asked, which merges the branch itself.
3. **It may do what the one that asked may, and no more.** What it wants permission for, or asks, stands over the message box of the one that asked, with its name on it. The user answers there and does not have to go anywhere.
4. **All answers come back together.** The one that asked ends its turn. Once nobody works for it any more it gets one message with every answer, so it starts one turn and not one for each. An answer is the last thing a helper said, cut at 12,000 characters, with its branch and the files it changed; `task_read` has all of it. A helper that failed says why, and one the user stopped says that.
5. **One after another where it has to be.** With `after` a piece waits for others and begins by itself with their answers; in a worktree of its own it starts from their branch. When what it builds on fails, it does not begin, and says why.
6. **The parts are tried together before the lead goes on.** When every part is done and files were changed, Cosmo runs the checks the agents ran in this folder before (an agent with full access also has the project's own named tests run), and the lead gets what fails with the answers, not the whole output (`joined_checks.ts`). So it spends no turn on running them. It can be turned off, and in a folder the user does not trust it never happens.
7. **A usage limit does not hold the work up.** A helper that stops on one hands its work to another agent that is installed and signed in here: in the same folder, with what was asked, the files changed so far and the last words of the first (`successor.ts`). The lead knows it by the same id. When the limit resets within ten minutes, it is waited for.
8. **A limit of tokens is kept by Cosmo, not by the agent.** At four fifths of it the helper is told to come to an end. Over the limit it may still write its answer, but its turn is ended when it uses another tool; what it has then goes to the lead, marked as not finished. `task_send` gives it as many again (`budget.ts`). It is read from the records of Claude Code and Codex; of the others Cosmo does not know what they use.
9. **It goes on with whoever knows the work.** `task_send` says more to a helper, in the same conversation.

At most six helpers of one session work at the same time, or as many as its team says; the next ones wait for their turn. A helper hands nothing on. When a session is stopped, those that work for it stop, too.

## What an agent is told about the project

`src/core/knowledge` reads the code of a project in a thread of its own, without a model: files, the names in them, who imports whom (Lezer parsers, SQLite with full-text search). It lies in Cosmo's own folder (`knowledge/`), not in the project; only what changed is read again; nothing of it leaves the computer.

* A new task gets a packet of the files it is about, with the lines where things are, what the one that asked has already read, and which notes about them still hold. It costs about 1,500 tokens once and saves searches; for a greeting or a command there is none.
* When a turn ended with changed files, what was done is kept with the commit and the state of those files. A note whose files changed since is marked as old or left out: the code is what counts.
* What checks came to is kept as well, without a model: Cosmo reads the commands an agent ran and how they ended (`src/core/checks`). The next agent is told how the project is checked, whether that passed, and what changed since; and of an error that took more than one try, which files ended it.
* `project_context` answers a path, a name or words with places in the code. `decision_save` keeps a decision with its reason.

## Several agents on the same task

In *New task* more than one agent can be chosen: each gets the same words and a worktree of its own, and the user takes what they like best. Nothing is compared or merged by itself.

## What else brings work together

Worktrees with setup and cleanup; the board of all worktrees; line notes on a diff and on a page of the project's browser that go to the agent; conflicts that are seen before a merge; agents put to sleep and woken again; several accounts; SSH and WSL machines; automations on a schedule; one feed of what happened over all projects.

**Agents check their work in the browser beside the task**, with one tool. What an agent foresees it does in one call (`steps`: open, type, press, look), which ends at the first step that does not go; the answer says once what changed on the page and which requests failed, and has the pictures in it. This way a check costs a few requests and not one for every press.

**Diagrams, screens and contracts** are made in the talk: the user asks, the agent reads `design_guide` and saves the file, and it stands under *Diagrams & Screens*. From there a note or a wish goes back into a talk.

* **Only what changes is written.** `diagram_save` with the key of a diagram takes the boxes and lines that are new or different and the ids of those to `remove`; everything else stays, with its place and its colours (`src/core/diagrams/change.ts`). An agent that is told of a diagram gets what it shows in a few lines, without places, and need not open the file.
* **What the user drew is safe.** The state before an agent's change is kept. A diagram that changed while nobody looked has a dot in the list, and says when it is opened that an agent changed it, with *Undo*.
* **From a box to its code and back.** A box can name the files it stands for. Its side panel opens them, or has the box built by an agent.
* **Cosmo sees by itself where a diagram and the code differ**, from the index and without a model (`src/core/diagrams/drift.ts`): code a box names that is gone, a part that uses another with no line between them, and a folder beside the others that no box names. A missing line is drawn with one click. An agent corrects the rest when the user asks, and is told what was found. Calls over a network are not seen, and a line that no import stands for is not called wrong.
* **They can follow the code by themselves** (`src/core/design_updates`, `src/main/design_updates.ts`). Settings, *This project*, has a switch each for diagrams, screens and contracts, all off at first, since an update costs tokens; `cosmo auto-update` does the same.
  * *When:* the code was left alone for 30 seconds, no agent is in the middle of a turn in the project's folder, and the last request is three minutes ago. Work in a worktree counts once it is merged. What changed while Cosmo was closed is looked at when the project opens; another branch is other code, and no change.
  * *What it costs:* rules sort out first what no document is about: comments, tests, styles, lines inside a function. That takes no model. The rest is one request to one agent without a session, with the changes and an outline of the documents, and only with tools to read. Measured with Sonnet on a small shop with three diagrams, two screens and a contract of 80 KB: a new table, class and route with all three corrected 0.07 $, a change of a page 0.03 $, a change nothing had to follow 0.02 $, a change inside a function nothing.
  * *What can go wrong:* the agent writes nothing itself. Its answer names lines and boxes; Cosmo changes only documents that were asked about, each as a whole or not at all, and only if it can still be read afterwards. What a document plans and the code does not have yet stays. Every change can be taken back where it is shown.
  * New documents are never made this way.

## A pull request that an agent keeps in order

A switch over a pull request, *Auto-fix with an agent*, or `cosmo follow 12 on` (`src/core/pull_follow` decides, `src/main/git/pull_follow.ts` does it). It is off at first, for each pull request.

* **What it does.** Cosmo asks GitHub once a minute while something is to come, else every three minutes, also when nobody looks. When all checks are done and some failed, or somebody wrote comments, both go to an agent in one message, with the ends of the logs. When its turn is over, Cosmo commits what it changed, in the agent's words, and pushes.
* **Who does it.** The session that worked on the branch, since it knows why things are as they are; a new one where there is none. The recipes for checks and comments hold here too.
* **Where it ends.** After three tries, when the agent fails or is stopped, or when the commit or the push is refused: the user is told why, and nothing more happens until the switch is turned on again. An agent that changes nothing is not asked again about the same commit. It never merges, never pushes by force, and writes no comment.
* **Whose words count.** Only comments of people who may write to the repository. Anybody can comment on a public one, and those words would steer an agent whose work is pushed. An approval, a resolved thread and a check that somebody cancelled ask for nothing.
* **What is safe.** It begins only in a checkout with no other work in it: nothing uncommitted, nothing unpushed, no agent in a turn. Until then it says what it waits for. What was left half done after a restart or a failure stays as files for the user to look at.

## Where ideas come from

Other products are looked at for what they can do and how it feels to use them. For the harness (`docs/harness.md`) the public source of one was also read, to understand which problems come up and how they can be solved; whoever read it wrote down ideas in our own words and no code, and those who write Cosmo's code work from that. Nothing is copied, and no other product's name appears in this project. Every line here is our own, under Apache 2.0; packages we use are in the notices.
