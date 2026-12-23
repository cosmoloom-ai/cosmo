# The plugin manifest

`cosmo-plugin.toml` in the plugin's folder (`plugin.json` with the same fields works too). `id`, `name` and
`version` are required.

| Field | Meaning |
| --- | --- |
| `id` | Letters, digits, `.`, `:`, `_`, `-`. Use a prefix of your own: `acme.release`. |
| `name`, `description`, `version` | What the user reads before installing. |
| `min_cosmo_version` | The oldest Cosmo it works with. |
| `platforms` | Any of `macos`, `linux`, `windows`. Each entry below may have its own list, which counts instead. |
| `skills` | Names of the skills in `skills/<name>/SKILL.md`. Every skill in that folder is used, listed here or not. |
| `[[hooks]]` | `event`, `command`: runs when Cosmo fires the event. `[[events]]` with `on` is the same. |
| `[[actions]]` | `id`, `title`, `command`, optional `description`, `contexts`: a command in the palette and in menus. |
| `[[panes]]` | `id`, `title`, `command`, optional `placement`, `width`, `height`: a terminal that runs the command. |
| `[[link_handlers]]` | `id`, `title`, `pattern`, `action`: a clicked link that matches the regular expression runs the action. |
| `[[build]]` | `command`: runs once, in order, in a new installation. |
| `[[startup]]` | `command`: runs when Cosmo starts. |

A `command` is a list (program and arguments, no shell) or a line for the system's shell. A program with a
`/` in it is looked for in the folder the command runs in; any other is found on `PATH`.

- `contexts` of an action: `global`, `workspace`, `tab`, `pane`, `agent`, `selection`. Without it the action
  is offered everywhere.
- `placement` of a pane: `overlay` (over the active pane, the default), `popup`, `split`, `tab`, `zoomed`.
  `width` and `height` go with `popup` only: a number of cells, or a share such as `"80%"`.
- Ids of actions, panes and link handlers have no dots: outside the plugin an action is `plugin.id.action`.

## Events

| Event | When | Its own variables |
| --- | --- | --- |
| `run_started` | an agent session started | `COSMO_RUN_ID`, `COSMO_ROLE` |
| `run_finished` | it ended well | `COSMO_RUN_ID`, `COSMO_ROLE` |
| `run_failed` | it ended with an error | `COSMO_RUN_ID`, `COSMO_ROLE` |
| `task_done` | an agent reported its task done | `COSMO_TASK_ID`, `COSMO_RUN_ID` |
| `inbox_new` | something waits for the user | `COSMO_RUN_ID` when an agent asks |
| `workspace.created` | a workspace was opened (not one restored at start) | `COSMO_LABEL` |
| `workspace.focused` | it came to the front | |
| `workspace.closed` | it was closed | |
| `worktree.created` | a worktree was made | `COSMO_WORKTREE_PATH`, `COSMO_BRANCH` |
| `worktree.removed` | it was removed | `COSMO_WORKTREE_PATH`, `COSMO_BRANCH` |
| `pane.created` | a terminal or an agent session opened | `COSMO_PANE_ID`, `COSMO_KIND` (`terminal`, `agent`), `COSMO_CWD`, `COSMO_AGENT` |
| `pane.closed` | it closed | `COSMO_PANE_ID`, `COSMO_KIND` |
| `pane.agent_status_changed` | an agent became idle, working, blocked or done | `COSMO_PANE_ID`, `COSMO_AGENT_STATUS`, `COSMO_AGENT`, `COSMO_TITLE`, `COSMO_CWD` |

`COSMO_PLUGIN_EVENT` is the event's name, `COSMO_PLUGIN_EVENT_JSON` all of it: `event`, `workspace`, and in `data`
the variables above under their plain names (`task_id`, `branch`…). Hooks never run in a workspace the user has not
trusted, whether the plugin is the project's or installed. A plugin's hooks for one event run in the manifest's
order, those of several plugins side by side.

## What every command finds

Build steps get none of these: they run before the plugin is installed.

| Variable | |
| --- | --- |
| `COSMO_PLUGIN_ID`, `COSMO_PLUGIN_ROOT` | the plugin and its folder |
| `COSMO_PLUGIN_CONFIG_DIR`, `COSMO_PLUGIN_STATE_DIR` | its own folders, kept over updates (installed and linked plugins) |
| `COSMO_WORKSPACE` | the workspace's folder |
| `COSMO_PANE_ID` | the terminal or session it is about (a plugin's own pane does not have it) |
| `COSMO_PLUGIN_CONTEXT_JSON` | what it was invoked about: `source`, `workspace`, `terminal`, `selection`, `link` |
| `COSMO_PLUGIN_ACTION_ID` | the action's own id, for an action |
| `COSMO_PLUGIN_ENTRYPOINT_ID` | the pane's own id, for a pane |
| `COSMO_PLUGIN_CLICKED_URL`, `COSMO_PLUGIN_LINK_HANDLER_ID` | the link and the handler that took it, for a link handler |
| `COSMO_BIN_PATH` | the `cosmo` command, to call back into the app |

An installed or linked plugin's commands run in its own folder, and what they did is in `cosmo plugin log <id>`.
Hooks, actions and startup commands may take 60 seconds, a build step 10 minutes; then the command is killed with
everything it started. A pane runs until it is closed.

## A plugin of one project

A plugin in `.cosmo/plugins/<id>/` belongs to the project and comes with its repository. It is off until the
user turns it on, and only its skills and hooks are used: actions, panes, link handlers, build and startup
commands need an installed or linked plugin.

Its hooks run in the workspace's folder, not in the plugin's: a script of its own is
`$COSMO_PLUGIN_ROOT/notify.sh` (`%COSMO_PLUGIN_ROOT%\notify.cmd` on Windows) in a command line, or
`.cosmo/plugins/<id>/notify.sh` in a list. What they did is in `.cosmo/runs/hooks.log`.
