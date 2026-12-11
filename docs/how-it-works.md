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
- **Deep** agents (Claude Code, Codex) also run headless for one-shot design jobs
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
