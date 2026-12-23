# Cosmo plugins

The plugins that come with [Cosmo](https://github.com/cosmoloom-ai/cosmo): each one is a bundle of
skills, the Markdown playbooks Cosmo puts into every coding agent's skill folder (Claude Code,
Codex, Antigravity, OpenCode, Kimi and the others that read `.agents/skills`).

Cosmo is built with a copy of this repository (`resources/plugins` in the Cosmo repository), so the plugins work offline and on first start. **Settings › Plugins › Check for
updates** (or `cosmo plugin catalog update`) fetches the latest catalog from here; when its
`version` is newer than the one Cosmo has, Cosmo uses it from then on.

## Layout

```text
catalog.toml                     version, oldest Cosmo that can use it, plugin order
references/<name>.md             reference files shared by several skills
<plugin>/cosmo-plugin.toml       id, name, version, description, skills
<plugin>/skills/<skill>/SKILL.md the skill: front matter and the playbook
```

A skill's front matter has its `name` and `description` (what agents read to decide when to use
it) and, when it has any, the shared `references` that are copied next to it as
`references/<name>.md`:

```markdown
---
name: cosmo-uml
description: Create and update UML diagrams … Use when the user asks for a UML … diagram.
references: diagram-format, diagram-selection
---

# cosmo-uml
…
```

`cosmo-plugin.toml` is the same manifest every Cosmo plugin uses (see "Plugins" in the Cosmo
README); these plugins carry skills only.

## Plugins

| Plugin | Skills |
|---|---|
| `cosmo-core` Cosmo Core (always on) | cosmo-protocol, cosmo-memory |
| `orchestration` Agents & Terminals | cosmo-lead, cosmo-mission, cosmo-terminals, cosmo-workspace, cosmo-automations |
| `design-flow` Design Flow | cosmo-analyze, cosmo-requirements, cosmo-tasks |
| `uml-studio` Architecture & Diagrams | cosmo-architecture, cosmo-uml, cosmo-erd, cosmo-cloudarch |
| `ui-design` UI Design | cosmo-ux |
| `api-contracts` API Contracts | cosmo-api |
| `standards-guard` Quality & Security | cosmo-code-review, cosmo-design-review, cosmo-standards, cosmo-security |
| `git-flow` Git & CI | cosmo-git, cosmo-cicd |
| `linear` Linear | cosmo-linear |
| `devices` Browser, Computer & Emulator | cosmo-browser, cosmo-computer-use, cosmo-emulator |
| `plugin-studio` Skill & Plugin Maker | cosmo-plugin-maker |

## Releasing a change

1. Edit the skills or manifests.
2. Raise `version` in `catalog.toml` (and in the plugins you changed). Set `min_cosmo_version`
   when the change needs a newer Cosmo (a new `cosmo` command, for example).
3. Push to `main`. Users get it with **Check for updates**, and with the next Cosmo release,
   which has a copy of it.

Cosmo checks the catalog when it loads it: every plugin listed exists, every skill has a name
and a description, and every reference a skill names is in `references/`. A catalog that fails
is not used.

## License

Apache License 2.0, as Cosmo.
