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

use crate::i18n::{t, tf};
use crate::state::{AppState, GitView, HubTab, Place, ProjectView};
use crate::theme::pal;
use crate::ui::Status;
use gpui_kit::*;
use serde::Serialize;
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
    /// A web page in the browser pane (`None`: a new tab, its address bar
    /// waiting for one).
    Browse(Option<String>),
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
    /// A Lucide icon's name.
    Icon(&'static str),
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
    /// The query as typed (the script's field reports it).
    query: String,
    /// What the app focuses when the palette opens (the field takes over).
    focus: FocusHandle,
    entries: Vec<Entry>,
    selected: usize,
    /// Worktree Jump Palette (Ctrl+Shift+J).
    jump: bool,
    /// Jump mode: Tab's project filter (root, name).
    scope: Option<(PathBuf, String)>,
    projects: Vec<(PathBuf, String)>,
}

impl Palette {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let s = state.read(cx);
        let has_ws = s.ws.is_some();
        let mut e = Vec::new();
        if has_ws {
            e.push(Entry::new(Group::Suggested, Lead::Icon("plus"), t("task.new"), "Ctrl N", true, Command::NewTask));
            e.push(Entry::new(Group::Suggested, Lead::Icon("square-terminal"), t("session.new"), "Ctrl Shift T", true, Command::NewSession));
            e.push(Entry::new(Group::Suggested, Lead::Icon("git-branch"), t("sidebar.new_worktree"), "Ctrl Shift N", true, Command::NewWorktree));
            e.push(Entry::new(Group::Suggested, Lead::Icon("square-terminal"), t("term.new"), "Ctrl Shift `", true, Command::NewTerminal));
            e.push(Entry::new(Group::Suggested, Lead::Icon("users"), t("crew.new"), "", false, Command::NewCrew));
            e.push(Entry::new(Group::Suggested, Lead::Icon("shapes"), t("diagrams.new"), "", false, Command::NewDiagram));
            e.push(Entry::new(Group::Suggested, Lead::Icon("globe"), t("browser.open_url"), "", false, Command::Browse(None)));
        }
        // The session on screen can be removed from here too (keyboard users).
        if let Some(r) = s.selected_run.as_ref().and_then(|id| s.runs.iter().find(|r| &r.id == id)) {
            let mut entry = Entry::new(Group::Suggested, Lead::Icon("trash"), t("remove.action"), "", false, Command::RemoveRun(r.id.clone()));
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
            let mut entry = Entry::new(Group::Agents, Lead::Icon("square-terminal"), crate::places::terminal::shell_name(&sh.entry), "", false, Command::Shell(sh.id().to_string()));
            entry.detail = sh.entry.cwd.display().to_string();
            e.push(entry);
        }
        if has_ws {
            for (v, key, ic) in [
                (HubTab::Sessions, "hub.sessions", "message-square"),
                (HubTab::Tasks, "hub.tasks", "list-checks"),
                (HubTab::Activity, "hub.activity", "activity"),
                (HubTab::Crews, "hub.crews", "users"),
                (HubTab::Catalog, "hub.catalog", "bot"),
                (HubTab::History, "hub.history", "clock"),
                (HubTab::Usage, "hub.usage", "gauge"),
                (HubTab::Automations, "hub.automations", "clock"),
            ] {
                e.push(Entry::new(Group::GoTo, Lead::Icon(ic), t(key), &t("nav.agents"), false, Command::Go(Place::Hub(v))));
            }
            for v in ProjectView::ALL {
                e.push(Entry::new(Group::GoTo, Lead::Icon(project_icon(v)), t(v.key()), &t("nav.project"), false, Command::Go(Place::Project(v))));
            }
            for (v, key, ic) in [
                (GitView::Changes, "changes.title", "git-compare"),
                (GitView::History, "git.history", "git-commit-horizontal"),
                (GitView::Pulls, "git.pulls", "git-pull-request"),
                (GitView::Issues, "git.issues", "circle-dot"),
                (GitView::Ci, "git.ci", "play"),
            ] {
                e.push(Entry::new(Group::GoTo, Lead::Icon(ic), t(key), &t("nav.git"), false, Command::Go(Place::Git(v))));
            }
            e.push(Entry::new(Group::GoTo, Lead::Icon("inbox"), t("nav.inbox"), "Ctrl I", true, Command::Inbox));
        }
        let dark = pal(cx).dark;
        e.push(Entry::new(Group::GoTo, Lead::Icon(if dark { "sun" } else { "moon" }), t(if dark { "palette.light_theme" } else { "palette.dark_theme" }), "Ctrl Shift L", true, Command::ToggleTheme));
        e.push(Entry::new(Group::GoTo, Lead::Icon("settings"), t("nav.settings"), "Ctrl ,", true, Command::Settings));
        e.push(Entry::new(Group::GoTo, Lead::Icon("keyboard"), t("keymap.title"), &format!("{} /", crate::keymap::modifier()), true, Command::Keymap));
        // Plugin actions and panes, by title (the plugin's name after).
        let home = cosmo_core::user_plugins::Home::user();
        for a in cosmo_core::plugin_runtime::runnable_actions(&home) {
            let mut entry = Entry::new(Group::Plugins, Lead::Icon("puzzle"), a.action.title.clone(), "", false, Command::PluginAction(a.qualified_id()));
            entry.detail = a.plugin_name.clone();
            e.push(entry);
        }
        for pane in cosmo_core::plugin_runtime::panes(&home) {
            let mut entry = Entry::new(Group::Plugins, Lead::Icon("square-terminal"), tf("palette.plugin_pane", &[("title", &pane.pane.title)]), "", false, Command::PluginPane(pane.plugin_id.clone(), pane.pane.id.clone()));
            entry.detail = pane.plugin_name.clone();
            e.push(entry);
        }
        // Open workspaces first (a pick switches to it), then recent folders
        // that are not open, then Add workspace.
        for w in s.open_list().into_iter().filter(|w| !w.active) {
            let mut entry = Entry::new(Group::Workspaces, Lead::Icon("layers"), tf("palette.switch_ws", &[("name", &w.ws.name())]), "", false, Command::Switch(w.root().to_path_buf()));
            entry.detail = w.root().display().to_string();
            e.push(entry);
        }
        for path in s.config.recent.iter().filter(|p| !s.is_open(p)) {
            let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let mut entry = Entry::new(Group::Workspaces, Lead::Icon("folder"), name, "", false, Command::OpenRecent(path.clone()));
            entry.detail = path.display().to_string();
            e.push(entry);
        }
        e.push(Entry::new(Group::Workspaces, Lead::Icon("folder-plus"), t("ws.add"), "Ctrl O", true, Command::OpenFolder));
        if has_ws {
            e.push(Entry::new(Group::Workspaces, Lead::Icon("log-out"), t("palette.close_ws"), "", false, Command::CloseWorkspace));
        }
        // Palette: every command and its key, as bound now
        // (pane keys work only inside a terminal, so they stay in the keymap).
        for k in crate::keymap::entries().into_iter().filter(|k| k.context.is_none()) {
            let keys = crate::keymap::effective(&k);
            let hint = if keys.is_empty() { String::new() } else { crate::keymap::shown(&keys) };
            e.push(Entry::new(Group::Commands, Lead::Icon("zap"), t(k.label), &hint, !hint.is_empty(), Command::Action(k.id)));
        }
        Self { query: String::new(), focus: cx.focus_handle(), entries: e, selected: 0, jump: false, scope: None, projects: vec![] }
    }

    /// Worktree Jump Palette with the goto rows (see the module docs).
    pub fn jump(state: Entity<AppState>, data: Vec<JumpData>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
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
                let mut entry = Entry::new(Group::Sessions, Lead::Icon("square-terminal"), crate::places::terminal::shell_name(&sh.entry), "", false, Command::Jump(Jump::Shell(w.root().to_path_buf(), sh.id().to_string())));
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
                let mut entry = Entry::new(Group::Worktrees, Lead::Icon("git-branch"), format!("{}/{name}", d.name), "", false, Command::Jump(Jump::Worktree(d.root.clone(), wt.path.clone())));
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
                let mut recent = Entry::new(Group::RecentWorktrees, Lead::Icon("git-branch"), entry.label.clone(), "", false, entry.cmd.clone());
                recent.detail = entry.detail.clone();
                recent.root = entry.root.clone();
                recent.recent = true;
                e.push(recent);
            }
            entry.recent = false;
            e.push(entry);
        }
        let projects = data.iter().map(|d| (d.root.clone(), d.name.clone())).collect();
        Self { query: String::new(), focus: cx.focus_handle(), entries: e, selected: 0, jump: true, scope: None, projects }
    }

    pub fn input_focus(&self, _cx: &App) -> FocusHandle {
        self.focus.clone()
    }

    fn matches(&self) -> Vec<usize> {
        let q = self.query.to_lowercase();
        let q = q.trim();
        if self.jump {
            return self.jump_matches(q);
        }
        // An address typed: "Open … in browser pane" comes first when it
        // can only be one (`localhost:3000`, `https://…`), last when it may
        // be a file's name too (`main.rs`).
        let address = typed_address(q).map(|_| if surely_address(q) { 0 } else { 5 });
        let hits: Vec<(u8, usize)> = self
            .entries
            .iter()
            .enumerate()
            .filter_map(|(i, e)| match (address, &e.cmd) {
                (Some(t), Command::Browse(None)) => Some((t, i)),
                _ => tier(e, q).map(|t| (t, i)),
            })
            .collect();
        if q.is_empty() {
            return hits.into_iter().map(|(_, i)| i).take(200).collect();
        }
        // The best match first: the groups in the order of their best row
        // (each group stays together under its title), the rows of a group
        // by how well they match, the list's own order after that. "Ports"
        // runs Ports, not the first command whose letters it contains.
        let best = |g: Group| hits.iter().filter(|(_, i)| self.entries[*i].group == g).map(|(t, i)| (*t, *i)).min().unwrap_or((u8::MAX, usize::MAX));
        let mut ranked: Vec<((u8, usize), u8, usize)> = hits.iter().map(|&(t, i)| (best(self.entries[i].group), t, i)).collect();
        ranked.sort();
        ranked.into_iter().map(|(_, _, i)| i).take(200).collect()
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
        let m = self.matches();
        if let Some(&ix) = m.get(self.selected.min(m.len().saturating_sub(1))) {
            let cmd = self.command_at(ix);
            cx.emit(PaletteEvent::Pick(cmd));
        }
    }

    fn command_at(&self, ix: usize) -> Command {
        match self.entries.get(ix) {
            Some(Entry { cmd: Command::Browse(None), .. }) => Command::Browse(typed_address(&self.query)),
            Some(e) => e.cmd.clone(),
            None => Command::Jump(Jump::Create(self.query.trim().to_string())),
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

/// A project view's icon (Lucide name; `ProjectView::icon`).
fn project_icon(v: ProjectView) -> &'static str {
    match v {
        ProjectView::Plan => "list-checks",
        ProjectView::Diagrams => "shapes",
        ProjectView::Contracts => "plug",
        ProjectView::Screens => "monitor",
        ProjectView::Code => "file-code",
        ProjectView::Manifest => "file-text",
        ProjectView::Memory => "book-open",
        ProjectView::Skills => "puzzle",
        ProjectView::Notes => "notebook-pen",
    }
}

/// How well an entry matches the query (lower is better; `None`: not at
/// all): the label itself, a label that starts with it, a word of the label
/// that does, the label holding it, its letters in order, then the detail
/// or the key hint.
fn tier(e: &Entry, q: &str) -> Option<u8> {
    if q.is_empty() {
        return Some(0);
    }
    let label = e.label.to_lowercase();
    if label == q {
        Some(0)
    } else if label.starts_with(q) {
        Some(1)
    } else if label.split(|c: char| !c.is_alphanumeric()).any(|w| w.starts_with(q)) {
        Some(2)
    } else if label.contains(q) {
        Some(3)
    } else if fuzzy(&label, q) {
        Some(4)
    } else if e.detail.to_lowercase().contains(q) || e.hint.to_lowercase().contains(q) {
        Some(5)
    } else {
        None
    }
}

/// The query when it is a web address (`localhost:3000`, `https://…`,
/// `example.com`), as the browser pane would load it.
fn typed_address(q: &str) -> Option<String> {
    let q = q.trim();
    let lower = q.to_ascii_lowercase();
    let schemed = lower.starts_with("http://") || lower.starts_with("https://");
    let hostlike = !q.contains(char::is_whitespace) && (lower.starts_with("localhost") || lower.starts_with("127.") || (q.contains('.') && !q.starts_with('.') && !q.ends_with('.')));
    if !(schemed || hostlike) {
        return None;
    }
    crate::ui::browser::normalize(q)
}

/// The query cannot be anything but a web address: a scheme, a local host
/// or `www.`.
fn surely_address(q: &str) -> bool {
    let q = q.trim().to_ascii_lowercase();
    ["http://", "https://", "localhost", "127.", "0.0.0.0", "www."].iter().any(|p| q.starts_with(p))
}

/// Every character of `q` appears in `s` in order.
pub fn fuzzy(s: &str, q: &str) -> bool {
    let mut it = s.chars();
    q.chars().filter(|c| !c.is_whitespace()).all(|c| it.any(|x| x == c))
}

impl Palette {
    fn handle(&mut self, msg: Msg, cx: &mut Context<Self>) {
        match msg {
            Msg::Pick { ix } => {
                let cmd = self.command_at(ix.unwrap_or(self.entries.len()));
                cx.emit(PaletteEvent::Pick(cmd));
            }
            Msg::Select { n } => {
                self.selected = n;
                cx.notify();
            }
            // Jump mode: Tab moves the project filter on.
            Msg::Tab => {
                if self.jump {
                    self.next_scope();
                    cx.notify();
                }
            }
            // Backspace on an empty query clears the project filter.
            Msg::Backspace => {
                if self.jump && self.scope.is_some() && self.query.is_empty() {
                    self.scope = None;
                    cx.notify();
                }
            }
            // Ctrl+1..6 (Cmd on macOS): the recent rows.
            Msg::Recent { n } => {
                if self.jump
                    && let Some(e) = self.entries.iter().filter(|e| e.group == Group::Recent).nth(n.saturating_sub(1))
                {
                    cx.emit(PaletteEvent::Pick(e.cmd.clone()));
                }
            }
            Msg::Close => cx.emit(PaletteEvent::Dismiss),
            Msg::Query { text } => {
                self.query = text;
                self.selected = 0;
                cx.notify();
            }
            Msg::Enter => self.pick(cx),
        }
    }

    fn props(&self) -> Props {
        let m = self.matches();
        let selected = self.selected.min(m.len().saturating_sub(1));
        let mut rows = vec![];
        let mut last: Option<Group> = None;
        for (n, &ix) in m.iter().enumerate() {
            let Some(e) = self.entries.get(ix) else {
                // Jump mode's Create worktree row (no entry behind it).
                if last != Some(Group::Create) {
                    rows.push(Row::Head { label: t(Group::Create.key()) });
                    last = Some(Group::Create);
                }
                let q = self.query.trim().to_string();
                rows.push(Row::Item { n, ix: None, key: "pal-create".into(), label: tf("jump.create", &[("name", &q)]), detail: String::new(), hint: String::new(), kbd: false, icon: "plus", status: None, glyph: None });
                continue;
            };
            if last != Some(e.group) {
                rows.push(Row::Head { label: t(e.group.key()) });
                last = Some(e.group);
            }
            let (icon, status) = match &e.lead {
                Lead::Icon(n) => (*n, None),
                Lead::Status(s) => ("", Some(crate::overlays::task_natives::status_name(*s))),
            };
            let label = match (&e.cmd, typed_address(&self.query)) {
                (Command::Browse(None), Some(url)) => tf("browser.open_this", &[("url", &url)]),
                _ => e.label.clone(),
            };
            rows.push(Row::Item {
                n,
                ix: Some(ix),
                key: format!("pal-{ix}"),
                label,
                detail: e.detail.clone(),
                hint: e.hint.clone(),
                kbd: e.kbd,
                icon,
                status,
                glyph: e.glyph.map(|k| k.id().to_string()),
            });
        }
        Props { jump: self.jump, placeholder: t(if self.jump { "jump.placeholder" } else { "palette.placeholder" }), scope: self.scope.as_ref().map(|(_, n)| n.clone()), count: m.len(), selected, rows }
    }
}

/// What the palette's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    /// An entry (`None`: jump mode's Create worktree row).
    Pick { ix: Option<usize> },
    /// The keyboard's row (Up / Down), among the matches.
    Select { n: usize },
    Tab,
    Backspace,
    Recent { n: usize },
    Close,
    Query { text: String },
    /// Enter in the query: the keyboard's row.
    Enter,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Row {
    Head {
        label: String,
    },
    Item {
        /// Its place among the matches (the keyboard's row).
        n: usize,
        ix: Option<usize>,
        /// Its selector.
        key: String,
        label: String,
        detail: String,
        hint: String,
        /// `hint` is a shortcut.
        kbd: bool,
        icon: &'static str,
        status: Option<&'static str>,
        /// An agent's logo after the label.
        glyph: Option<String>,
    },
}

#[derive(Serialize)]
struct Props {
    jump: bool,
    placeholder: String,
    /// Jump mode's project filter.
    scope: Option<String>,
    /// How many matches.
    count: usize,
    selected: usize,
    rows: Vec<Row>,
}

impl Render for Palette {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put_focus("palette", &self.focus);
        let me = cx.entity().downgrade();
        crate::jsui::surface("palette", "palette-surface").props(self.props()).on("do", move |v, _, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("palette: {e}")),
        })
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

    #[test]
    fn an_address_typed_opens_in_the_browser_pane() {
        use super::typed_address;
        assert_eq!(typed_address("localhost:3000").as_deref(), Some("http://localhost:3000"));
        assert_eq!(typed_address(" https://example.com ").as_deref(), Some("https://example.com"));
        assert_eq!(typed_address("docs.rs/gpui").as_deref(), Some("https://docs.rs/gpui"));
        assert_eq!(typed_address("pull requests"), None);
        assert_eq!(typed_address("ports"), None);
        assert_eq!(typed_address("settings."), None);
        assert!(super::surely_address("localhost:5173") && super::surely_address("https://a.dev"));
        assert!(!super::surely_address("main.rs"), "a file's name too: the row comes last");
    }

    #[test]
    fn the_label_typed_ranks_before_scattered_letters() {
        use super::{Command, Entry, Group, Lead, tier};
        let e = |label: &str| Entry::new(Group::Suggested, Lead::Icon("x"), label.into(), "", false, Command::NewTask);
        let q = "ports";
        let jump = tier(&e("Jump to worktree or session"), q);
        assert!(tier(&e("Ports"), q) < tier(&e("Ports panel"), q));
        assert!(tier(&e("Ports panel"), q) < tier(&e("Open ports"), q));
        assert!(tier(&e("Open ports"), q) < jump);
        assert_eq!(jump, Some(4), "scattered letters still match");
        assert_eq!(tier(&e("Memory"), q), None);
    }
}
