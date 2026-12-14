# How Cosmo works

What happens when an agent runs, and what Cosmo keeps in a workspace.

## Agents and sign-in

Cosmo supports 47 CLI agents — the catalogue lives in `crates/cosmo-core/src/providers/catalog.rs` (executable, prompt mode, permission /
model / effort / resume flags, API-key variable, install command, homepage).

- Every run starts the agent's plain command in a real terminal (PTY), plus only the flags you
  picked; "Agent default" permission adds no flag. The terminal is Ghostty's emulator (libghostty-vt)
  drawn natively: cell size from the real font, 10 000 lines of scrollback (wheel, Shift+PgUp/PgDn),
  selection (drag, double-click word, triple-click line, Shift+click extends) and copy (Ctrl+Shift+C,
  Ctrl+C with a selection, right-click), paste (Ctrl+V, Shift+Insert, right-click; bracketed when
  the agent asks), mouse reporting, kitty keyboard protocol, cursor styles, focus reports, IME
  composition at the cursor, and colours that follow the light / dark theme. Cosmo writes the task brief to
  `.cosmo/runs/<run>.prompt.md` and hands the agent one line pointing at it.
- Before an agent starts, Cosmo marks its folder trusted in that agent's own settings
  (Claude Code, Codex, Cursor, Copilot, Qoder, Qwen Code, Antigravity, Kimi; never a home folder or
  a drive; `trust_workspaces: false` in the settings turns it off). If that cannot be written, the
  agent shows its own trust prompt and the chat shows its terminal until it is answered; messages
  typed meanwhile wait and are delivered once the agent is ready.
- Status comes from the agent's own signals: OSC 7501 program status, the window title (spinner,
  `✳`), then output heuristics.
- **Deep** agents (Claude Code, Codex, Ollama) also run headless for one-shot design jobs
  (requirements, tasks, diagrams, commit messages); the others are **Terminal** agents.
- **Subscription:** uses the CLI's own login. **API key:** stored in the OS keychain and passed to
  the CLI through its variable (e.g. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`,
  `XAI_API_KEY`, `DEEPSEEK_API_KEY`); with a key, design-flow steps call the vendor API directly.
- Installed agents are detected on PATH in the background; the rest show their install command.
  On macOS and Linux, Cosmo started from the Dock, Finder or a launcher takes `PATH` from your
  login shell, so agent CLIs installed with Homebrew, npm, nvm or cargo are found.
- **Model and access mid-run** (the composer's chips): Claude Code switches in its own session —
  Cosmo types `/model <name>` and cycles Shift+Tab until the footer shows the mode (plan, accept
  edits, default; bypass only if the run started with it) once the agent's turn ends. Other agents
  keep the new setting for their next resume.
- **Questions** an agent asks with `cosmo ask` appear in its chat as cards (options as buttons,
  Approve / Deny for `--approval`) and in the Inbox; answering either settles both.

## Local models with Ollama

1. Install [Ollama](https://ollama.com/download). Start the app or run `ollama serve`.
2. Download a model with tool support that fits your hardware, for example `ollama pull qwen3:1.7b`.
3. Open Settings → Agents → Ollama. The default port is 11434. Refresh the list and click a downloaded model to save it as the default. Leave the model blank to use the first local entry.
4. Choose Ollama for a new session. Cosmo's bundled CLI connects to the local API at `127.0.0.1` directly. No other coding CLI or account is required.

The session can list directories and read text files in the project. What it may do without asking follows the session's permission mode:

| Mode | Write files | Run commands |
|---|---|---|
| Plan | no (read only) | no |
| Agent's setting | asks first | asks first |
| Auto | yes, in the project | asks first |
| Full | yes, in the project | yes |

Shell commands run with your user permissions and can access the network and files outside the project. Review each command before approving it, and use Full only in projects you trust. A changed mode applies when the session is started or resumed.

The reply streams into the chat as the model writes it, with the model's thinking shown above it.

Cosmo saves local conversation history under `.cosmo/runs`. The built-in agent uses its own file and shell tools and does not load MCP servers. To use another agent's tools with a local model, refresh the Ollama list and select an Ollama model in Codex or Aider. These optional paths require the corresponding CLI.

If the picker is empty, check that `ollama list` shows a downloaded model on the same port. Listing a model does not verify tool support.

**Context window.** Cosmo uses the context the model is served with, or the `num_ctx` its Modelfile sets; when neither is set it asks for 8K tokens (less if the model knows less). Before each request the conversation is fitted to that window: the oldest exchanges are left out first (the chat says so; they stay in the chat, but the model no longer sees them), then long tool outputs of the current turn are shortened. A single message that still does not fit stops the turn with an error. For a larger window, create a [Modelfile](https://docs.ollama.com/modelfile) for the downloaded model.

```text
FROM qwen3:1.7b
PARAMETER num_ctx 16384
```

Run `ollama create cosmo-qwen3:1.7b -f Modelfile`, refresh the list and select `cosmo-qwen3:1.7b`. Larger projects may need a larger context.

## Cosmo's MCP server

`cosmo mcp serve` is an MCP server (stdio, JSON-RPC 2.0; `crates/cosmo-core/src/mcp/server.rs`)
through which agents use Cosmo as tools instead of learning the `cosmo` command line:

- **The app** (needs Cosmo running; otherwise the tool says so): `app_status`, `workspace_list`,
  `terminal_list` / `terminal_read` / `terminal_send` / `terminal_create` / `terminal_wait`,
  `agent_list` / `agent_read` / `agent_start` / `agent_prompt` / `agent_wait`, `file_open`,
  `notification_show`, and `app_call` for any other control API method (`api_methods` lists them).
- **The workspace's files** (work without the app, under the same locks as the app and the CLI):
  `task_list` / `task_add` / `task_update`, `requirements_read` (intent and requirements),
  `memory_list` / `memory_read` / `memory_add`, `manifest_rules`, `diagram_list` / `diagram_read`
  (Mermaid or JSON), `screen_list` / `screen_read`.
- **People and agents**: `ask_user` (as `cosmo ask --wait`: a card in the chat and the Inbox) and
  `send_message` (as `cosmo send`).
- Resources: `cosmo://intent`, `cosmo://requirements`, `cosmo://tasks`, `cosmo://manifest`,
  `cosmo://memory/<note>`, `cosmo://diagram/<key>`, `cosmo://screen/<name>`.

Every session of Claude Code, Codex, OpenCode, Copilot and Amp that Cosmo starts gets it as the
server `cosmo` (`mcp::launch`), started as `cosmo mcp serve --workspace <root> --run <run> --role
<role>`; a server of yours named `cosmo` takes its place, and a workspace on another machine goes
without. Settings → MCP servers → "Cosmo's own server" (`cosmo_mcp_server` in `config.json`) turns
it off. Elsewhere, add it by hand, e.g. `claude mcp add cosmo -- cosmo mcp serve --workspace .`;
without `--workspace` it uses `COSMO_WORKSPACE`, else the nearest folder with a `.cosmo` folder.

## Workspace layout

```
.cosmo/
  memory/          shared memory (Markdown)
  manifest.json    chosen rules (optional)   manifest.md  the rules as text
  intent.md  interview.json  requirements.json  tasks.json  pipeline.json  teams.json  inbox.json
  skills/  plugins/  plugins.json  diagrams/  ui/  worktree.json
  bus/  runs/  worktrees/          runtime only (git-ignored)
```
