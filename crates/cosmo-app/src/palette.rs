//! Command palette (Ctrl+K): actions, agents (jump), every Project and Git
//! view, settings and workspaces, in groups, with key hints.
//!
//! The same surface in jump mode is the Worktree Jump Palette
//! (Ctrl+Shift+J, Cmd+J on macOS) merged
//! with the goto picker: with an empty query, up to six recent chats
//! and terminals of every open workspace ranked needs-you › done › working
//! › idle with their live status (Ctrl+1–6 jump to them), then recent
//! worktrees by last focus; typing searches every worktree as
//! `repo/worktree`, a pull request `#123`, every agent and terminal (name,
//! branch, path), and offers Create worktree with the typed name. Tab
//! narrows to one project (a chip; Tab again moves on, Backspace on an
//! empty query clears it).

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::state::{AppState, GitView, HubTab, Place, ProjectView};
use crate::theme::pal;
use crate::ui::*;
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub enum Command {
    NewTask,
    NewSession,
    NewWorktree,
    NewTerminal,
    NewCrew,
    NewDiagram,
    Run(String),
    /// Show a plain shell terminal.
    Shell(String),
    Go(Place),
    Inbox,
    Settings,
    /// The keymap overlay.
    Keymap,
    ToggleTheme,
    OpenFolder,
    OpenRecent(PathBuf),
    /// Bring another open workspace to the front.
    Switch(PathBuf),
    CloseWorkspace,
    /// Ask to remove this session ("Remove agent").
    RemoveRun(String),
    /// A jump palette row (any open workspace).
    Jump(Jump),
    /// Command palette: a `keymap` entry's action, by id.
    Action(&'static str),
    /// An installed plugin's action (its qualified id).
    PluginAction(String),
    /// An installed plugin's pane (plugin id, entry point).
    PluginPane(String, String),
}

/// Where a jump palette row goes.
#[derive(Clone, Debug)]
pub enum Jump {
    Run(PathBuf, String),
    Shell(PathBuf, String),
    /// A worktree (workspace root, worktree path).
    Worktree(PathBuf, PathBuf),
    /// New worktree with this name.
    Create(String),
}

/// What the jump palette knows of each open workspace's worktrees (the
/// sidebar's caches, so opening it never waits for git).
pub struct JumpData {
    pub root: PathBuf,
    pub name: String,
    pub worktrees: Vec<cosmo_core::worktrees::WorktreeInfo>,
    pub meta: cosmo_core::worktree_meta::MetaFile,
}

/// Run a jump: the workspace comes to the front, then the session,
/// terminal or worktree. `true`: open New worktree (its name is set).
pub fn run_jump(j: Jump, state: &Entity<AppState>, cx: &mut App) -> bool {
    match j {
        Jump::Run(root, id) => state.update(cx, |s, cx| {
            s.activate(&root);
            s.selected_run = Some(id);
            s.place = Place::Agents;
            cx.notify();
        }),
        Jump::Shell(root, id) => state.update(cx, |s, cx| {
            s.activate(&root);
            s.selected_shell = Some(id);
            s.place = Place::Terminal;
            cx.notify();
        }),
        Jump::Worktree(root, path) => {
            let store = state.read(cx).open_list().iter().find(|w| cosmo_core::git::same_path(w.root(), &root)).map(|w| w.ws.store.clone());
            if let Some(store) = store {
                let _ = cosmo_core::worktree_meta::update(&store, &path, |m| m.focused_at = cosmo_core::worktree_meta::now());
            }
            state.update(cx, |s, cx| {
                s.activate(&root);
                // Its most urgent session, else its terminal, else a new terminal there.
                let run = s.runs.iter().filter(|r| cosmo_core::git::same_path(&r.cwd, &path)).max_by_key(|r| (Status::of_run(r).urgency(), r.started)).map(|r| r.id.clone());
                let shell = s.shells.as_ref().and_then(|x| x.list().iter().find(|sh| cosmo_core::git::same_path(&sh.entry.cwd, &path)).map(|sh| sh.id().to_string()));
                if let Some(id) = run {
                    s.selected_run = Some(id);
                    s.place = Place::Agents;
                } else if let Some(id) = shell {
                    s.selected_shell = Some(id);
                    s.place = Place::Terminal;
                } else {
                    s.open_shell(Some(path));
                }
                cx.notify();
            });
        }
        Jump::Create(name) => {
            crate::overlays::worktree::set_next_name(Some(name));
            return true;
        }
    }
    false
}

pub enum PaletteEvent {
    Pick(Command),
    Dismiss,
}

impl EventEmitter<PaletteEvent> for Palette {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Group {
    Suggested,
    Agents,
    GoTo,
    Workspaces,
    /// Jump mode: recent chats and terminals.
    Recent,
    RecentWorktrees,
    Worktrees,
    Sessions,
    Create,
    /// Every command with its key (Ctrl+Shift+P).
    Commands,
    /// Installed plugins' actions and panes.
    Plugins,
}

impl Group {
    fn key(self) -> &'static str {
        match self {
            Group::Suggested => "palette.suggested",
            Group::Agents => "palette.agents",
            Group::GoTo => "palette.goto",
            Group::Workspaces => "palette.workspaces",
            Group::Recent => "jump.recent",
            Group::RecentWorktrees => "jump.recent_worktrees",
            Group::Worktrees => "jump.worktrees",
            Group::Sessions => "jump.sessions",
            Group::Create => "jump.create_group",
            Group::Commands => "palette.commands",
            Group::Plugins => "palette.plugins",
        }
    }
}

enum Lead {
    Icon(IconName),
    Status(Status),
}

struct Entry {
    group: Group,
    lead: Lead,
    label: String,
    /// Shown after the label in fg-3 (branch, path).
    detail: String,
    /// Right side: a shortcut (kbd) or a place name.
    hint: String,
    kbd: bool,
    glyph: Option<cosmo_core::providers::AgentKind>,
    cmd: Command,
    /// Jump mode: the project it belongs to (Tab's filter).
    root: Option<PathBuf>,
    /// Jump mode: shown with an empty query.
    recent: bool,
}

impl Entry {
    fn new(group: Group, lead: Lead, label: String, hint: &str, kbd: bool, cmd: Command) -> Self {
        Self { group, lead, label, detail: String::new(), hint: hint.to_string(), kbd, glyph: None, cmd, root: None, recent: false }
    }
}

pub struct Palette {
    input: Entity<InputState>,
    entries: Vec<Entry>,
    selected: usize,
    /// Worktree Jump Palette (Ctrl+Shift+J).
    jump: bool,
    /// Jump mode: Tab's project filter (root, name).
    scope: Option<(PathBuf, String)>,
    projects: Vec<(PathBuf, String)>,
    _subs: Vec<Subscription>,
}

impl Palette {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(t("palette.placeholder")));
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::PressEnter { .. } => this.pick(cx),
            InputEvent::Change => {
                this.selected = 0;
                cx.notify();
            }
            _ => {}
        });
        let s = state.read(cx);
        let has_ws = s.ws.is_some();
        let mut e = Vec::new();
        if has_ws {
            e.push(Entry::new(Group::Suggested, Lead::Icon(IconName::Plus), t("task.new"), "Ctrl N", true, Command::NewTask));
            e.push(Entry::new(Group::Suggested, Lead::Icon(IconName::SquareTerminal), t("session.new"), "Ctrl Shift T", true, Command::NewSession));
            e.push(Entry::new(Group::Suggested, Lead::Icon(IconName::GitBranch), t("sidebar.new_worktree"), "Ctrl Shift N", true, Command::NewWorktree));
            e.push(Entry::new(Group::Suggested, Lead::Icon(IconName::SquareTerminal), t("term.new"), "Ctrl Shift `", true, Command::NewTerminal));
            e.push(Entry::new(Group::Suggested, Lead::Icon(IconName::Users), t("crew.new"), "", false, Command::NewCrew));
            e.push(Entry::new(Group::Suggested, Lead::Icon(IconName::Shapes), t("diagrams.new"), "", false, Command::NewDiagram));
        }
        // The session on screen can be removed from here too (keyboard users).
        if let Some(r) = s.selected_run.as_ref().and_then(|id| s.runs.iter().find(|r| &r.id == id)) {
            let mut entry = Entry::new(Group::Suggested, Lead::Icon(IconName::Trash), t("remove.action"), "", false, Command::RemoveRun(r.id.clone()));
            entry.detail = r.title.clone();
            e.push(entry);
        }
        for r in &s.runs {
            let crew = r.crew_id.is_some() && r.parent.is_none();
            e.push(Entry {
                group: Group::Agents,
                lead: Lead::Status(Status::of_run(r)),
                label: r.title.clone(),
                detail: r.branch.clone().unwrap_or_default(),
                hint: String::new(),
                kbd: false,
                glyph: (!crew).then_some(r.agent),
                cmd: Command::Run(r.id.clone()),
                root: None,
                recent: false,
            });
        }
        for sh in s.shells.as_ref().map(|x| x.list()).unwrap_or_default() {
            let mut entry = Entry::new(Group::Agents, Lead::Icon(IconName::SquareTerminal), crate::places::terminal::shell_name(&sh.entry), "", false, Command::Shell(sh.id().to_string()));
            entry.detail = sh.entry.cwd.display().to_string();
            e.push(entry);
        }
        if has_ws {
            for (v, key, ic) in [
                (HubTab::Sessions, "hub.sessions", IconName::MessageSquare),
                (HubTab::Tasks, "hub.tasks", IconName::ListChecks),
                (HubTab::Activity, "hub.activity", IconName::Activity),
                (HubTab::Crews, "hub.crews", IconName::Users),
                (HubTab::Catalog, "hub.catalog", IconName::Bot),
                (HubTab::History, "hub.history", IconName::Clock),
                (HubTab::Usage, "hub.usage", IconName::Gauge),
                (HubTab::Automations, "hub.automations", IconName::Clock),
            ] {
                e.push(Entry::new(Group::GoTo, Lead::Icon(ic), t(key), &t("nav.agents"), false, Command::Go(Place::Hub(v))));
            }
            for v in ProjectView::ALL {
                e.push(Entry::new(Group::GoTo, Lead::Icon(v.icon()), t(v.key()), &t("nav.project"), false, Command::Go(Place::Project(v))));
            }
            for (v, key, ic) in [
                (GitView::Changes, "changes.title", IconName::GitCompare),
                (GitView::History, "git.history", IconName::GitCommitHorizontal),
                (GitView::Pulls, "git.pulls", IconName::GitPullRequest),
                (GitView::Issues, "git.issues", IconName::CircleDot),
                (GitView::Ci, "git.ci", IconName::Play),
            ] {
                e.push(Entry::new(Group::GoTo, Lead::Icon(ic), t(key), &t("nav.git"), false, Command::Go(Place::Git(v))));
            }
            e.push(Entry::new(Group::GoTo, Lead::Icon(IconName::Inbox), t("nav.inbox"), "Ctrl I", true, Command::Inbox));
        }
        let dark = pal(cx).dark;
        e.push(Entry::new(Group::GoTo, Lead::Icon(if dark { IconName::Sun } else { IconName::Moon }), t(if dark { "palette.light_theme" } else { "palette.dark_theme" }), "Ctrl Shift L", true, Command::ToggleTheme));
        e.push(Entry::new(Group::GoTo, Lead::Icon(IconName::Settings), t("nav.settings"), "Ctrl ,", true, Command::Settings));
        e.push(Entry::new(Group::GoTo, Lead::Icon(IconName::Keyboard), t("keymap.title"), &format!("{} /", crate::keymap::modifier()), true, Command::Keymap));
        // Plugin actions and panes, by title (the plugin's name after).
        let home = cosmo_core::user_plugins::Home::user();
        for a in cosmo_core::plugin_runtime::runnable_actions(&home) {
            let mut entry = Entry::new(Group::Plugins, Lead::Icon(IconName::Puzzle), a.action.title.clone(), "", false, Command::PluginAction(a.qualified_id()));
            entry.detail = a.plugin_name.clone();
            e.push(entry);
        }
        for pane in cosmo_core::plugin_runtime::panes(&home) {
            let mut entry = Entry::new(Group::Plugins, Lead::Icon(IconName::SquareTerminal), tf("palette.plugin_pane", &[("title", &pane.pane.title)]), "", false, Command::PluginPane(pane.plugin_id.clone(), pane.pane.id.clone()));
            entry.detail = pane.plugin_name.clone();
            e.push(entry);
        }
        // Open workspaces first (a pick switches to it), then recent folders
        // that are not open, then Add workspace.
        for w in s.open_list().into_iter().filter(|w| !w.active) {
            let mut entry = Entry::new(Group::Workspaces, Lead::Icon(IconName::Layers), tf("palette.switch_ws", &[("name", &w.ws.name())]), "", false, Command::Switch(w.root().to_path_buf()));
            entry.detail = w.root().display().to_string();
            e.push(entry);
        }
        for path in s.config.recent.iter().filter(|p| !s.is_open(p)) {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let mut entry = Entry::new(Group::Workspaces, Lead::Icon(IconName::Folder), name, "", false, Command::OpenRecent(path.clone()));
            entry.detail = path.display().to_string();
            e.push(entry);
        }
        e.push(Entry::new(Group::Workspaces, Lead::Icon(IconName::FolderPlus), t("ws.add"), "Ctrl O", true, Command::OpenFolder));
        if has_ws {
            e.push(Entry::new(Group::Workspaces, Lead::Icon(IconName::LogOut), t("palette.close_ws"), "", false, Command::CloseWorkspace));
        }
        // Palette: every command and its key, as bound now
        // (pane keys work only inside a terminal, so they stay in the keymap).
        for k in crate::keymap::entries().into_iter().filter(|k| k.context.is_none()) {
            let keys = crate::keymap::effective(&k);
            let hint = if keys.is_empty() { String::new() } else { crate::keymap::shown(&keys) };
            e.push(Entry::new(Group::Commands, Lead::Icon(IconName::Zap), t(k.label), &hint, !hint.is_empty(), Command::Action(k.id)));
        }
        Self { input, entries: e, selected: 0, jump: false, scope: None, projects: vec![], _subs: vec![sub] }
    }

    /// Worktree Jump Palette with the goto rows (see the module docs).
    pub fn jump(state: Entity<AppState>, data: Vec<JumpData>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(t("jump.placeholder")));
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::PressEnter { .. } => this.pick(cx),
            InputEvent::Change => {
                this.selected = 0;
                cx.notify();
            }
            _ => {}
        });
        let s = state.read(cx);
        let list = s.open_list();
        let name_of = |root: &std::path::Path| data.iter().find(|d| cosmo_core::git::same_path(&d.root, root)).map(|d| d.name.clone()).unwrap_or_default();
        let mut e = Vec::new();
        // Recent chats and terminals: needs-you, then done, working, idle
        // (order frozen while open); the idle one on screen is left out.
        let mut sessions: Vec<(u8, i64, Entry)> = vec![];
        for w in &list {
            let ws_name = name_of(w.root());
            for r in w.runs {
                let st = Status::of_run(r);
                let on_screen = w.active && s.place == Place::Agents && s.selected_run.as_deref() == Some(r.id.as_str());
                let rank = match st {
                    Status::Waiting => 4,
                    Status::Unseen | Status::Error => 3,
                    Status::Working => 2,
                    _ => 1,
                };
                let mut entry = Entry::new(Group::Sessions, Lead::Status(st), r.title.clone(), "", false, Command::Jump(Jump::Run(w.root().to_path_buf(), r.id.clone())));
                entry.detail = [ws_name.clone(), r.branch.clone().unwrap_or_default()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" / ");
                entry.glyph = (r.crew_id.is_none() || r.parent.is_some()).then_some(r.agent);
                entry.root = Some(w.root().to_path_buf());
                entry.recent = !(on_screen && rank == 1);
                sessions.push((rank, r.started, entry));
            }
            for sh in w.shells.map(|x| x.list()).unwrap_or_default() {
                let mut entry = Entry::new(Group::Sessions, Lead::Icon(IconName::SquareTerminal), crate::places::terminal::shell_name(&sh.entry), "", false, Command::Jump(Jump::Shell(w.root().to_path_buf(), sh.id().to_string())));
                entry.detail = format!("{ws_name} \u{b7} {}", sh.entry.cwd.display());
                entry.root = Some(w.root().to_path_buf());
                entry.recent = true;
                sessions.push((1, 0, entry));
            }
        }
        sessions.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
        let mut n = 0;
        for (_, _, mut entry) in sessions {
            if entry.recent && n < 6 {
                n += 1;
                entry.group = Group::Recent;
                entry.hint = format!("{} {n}", crate::keymap::modifier());
                entry.kbd = true;
            } else {
                entry.recent = false;
            }
            e.push(entry);
        }
        // Worktrees: recent ones (by last focus) on an empty query; all of
        // them, as repo/worktree, once typing.
        let mut wts: Vec<(u64, Entry)> = vec![];
        for d in &data {
            for wt in &d.worktrees {
                let m = d.meta.get(&wt.path);
                let name = cosmo_core::worktree_meta::display_name(&m, wt.branch.as_deref(), &wt.path);
                let mut entry = Entry::new(Group::Worktrees, Lead::Icon(IconName::GitBranch), format!("{}/{name}", d.name), "", false, Command::Jump(Jump::Worktree(d.root.clone(), wt.path.clone())));
                let branch = wt.branch.clone().unwrap_or_default();
                // The shortcode words of an emoji name (🚀 → rocket) are searchable too.
                let words = cosmo_core::worktree_create::branch_from_name(&name);
                let words = if words == branch || words == name.to_lowercase() || name.is_ascii() { String::new() } else { words };
                entry.detail = [if branch != name { branch } else { String::new() }, m.pr.map(|n| format!("#{n}")).unwrap_or_default(), words]
                    .into_iter()
                    .filter(|x| !x.is_empty())
                    .collect::<Vec<_>>()
                    .join(" \u{b7} ");
                entry.root = Some(d.root.clone());
                wts.push((m.focused_at, entry));
            }
        }
        wts.sort_by_key(|w| std::cmp::Reverse(w.0));
        for (i, (at, mut entry)) in wts.into_iter().enumerate() {
            if at > 0 && i < 8 {
                let mut recent = Entry::new(Group::RecentWorktrees, Lead::Icon(IconName::GitBranch), entry.label.clone(), "", false, entry.cmd.clone());
                recent.detail = entry.detail.clone();
                recent.root = entry.root.clone();
                recent.recent = true;
                e.push(recent);
            }
            entry.recent = false;
            e.push(entry);
        }
        let projects = data.iter().map(|d| (d.root.clone(), d.name.clone())).collect();
        Self { input, entries: e, selected: 0, jump: true, scope: None, projects, _subs: vec![sub] }
    }

    pub fn input_focus(&self, cx: &App) -> FocusHandle {
        self.input.read(cx).focus_handle(cx)
    }

    fn matches(&self, cx: &App) -> Vec<usize> {
        let q = self.input.read(cx).value().to_lowercase();
        let q = q.trim();
        if self.jump {
            return self.jump_matches(q);
        }
        self.entries
            .iter()
            .enumerate()
            .filter(|(_, e)| q.is_empty() || fuzzy(&e.label.to_lowercase(), q) || e.detail.to_lowercase().contains(q) || e.hint.to_lowercase().contains(q))
            .map(|(i, _)| i)
            .take(200)
            .collect()
    }

    /// Jump mode: recent rows on an empty query; typed, worktrees then
    /// sessions that match (a `#123` matches the pull request), and a
    /// Create worktree row (index `entries.len()`) when no worktree is
    /// named exactly that.
    fn jump_matches(&self, q: &str) -> Vec<usize> {
        let in_scope = |e: &Entry| self.scope.as_ref().is_none_or(|(r, _)| e.root.as_ref().is_some_and(|x| cosmo_core::git::same_path(x, r)));
        if q.is_empty() {
            return self.entries.iter().enumerate().filter(|(_, e)| e.recent && in_scope(e)).map(|(i, _)| i).collect();
        }
        let hit = |e: &Entry| {
            let label = e.label.to_lowercase();
            let half = label.rsplit('/').next().unwrap_or(&label).to_string();
            label.contains(q) || half.contains(q) || fuzzy(&label, q) || e.detail.to_lowercase().contains(q)
        };
        let mut v: Vec<usize> = self.entries.iter().enumerate().filter(|(_, e)| e.group == Group::Worktrees && in_scope(e) && hit(e)).map(|(i, _)| i).take(40).collect();
        v.extend(self.entries.iter().enumerate().filter(|(_, e)| matches!(e.group, Group::Recent | Group::Sessions) && in_scope(e) && hit(e)).map(|(i, _)| i).take(40));
        let exact = self.entries.iter().any(|e| e.group == Group::Worktrees && e.label.to_lowercase().rsplit('/').next() == Some(q));
        if !exact && !q.starts_with('#') {
            v.push(self.entries.len());
        }
        v
    }

    fn pick(&mut self, cx: &mut Context<Self>) {
        let m = self.matches(cx);
        if let Some(&ix) = m.get(self.selected.min(m.len().saturating_sub(1))) {
            let cmd = self.command_at(ix, cx);
            cx.emit(PaletteEvent::Pick(cmd));
        }
    }

    fn command_at(&self, ix: usize, cx: &App) -> Command {
        match self.entries.get(ix) {
            Some(e) => e.cmd.clone(),
            None => Command::Jump(Jump::Create(self.input.read(cx).value().trim().to_string())),
        }
    }

    /// Tab: the next project as the filter (project scope), then all.
    fn next_scope(&mut self) {
        let i = self.scope.as_ref().and_then(|(r, _)| self.projects.iter().position(|(x, _)| x == r));
        self.scope = match i {
            None => self.projects.first().cloned(),
            Some(i) => self.projects.get(i + 1).cloned(),
        };
        self.selected = 0;
    }
}

/// Every character of `q` appears in `s` in order.
pub fn fuzzy(s: &str, q: &str) -> bool {
    let mut it = s.chars();
    q.chars().filter(|c| !c.is_whitespace()).all(|c| it.any(|x| x == c))
}

impl Render for Palette {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let m = self.matches(cx);
        let selected = self.selected.min(m.len().saturating_sub(1));
        let mut list = col().py(px(4.));
        let mut last: Option<Group> = None;
        for (row_ix, &ix) in m.iter().enumerate() {
            // Jump mode's Create worktree row (no entry behind it).
            let Some(e) = self.entries.get(ix) else {
                let sel = row_ix == selected;
                let q = self.input.read(cx).value().trim().to_string();
                if last != Some(Group::Create) {
                    list = list.child(div().px(px(12.)).pt(px(12.)).pb(px(4.)).child(section_label(t(Group::Create.key()), cx)));
                    last = Some(Group::Create);
                }
                list = list.child(
                    div()
                        .id("pal-create")
                        .h(px(36.))
                        .mx(px(8.))
                        .px(px(12.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(12.))
                        .rounded(px(8.))
                        .cursor_pointer()
                        .when(sel, |d| d.bg(p.sel))
                        .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                        .child(div().w(px(16.)).flex_none().flex().justify_center().child(ico(IconName::Plus, 16., p.fg2)))
                        .child(div().text_size(px(13.)).text_color(p.fg).child(tf("jump.create", &[("name", &q)])))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let cmd = this.command_at(ix, cx);
                            cx.emit(PaletteEvent::Pick(cmd));
                        })),
                );
                continue;
            };
            if last != Some(e.group) {
                list = list.child(div().px(px(12.)).pt(px(12.)).pb(px(4.)).child(section_label(t(e.group.key()), cx)));
                last = Some(e.group);
            }
            let sel = row_ix == selected;
            let lead = match &e.lead {
                Lead::Icon(n) => ico(*n, 16., p.fg2).into_any_element(),
                Lead::Status(s) => status_dot(*s, cx).into_any_element(),
            };
            list = list.child(
                div()
                    .id(("pal", ix))
                    .h(px(36.))
                    .mx(px(8.))
                    .px(px(12.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(12.))
                    .rounded(px(8.))
                    .cursor_pointer()
                    .whitespace_nowrap()
                    .when(sel, |d| d.bg(p.sel))
                    .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                    .child(div().w(px(16.)).flex_none().flex().justify_center().child(lead))
                    .child(row().flex_1().min_w_0().gap(px(6.)).child(div().flex_none().text_size(px(13.)).text_color(p.fg).child(e.label.clone())).child(div().truncate().text_size(px(12.)).text_color(p.fg3).child(e.detail.clone())))
                    .when_some(e.glyph, |d, k| d.child(agent_glyph(k, 16., cx)))
                    .when(!e.hint.is_empty(), |d| if e.kbd { d.child(kbd(e.hint.clone(), cx)) } else { d.child(div().text_size(px(12.)).text_color(p.fg3).child(e.hint.clone())) })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let cmd = this.command_at(ix, cx);
                        cx.emit(PaletteEvent::Pick(cmd));
                    })),
            );
        }
        if m.is_empty() {
            list = list.child(div().px(px(20.)).py(px(16.)).text_size(px(13.)).text_color(p.fg3).child(t("palette.no_results")));
        }
        modal(cx)
            .id("palette")
            .w(px(640.))
            .max_h(px(520.))
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| match ev.keystroke.key.as_str() {
                "escape" => cx.emit(PaletteEvent::Dismiss),
                // Jump mode: Tab moves the project filter on.
                "tab" if this.jump => {
                    this.next_scope();
                    cx.stop_propagation();
                    cx.notify();
                }
                "backspace" if this.jump && this.scope.is_some() && this.input.read(cx).value().is_empty() => {
                    this.scope = None;
                    cx.notify();
                }
                // Ctrl+1..6 (Cmd on macOS): the recent rows.
                d if this.jump && (ev.keystroke.modifiers.control || ev.keystroke.modifiers.platform) && d.len() == 1 && ("1"..="6").contains(&d) => {
                    let n: usize = d.parse().unwrap_or(1);
                    if let Some(e) = this.entries.iter().filter(|e| e.group == Group::Recent).nth(n - 1) {
                        cx.emit(PaletteEvent::Pick(e.cmd.clone()));
                    }
                    cx.stop_propagation();
                }
                "down" => {
                    this.selected += 1;
                    cx.notify();
                }
                "up" => {
                    this.selected = this.selected.saturating_sub(1);
                    cx.notify();
                }
                _ => {}
            }))
            .child(
                row()
                    .h(px(56.))
                    .flex_none()
                    .px(px(16.))
                    .gap(px(12.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(ico(IconName::Search, 16., p.fg3))
                    .when_some(self.scope.clone(), |d, (_, name)| {
                        d.child(row().flex_none().h(px(22.)).px(px(8.)).gap(px(4.)).rounded(px(11.)).bg(p.hover).text_size(px(12.)).text_color(p.fg2).child(ico(IconName::Layers, 12., p.fg3)).child(name))
                    })
                    .child(div().flex_1().child(Input::new(&self.input).appearance(false).large()))
                    .when(self.jump, |d| d.child(div().flex_none().text_size(px(11.)).text_color(p.fg3).child(t("jump.tab_hint"))))
                    .child(kbd("Esc", cx)),
            )
            .child(div().id("palette-list").flex_1().min_h_0().overflow_y_scrollbar().child(list))
            .child(
                row()
                    .h(px(40.))
                    .flex_none()
                    .px(px(16.))
                    .gap(px(16.))
                    .border_t_1()
                    .border_color(p.line)
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .child(row().gap(px(4.)).child(kbd("\u{2191}", cx)).child(kbd("\u{2193}", cx)))
                    .child(row().gap(px(6.)).child(kbd("\u{21b5}", cx)).child(t("palette.open")))
                    .child(row().gap(px(6.)).child(kbd("Esc", cx)).child(t("common.close"))),
            )
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn fuzzy_matches_in_order() {
        assert!(super::fuzzy("pull requests", "prq"));
        assert!(super::fuzzy("new task", "nt"));
        assert!(!super::fuzzy("memory", "mx"));
    }
}
