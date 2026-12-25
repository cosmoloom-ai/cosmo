# The harness: how Cosmo drives agents

Cosmo always runs the agents' own installed programs, with the user's own sign-in, which it never reads. It talks with them in one of two ways:

* **Connected** (`src/core/link`), wherever the agent can. Many agents speak the Agent Client Protocol (ACP) by themselves (`agy acp`, `opencode acp`). Claude Code and Codex do not; Cosmo speaks the language of each (`claude -p` with JSON in and out, `codex app-server`). All three go through one layer, `Link`: an adapter turns what the agent says into chat and signals, and what the user wants into messages. The agent itself says when a turn begins and ends, what it asks, which models, modes and commands it has. Nothing is guessed.
* **In its terminal**, for every other agent, on other machines, with local models, and whenever the user wants it so (a switch for each agent). Cosmo reads the agent's records, hooks and screen, and types.

The user can add agents that speak the ACP: by their command, or from the protocol's registry (`providers/own_agents.ts`, `agent_offers.ts`). Such an agent is only ever connected, as nobody told Cosmo how it runs in a terminal; when it does not open its session, the task has failed and says why. A program that Cosmo downloads for it is one whose checksum the registry names; what has none is only shown. One that is taken off the list goes by the name in its id in its old conversations, and is not started any more: `AgentKind.isGone`.

A connected agent that does not open its session (it is not signed in, too old, or broken) goes on in its terminal by itself, with the same message, and the chat says why. The conversation is the same in both where the agent's sessions are (`same_sessions` in the catalogue): a session can go from one to the other and back.

A task's page shows the talk alone. When an agent in a terminal asks something that only its terminal takes an answer to, that terminal opens in the talk and goes when it is answered. Agents that leave no record of what they say show their terminal in place of the talk.

In both ways agents outlive the window: the background core keeps their programs, and for a connected one the lines nobody has read yet. An adapter learns from the lines of both sides alone, and what it remembers is saved together with the chat, so a Cosmo that comes back goes on at the next line. A test stops and restarts Cosmo at *every* line of the recorded conversations and wants the same chat.

The price of the terminal is that Cosmo has to be careful about what it *knows* and what it only *believes*. Most of these rules are about that.

## What is known, and how

* **R1 · A message has a state.** *Typed* when it went into the terminal, *accepted* when the agent's record or hook shows it, *not confirmed* when neither came. A message that was not confirmed says so in the chat, with "Send again"; Cosmo never sends it twice by itself. Agents without a record have no such state.
* **R2 · An answer has two steps.** "Answered" when the user pressed the button, "allowed" or "denied" when the agent took it. A connected agent says itself when it took an answer, and when it no longer waits for one. In a terminal: when its hook had given up meanwhile, the answer goes to the prompt in the terminal; when that is gone too, the card says so. A request is matched by its tool *and* its input, never by the tool alone.
* **R3 · The turn is over is not the work is over.** A server, a watcher or a build the agent left running in the background is work. An agent with such work does not sleep, and the page says what still runs. After six hours of nothing else, the user is asked. What an agent holds its own commands with is not work; what runs in it is.
  Helpers that an agent starts by itself go on after its turn, too, and so may a command. The agents say which: Claude Code connected and, at the end of each turn, in its terminal; Codex and OpenCode connected. Antigravity ends its turn only when they are done. Until the last helper has reported and the turn that follows is over, the session is at work and waits for them, for the window, for `cosmo agent list` and for the agent that handed it the work. Claude Code and OpenCode begin that turn by themselves. Codex does not hear that its helpers are done, so Cosmo tells it. A message goes through meanwhile, and a stop ends the helpers.
  An answer waits, too. When an agent that works for another ends its turn and leaves its tests running, it has not said yet how they went. Its answer goes out once they are done and it has said so; Codex is told the end of what they printed. A server never ends: nobody waits for a command that listens on a port or watches its files, for one of which no process can be seen (it runs on another machine), or for longer than ten minutes. The answer says then what still runs (`src/core/orchestrator/left_running.ts`).
* **R4 · Three ways to wait.** For the model, for a tool, for the user. Silence is suspicious only in the first: a build may be quiet for as long as it likes. Where the records do not tell which it is, the screen's rule stays. Cosmo warns; it stops nothing by itself.
* **R5 · One table says what each agent can do**: how the end of a turn is known (hook, record, screen), how a permission is answered (hook, keys), whether it confirms messages, can be steered, rewound, forked, resumed, sleeps well. A connected agent has other entries than the same one in its terminal. The code asks the table, not the agent's name, and the window shows no button that would not work.

## What goes to an agent

* **R6 · Nothing is typed into a certain failure.** An agent on a usage limit gets no queued messages, however its turn ended. The time of the reset is kept with the session, so going on by itself survives a restart. A new account or the user's own "Resume" opens the queue.
* **R7 · A command goes alone.** Queued texts are joined into one message, which saves turns; `/compact` and its like are never joined, and never steered into a running turn.
* **R8 · After a cut, look before repeating.** When Cosmo or the computer ended in the middle of a turn, the resumed agent can be told: "your last command may have finished or may still run; check before you repeat it." Only if a turn was going on and the user had not stopped it, and at most three times in ten minutes. Off until the user turns it on (Settings › General).
* **R9 · A hand-over says what it leaves out.** The next agent gets the task, the state, the files that changed and the last turns, short; a line says how much was left out and where the whole conversation is, "read only what you need". 
* **R10 · Accounts wake one by one.** After a limit the first session goes on alone; the next ones follow as turns succeed.
* **R13 · What goes along is paid for with every turn.** A brief holds the task and what matters for it. Cosmo has no skills or plugins of its own; its tools are few and short (`docs/orchestration.md`), and a test holds their size. What an agent brings itself stays as the user set it up there: measured with one user's Claude Code, its own skills and MCP servers were 17,000 of the 40,000 tokens of a first request.

## What survives

* **R11 · Who owes an answer is written down.** That a session works for another one, and that its answer was not given yet, is saved with it. After an end or a crash of Cosmo the one that asked still gets every answer, and none twice.
* **R12 · Silence is not success.** A helper whose program ended, whose turn failed or that the user stopped is told as that, with the reason, and never as done. A turn counts as over only once everything said in it is in the chat.
* **R14 · A stop stops all of the turn.** Codex ends the turn and lets the command it was running go on; Cosmo then ends that too. What an agent left running in an earlier turn on purpose stays.
* **R15 · No agent works on for nobody.** A signal (`kill`, Ctrl+C, a terminal that closes) ends Cosmo like the menu does, without a question: what runs ends, or goes on in the background core when the user has set that. Against a hard kill and a crash there is the guard (`src/core/process/guard.ts`): a small shell that knows the process groups of agents, terminals, notebooks and forwarded ports, and ends them once Cosmo is gone. It starts with the first of them. On Windows the system does it: a child that is not detached is in a job there that ends with its parent.

## How it is tested

Stand-in agents cover the behaviour: some in real terminals (`tests/core/orchestrator`, `tests/app/agents.ts`), and one that speaks all three languages (`connected_agent.ts`), so that every case runs for each of them. The conversations in `tests/core/link/recordings` are real ones, with everything personal taken out. Recordings of real agents (hook log, record and terminal bytes with their times, made in throw-away projects) are replayed through the same reader, with one set of cases for every agent: a turn, a stop, a permission, a limit, a crash, a record that comes late. They are made when the user lets us run real agents.
