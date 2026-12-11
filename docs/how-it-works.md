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

## Workspace layout

```
.cosmo/
  memory/          shared memory (Markdown)
  manifest.json    chosen rules (optional)   manifest.md  the rules as text
  intent.md  interview.json  requirements.json  tasks.json  pipeline.json  teams.json  inbox.json
  skills/  plugins/  plugins.json  diagrams/  ui/  worktree.json
  bus/  runs/  worktrees/          runtime only (git-ignored)
```
