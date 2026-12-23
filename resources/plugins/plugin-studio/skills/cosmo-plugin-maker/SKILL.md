---
name: cosmo-plugin-maker
description: "Make a skill or a plugin for Cosmo: a playbook every agent can use, or a plugin with commands in the palette, hooks on Cosmo's events, panes and link handlers. Use when the user wants agents to always do something a certain way, wants to automate a step on an event such as a finished task, or asks to write, change or debug a Cosmo skill or plugin."
references: plugin-manifest
metadata:
  short-description: write a skill or a Cosmo plugin
---

# cosmo-plugin-maker

## Pick the smallest thing that does it

| The user wants | Make |
| --- | --- |
| One fact or rule all agents should know | a memory note: `cosmo memory add conventions "…"` |
| Agents to do a kind of work a certain way | a **skill** in this project |
| The same in all their projects, or for others | a **plugin** that carries the skill |
| Something to happen on an event, a new command, a pane | a **plugin** with hooks, actions or panes |

## A skill

`.cosmo/skills/<name>/SKILL.md` in the project; Cosmo hands it to every agent it starts, whatever its brand.

```markdown
---
name: release-notes
description: Write the release notes from the merged pull requests. Use when the user asks for release notes or prepares a release.
---

# release-notes

…
```

- The **description** is all an agent sees before it decides to open the skill. Say what it does, then
  "Use when …" with the words the user would say. A skill nobody opens has a bad description.
- The **body** is for a capable colleague who does not know this project: the steps, exact commands, where
  things are, what a good result looks like, what must never happen. Leave out what any developer knows.
- Under about 100 lines. Long tables and formats go in `references/<topic>.md` next to it, and the text
  says when to read them. Scripts go in `scripts/`.
- Lowercase letters, digits and dashes for the name, the same as its folder. Quote a description that
  contains `: `.
- Try it: give a fresh agent a real task that should need it, without naming the skill. If it does not
  open the skill, change the description; if it opens it and goes wrong, change the body.

## A plugin

A folder with `cosmo-plugin.toml`; `references/plugin-manifest.md` has every field, the events and the
variables commands get. Read it before you write one.

```toml
id = "acme.release"
name = "Release helper"
version = "0.1.0"
description = "Release notes, and a sound when a task is done."
min_cosmo_version = "0.1.0"
platforms = ["macos", "linux", "windows"]
skills = ["release-notes"]

[[hooks]]
event = "task_done"
command = ["node", "scripts/on-done.mjs"]

[[actions]]
id = "notes"
title = "Write release notes"
contexts = ["workspace"]
command = ["node", "scripts/notes.mjs"]
```

1. Write it in a folder of its own, outside the project unless it is meant for this project alone.
2. `cosmo plugin link <folder>` checks the manifest, shows all it can run and turns it on. Changes count
   at once, the manifest's too; while the manifest is not valid the plugin does nothing.
3. Try each part: `cosmo plugin action invoke acme.release.notes`, and for a hook make the event happen.
   `cosmo plugin log acme.release` shows every run with its exit code and output.
4. To share it, put the folder in a GitHub repository; others use `cosmo plugin install <owner/repo>`,
   which shows them every command before anything is installed. Publishing is the user's decision.

## Rules

- A plugin runs on the user's computer with the user's rights. Do only what its description says, and no
  network call that is not named there.
- Give commands as a list (`["node", "x.mjs"]`), not as a line for the shell: file names with spaces and
  Windows then work. Never put values from an event into a shell line.
- A hook must be quick and may run at any moment: a command is stopped after 60 seconds.
- Settings go in `COSMO_PLUGIN_CONFIG_DIR`, what it remembers in `COSMO_PLUGIN_STATE_DIR`. The plugin's own
  folder is replaced by an update. Never store secrets in any of them.
