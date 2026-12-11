# QA: Settings (every pane)

Settings (Ctrl+,): the sections column, search, and the panes General (with Updates and the setup guide), Agents (with Accounts), Skills, Plugins (extensions), MCP servers, Integrations, Machines, Repositories (repo trust), Workspace cleanup, Project (variables and secrets), Notifications, Appearance, Terminal (terminal settings) and Shortcuts.

## Checked

- [x] Window 1000x680 and 2560x1440 (physical; 1707x960 at 150 %)
- [x] Light, dark, and the named theme `harbor` with colour overrides (accent `#e0679a`, `border`, `text_muted`)
- [x] English and Turkish (`i18n` parity test green; Turkish lengths checked at 1000x680)
- [x] Long texts: titles cut with an ellipsis, a tooltip with the whole text where the kit cuts (`cut`, `cutText` > 28 chars)
- [x] Scrollbars on the long lists and panes (they show on hover and while scrolling, the theme's policy)
- [x] Hover, active and disabled states of every button, segment, toggle and row; menus drop in (kit `enter`), reduced motion turns them off (kit motion)
- [x] Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,) work after the surface's dialogs and menus close
- [x] Every pane opens from the sections column and from search; rows without the search words go, the section that has them is shown
- [x] The sections column scrolls; the chosen section is moved into sight when it changes or the dialog's height changes
- [x] Selects (Terminal › Theme): the menu opens under the trigger, over it when there is no room below, never covering it
- [x] Resize edges and corner, double-click on the corner resets, a click outside keeps the dialog, Escape closes it and the app's shortcuts work again
- [x] Shortcuts: a click records, Escape cancels the recording without closing Settings
- [x] Agents: sign-in status, Sign in / device code / Sign out (fake agents only), API key field masked, Accounts lanes
- [x] MCP: list, Add (catalogue and pasted text), a server's page; Move to Cosmo asks first (not clicked on the real profile)
- [x] Integrations: Connect opens the form with the first field focused; Test / Connect disabled until ready
- [x] Appearance: theme, language, accent, named themes per mode; a choice fades the palette

## Defects found and fixed

- Settings › Terminal › Theme: the long menu snapped over its own trigger in a short window. Root cause: the shared `float` native used GPUI `anchored` snapping, which shifts a menu over what it hangs from. Fixed in `jsui/natives.rs` (`DropMenu`: under the trigger, over it when only that fits) — shared jsui commit.
- Sections column: a section chosen by search or opened directly (Shortcuts, the last one) stayed below the column's edge in a 1000x680 window. Root cause: a plain scrolling div with no way to show the chosen row. Fixed: `set_nav` native scrolls the chosen section into sight when it or the column's height changes.
- Appearance › named themes: chips were left-aligned under right-aligned controls and their names lower case. Fixed: right-aligned rows, names start with a capital.
- Project › Secrets: with "This device" the field's placeholder and the line under it showed the same sentence twice. Root cause: the migrated pane used the source hint as the placeholder too. Fixed: the placeholder is "value" for this device, the other sources' hint is the placeholder and the line is not repeated.
- MCP servers listed the servers in the user's real agent settings in test runs, also with `HOME` moved (wave 11b). Root cause: on Windows the home folder comes from the system (known folder), and the code read it in many places (`dirs::home_dir`, `USERPROFILE`, `APPDATA`). Fixed: every read under the home goes through `cosmo_core::home`, which debug and test builds move with `COSMO_HOME_DIR`; the UI tests set it.
- A select's menu (Terminal › Theme): Escape closed Settings with the menu open (wave 11b). Fixed in the kit: Escape closes the topmost open menu first (see `docs/ui-scripts.md` › The kit); a second Escape closes Settings.
- Workspace cleanup showed its own title under the pane's title. Root cause: the `cleanup` script is drawn in two places (the Settings pane and the Resource Manager's Cleanup rules tab) and always drew its title; only the tab has no header naming it. Fixed (wave 11b): the controller says whether to draw it (`titled`, off in Settings) and the intro then starts where the other panes' intros do.

## Tests

- `e2e_tests/pages.rs` › `settings_panes_open_their_controls_and_close` (new): every pane in a 1000x680 window, Workspace cleanup without a second title, MCP lists only the server in the tests' home, the theme menu does not cover its trigger and picks, Escape cancels a recording, search, close, Ctrl+K afterwards
- `e2e_tests.rs` › `settings_palette_and_theme` (existing): resize corner, Escape, theme switch
- `jsui::natives::tests::a_menu_without_room_below_opens_over_its_trigger` (new, unit)
- `e2e_tests/menus.rs` › `escape_closes_page_menus_and_a_select_before_its_dialog` (wave 11b)
- Screenshots (wave 11b): `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w11\11b\shots\final-settings-cleanup-dark-en-1000.png`, `final-settings-cleanup-dark-en-large.png`

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10b` (not in the repository):

- `final/settings-general-dark-en-1000.png`
- `final/settings-general-dark-en-large.png`
- `final/settings-general-light-en-1000.png`
- `final/settings-general-light-en-large.png`
- `final/settings-general-named-en-1000.png`
- `shots2/settings-general-dark-tr-1000.png`
- `final/settings-agents-dark-en-1000.png`
- `final/settings-agents-dark-en-large.png`
- `final/settings-agents-light-en-1000.png`
- `final/settings-agents-light-en-large.png`
- `final/settings-agents-named-en-1000.png`
- `shots2/settings-agents-dark-tr-1000.png`
- `final/settings-skills-dark-en-1000.png`
- `final/settings-skills-dark-en-large.png`
- `final/settings-skills-light-en-1000.png`
- `final/settings-skills-light-en-large.png`
- `final/settings-skills-named-en-1000.png`
- `shots2/settings-skills-dark-tr-1000.png`
- `final/settings-plugins-dark-en-1000.png`
- `final/settings-plugins-dark-en-large.png`
- `final/settings-plugins-light-en-1000.png`
- `final/settings-plugins-light-en-large.png`
- `final/settings-plugins-named-en-1000.png`
- `shots2/settings-plugins-dark-tr-1000.png`
- `final/settings-mcp-dark-en-1000.png`
- `final/settings-mcp-dark-en-large.png`
- `final/settings-mcp-light-en-1000.png`
- `final/settings-mcp-light-en-large.png`
- `final/settings-mcp-named-en-1000.png`
- `shots2/settings-mcp-dark-tr-1000.png`
- `final/settings-integrations-dark-en-1000.png`
- `final/settings-integrations-dark-en-large.png`
- `final/settings-integrations-light-en-1000.png`
- `final/settings-integrations-light-en-large.png`
- `final/settings-integrations-named-en-1000.png`
- `shots2/settings-integrations-dark-tr-1000.png`
- `final/settings-machines-dark-en-1000.png`
- `final/settings-machines-dark-en-large.png`
- `final/settings-machines-light-en-1000.png`
- `final/settings-machines-light-en-large.png`
- `final/settings-machines-named-en-1000.png`
- `shots2/settings-machines-dark-tr-1000.png`
- `final/settings-repositories-dark-en-1000.png`
- `final/settings-repositories-dark-en-large.png`
- `final/settings-repositories-light-en-1000.png`
- `final/settings-repositories-light-en-large.png`
- `final/settings-repositories-named-en-1000.png`
- `shots2/settings-repositories-dark-tr-1000.png`
- `final/settings-cleanup-dark-en-1000.png`
- `final/settings-cleanup-dark-en-large.png`
- `final/settings-cleanup-light-en-1000.png`
- `final/settings-cleanup-light-en-large.png`
- `final/settings-cleanup-named-en-1000.png`
- `shots2/settings-cleanup-dark-tr-1000.png`
- `final/settings-project-dark-en-1000.png`
- `final/settings-project-dark-en-large.png`
- `final/settings-project-light-en-1000.png`
- `final/settings-project-light-en-large.png`
- `final/settings-project-named-en-1000.png`
- `shots2/settings-project-dark-tr-1000.png`
- `final/settings-notifications-dark-en-1000.png`
- `final/settings-notifications-dark-en-large.png`
- `final/settings-notifications-light-en-1000.png`
- `final/settings-notifications-light-en-large.png`
- `final/settings-notifications-named-en-1000.png`
- `shots2/settings-notifications-dark-tr-1000.png`
- `final/settings-appearance-dark-en-1000.png`
- `final/settings-appearance-dark-en-large.png`
- `final/settings-appearance-light-en-1000.png`
- `final/settings-appearance-light-en-large.png`
- `final/settings-appearance-named-en-1000.png`
- `shots2/settings-appearance-dark-tr-1000.png`
- `final/settings-terminal-dark-en-1000.png`
- `final/settings-terminal-dark-en-large.png`
- `final/settings-terminal-light-en-1000.png`
- `final/settings-terminal-light-en-large.png`
- `final/settings-terminal-named-en-1000.png`
- `shots2/settings-terminal-dark-tr-1000.png`
- `final/settings-shortcuts-dark-en-1000.png`
- `final/settings-shortcuts-dark-en-large.png`
- `final/settings-shortcuts-light-en-1000.png`
- `final/settings-shortcuts-light-en-large.png`
- `final/settings-shortcuts-named-en-1000.png`
- `shots2/settings-shortcuts-dark-tr-1000.png`
- `s-term-select-dark-1000.png (theme menu over its trigger)`
- `t-nav.png (Shortcuts in sight)`
