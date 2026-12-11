//! Workspace Board: every worktree of
//! the open Git workspaces as a card in the lane of its workspace status
//! (Todo, In progress, In review, Done, or custom statuses). Drag a card to
//! another lane to set its status (the same status agents set with `cosmo
//! worktree set --workspace-status`); click a card to open the worktree.
//! The header has a search field (name, branch, comment, project, status;
//! lanes show "n / total" while filtering) and the board settings: rename,
//! recolour, change the icon of, reorder, remove and add statuses. Lanes
//! are resizable (drag a lane's right edge; 220–520 px, default 308;
//! double-click resets) and each lane's + opens New worktree. Opened from
//! the sidebar's board button, the palette or the unbound "Toggle
//! Workspace Board" shortcut.

use crate::i18n::{t, tf};
use crate::overlays::task_natives::{num, text};
use crate::palette::{Jump, JumpData, run_jump};
use crate::state::AppState;
use crate::theme::{alpha, pal};
use crate::ui::{Status, blocking};
use cosmo_core::workspace_status::{self as ws_status, Board, StatusDef};
use cosmo_core::worktree_create::CardPr;
use cosmo_core::worktree_meta;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;

actions!(
    cosmo,
    [
        /// "Toggle Workspace Board" (unbound by default).
        ToggleWorkspaceBoard
    ]
);

pub enum BoardEvent {
    Close,
}

impl EventEmitter<BoardEvent> for WorkspaceBoard {}

/// A card being dragged.
#[derive(Clone)]
struct CardDrag {
    root: PathBuf,
    path: PathBuf,
    name: String,
}

/// A lane edge being dragged.
#[derive(Clone)]
struct LaneResize;

struct Ghost(String);

impl Render for Ghost {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        if self.0.is_empty() {
            return div().into_any_element();
        }
        div().px(px(10.)).py(px(6.)).rounded(px(8.)).bg(p.raised).shadow(p.pop_shadow()).text_size(px(13.)).text_color(p.fg).child(self.0.clone()).into_any_element()
    }
}

/// One card's data.
struct Card {
    root: PathBuf,
    project: String,
    path: PathBuf,
    name: String,
    branch: String,
    comment: String,
    status: Option<String>,
    pinned: bool,
    dirty: u32,
    focused_at: u64,
}

pub struct WorkspaceBoard {
    state: Entity<AppState>,
    data: Vec<JumpData>,
    board: Board,
    query: Entity<InputState>,
    prs: HashMap<PathBuf, HashMap<String, CardPr>>,
    settings: bool,
    /// A status being renamed in the settings: (id, field).
    rename: Option<(String, Entity<InputState>)>,
    /// A lane resize under way: (pointer x at start, width at start).
    resizing: Option<(f32, u32)>,
    focus: FocusHandle,
    _subs: Vec<Subscription>,
}

/// A lane colour name ([`ws_status::COLORS`]) as the palette colour's
/// name (the script reads `colors[name]`, so a theme change follows).
pub fn status_color(id: &str) -> &'static str {
    match id {
        "blue" => "t_blue",
        "teal" => "t_teal",
        "violet" => "t_violet",
        "orange" => "t_orange",
        "green" => "t_green",
        "red" => "t_red",
        "gray" => "fg4",
        "running" => "st_run",
        "waiting" => "st_wait",
        "done" => "st_done",
        _ => "fg3",
    }
}

/// A lane icon name ([`ws_status::ICONS`]) as a Lucide icon.
pub fn status_icon(id: &str) -> &'static str {
    match id {
        "ring" => "circle",
        "spinner" => "loader-circle",
        "dashed" => "circle-dashed",
        "ellipsis" => "circle-ellipsis",
        "pull-request" => "git-pull-request",
        "timer" => "timer",
        "flag" => "flag",
        "alert" => "circle-alert",
        "pause" => "circle-pause",
        "play" => "circle-play",
        "check" => "circle-check",
        "ban" => "ban",
        _ => "circle-dot",
    }
}

/// A status's label: defaults translated, custom ones as written.
pub fn status_text(s: &StatusDef) -> String {
    if s.is_default_label() { t(&format!("side.status_{}", s.id.replace('-', "_"))) } else { s.label.clone() }
}

impl WorkspaceBoard {
    pub fn new(state: Entity<AppState>, data: Vec<JumpData>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        register_natives(cx.entity().downgrade(), cx);
        let query = cx.new(|cx| InputState::new(window, cx).placeholder(t("board.search")));
        let sub = cx.subscribe(&query, |_, _, ev: &InputEvent, cx| {
            if matches!(ev, InputEvent::Change) {
                cx.notify();
            }
        });
        let obs = cx.observe(&state, |_, _, cx| cx.notify());
        let mut this = Self { state, data, board: Board::load(), query, prs: HashMap::new(), settings: false, rename: None, resizing: None, focus: cx.focus_handle(), _subs: vec![sub, obs] };
        this.load_prs(cx);
        this.load_data(cx);
        this
    }

    /// Read every open Git workspace's worktrees and details again, off the
    /// UI thread (the sidebar's copy may be a few seconds old).
    fn load_data(&mut self, cx: &mut Context<Self>) {
        let list: Vec<(PathBuf, String, cosmo_core::store::Store)> = self.state.read(cx).open_list().iter().filter(|w| w.ws.is_git()).map(|w| (w.root().to_path_buf(), w.ws.name(), w.ws.store.clone())).collect();
        let job = blocking(cx, move || list.into_iter().map(|(root, name, store)| JumpData { worktrees: cosmo_core::worktrees::with_status(&root), meta: worktree_meta::load(&store), name, root }).collect::<Vec<_>>());
        cx.spawn(async move |this, cx| {
            if let Some(data) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.data = data;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }

    /// Open pull requests of each project, off the UI thread (the cards' PR chips).
    fn load_prs(&mut self, cx: &mut Context<Self>) {
        let roots: Vec<PathBuf> = self.data.iter().map(|d| d.root.clone()).collect();
        let job = blocking(cx, move || roots.into_iter().map(|r| (r.clone(), cosmo_core::worktree_create::card_prs(&r))).collect::<HashMap<_, _>>());
        cx.spawn(async move |this, cx| {
            if let Some(prs) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.prs = prs;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn cards(&self, cx: &App) -> Vec<Card> {
        let wt_base = self.state.read(cx).config.worktree_base();
        let mut out = vec![];
        for d in &self.data {
            let base = cosmo_core::worktrees::repo_dir(&wt_base, &d.root);
            for wt in d.worktrees.iter().filter(|w| !w.prunable) {
                let m = d.meta.get(&wt.path);
                // Worktrees Cosmo did not create stay off the board until
                // shown, as in the sidebar (visible worktrees).
                let ours = wt.is_main || m.shown == Some(true) || (m.shown != Some(false) && (m.origin.is_some() || cosmo_core::git::inside(&wt.path, &base) || cosmo_core::git::inside(&wt.path, &d.root.join(".cosmo").join("worktrees"))));
                if !ours {
                    continue;
                }
                out.push(Card {
                    root: d.root.clone(),
                    project: d.name.clone(),
                    path: wt.path.clone(),
                    name: worktree_meta::display_name(&m, wt.branch.as_deref(), &wt.path),
                    branch: wt.branch.clone().unwrap_or_else(|| wt.head.chars().take(7).collect()),
                    comment: m.comment.lines().next().unwrap_or_default().to_string(),
                    status: m.status.clone(),
                    pinned: m.pinned,
                    dirty: wt.status.as_ref().map(|s| s.dirty).unwrap_or(0),
                    focused_at: m.focused_at,
                });
            }
        }
        // Order in a lane: pinned first, then the most recently used.
        out.sort_by(|a, b| b.pinned.cmp(&a.pinned).then(b.focused_at.cmp(&a.focused_at)).then(a.name.cmp(&b.name)));
        out
    }

    /// Set a worktree's status (a card dropped on a lane).
    fn set_status(&mut self, d: &CardDrag, status: String, cx: &mut Context<Self>) {
        let store = self.state.read(cx).open_list().iter().find(|w| cosmo_core::git::same_path(w.root(), &d.root)).map(|w| w.ws.store.clone());
        let Some(store) = store else { return };
        let s2 = status.clone();
        match worktree_meta::update(&store, &d.path, move |m| m.status = Some(s2)) {
            Ok(()) => {
                if let Some(data) = self.data.iter_mut().find(|x| x.root == d.root) {
                    data.meta = worktree_meta::load(&store);
                }
                self.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
            }
            Err(e) => self.state.update(cx, |s, cx| {
                s.toast(format!("{e:#}"), true);
                cx.notify();
            }),
        }
        cx.notify();
    }

    fn edit_board(&mut self, f: impl FnOnce(&mut Board), cx: &mut Context<Self>) {
        f(&mut self.board);
        self.board.statuses = ws_status::normalize(std::mem::take(&mut self.board.statuses));
        if let Err(e) = self.board.save() {
            self.state.update(cx, |s, cx| {
                s.toast(format!("{e:#}"), true);
                cx.notify();
            });
        }
        cx.notify();
    }

    fn start_rename(&mut self, s: &StatusDef, window: &mut Window, cx: &mut Context<Self>) {
        let label = status_text(s);
        let input = cx.new(|cx| InputState::new(window, cx).default_value(label));
        let id = s.id.clone();
        let sub = cx.subscribe_in(&input, window, move |this, input, ev: &InputEvent, window, cx| match ev {
            InputEvent::PressEnter { .. } | InputEvent::Blur => {
                if this.rename.as_ref().is_none_or(|(rid, _)| *rid != id) {
                    return;
                }
                let v = input.read(cx).value().to_string();
                let id = id.clone();
                this.rename = None;
                this.edit_board(|b| b.rename(&id, &v), cx);
                // The field is gone: the board keeps the keyboard (Escape).
                if !matches!(ev, InputEvent::Blur) {
                    window.focus(&this.focus, cx);
                }
            }
            _ => {}
        });
        input.update(cx, |s, cx| s.focus(window, cx));
        // Typing replaces the old name (the field is drawn by the next frame).
        cx.on_next_frame(window, |_, window, cx| window.dispatch_action(Box::new(gpui_kit::component::input::SelectAll), cx));
        self._subs.push(sub);
        self.rename = Some((s.id.clone(), input));
        cx.notify();
    }

    fn handle(&mut self, msg: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            Msg::Open { root, path } => {
                run_jump(Jump::Worktree(root, path), &self.state, cx);
                return cx.emit(BoardEvent::Close);
            }
            Msg::New => {
                cx.emit(BoardEvent::Close);
                return window.dispatch_action(Box::new(crate::NewWorktreeAction), cx);
            }
            Msg::Settings => {
                self.settings = !self.settings;
                self.rename = None;
                if !self.settings {
                    window.focus(&self.focus, cx);
                }
            }
            Msg::SettingsClose => {
                self.settings = false;
                self.rename = None;
                window.focus(&self.focus, cx);
            }
            Msg::Rename { id } => {
                if let Some(s) = self.board.statuses.iter().find(|s| s.id == id).cloned() {
                    self.start_rename(&s, window, cx);
                }
            }
            Msg::Icon { id } => self.edit_board(|b| b.cycle_icon(&id), cx),
            Msg::Color { id } => self.edit_board(|b| b.cycle_color(&id), cx),
            Msg::Shift { id, by } => self.edit_board(|b| b.shift(&id, by.signum()), cx),
            Msg::Remove { id } => self.edit_board(
                |b| {
                    b.remove(&id);
                },
                cx,
            ),
            Msg::Add => {
                let label = t("board.new_status");
                self.edit_board(
                    |b| {
                        b.add(&label);
                    },
                    cx,
                )
            }
            Msg::Reset => self.edit_board(|b| b.statuses = ws_status::defaults(), cx),
            Msg::Escape => {
                if self.settings {
                    self.settings = false;
                    self.rename = None;
                    window.focus(&self.focus, cx);
                } else {
                    return cx.emit(BoardEvent::Close);
                }
            }
            Msg::Close => return cx.emit(BoardEvent::Close),
        }
        cx.notify();
    }

    fn props(&self, cx: &App) -> Props {
        let query = self.query.read(cx).value().to_string();
        let filtering = !query.trim().is_empty();
        let cards = self.cards(cx);
        let statuses = self.board.statuses.clone();
        let total = cards.len();
        let mut matched = 0;
        let s = self.state.read(cx);
        let mut lanes = vec![];
        for st in &statuses {
            let in_lane: Vec<&Card> = cards.iter().filter(|c| ws_status::lane_of(c.status.as_deref(), &statuses).is_some_and(|l| l.id == st.id)).collect();
            let shown: Vec<&Card> = in_lane.iter().copied().filter(|c| !filtering || ws_status::matches(&query, &[&c.name, &c.branch, &c.comment, &c.project, &status_text(st)])).collect();
            matched += shown.len();
            let label = status_text(st);
            lanes.push(LaneProps {
                id: st.id.clone(),
                icon: status_icon(&st.icon),
                color: status_color(&st.color),
                count: if filtering { format!("{} / {}", shown.len(), in_lane.len()) } else { shown.len().to_string() },
                empty: if filtering && !in_lane.is_empty() { t("board.no_matches") } else { t("board.empty") },
                new_tip: tf("board.new_in", &[("status", &label)]),
                label,
                cards: shown
                    .into_iter()
                    .map(|c| {
                        let runs: Vec<Status> = s.open_list().iter().filter(|w| cosmo_core::git::same_path(w.root(), &c.root)).flat_map(|w| w.runs.iter().filter(|r| cosmo_core::git::same_path(&r.cwd, &c.path) || r.cwd.starts_with(&c.path)).map(Status::of_run).collect::<Vec<_>>()).collect();
                        let pr = self.prs.get(&c.root).and_then(|m| m.get(&c.branch)).map(|pr| PrProps { number: pr.number, draft: pr.draft, approved: pr.review == "APPROVED", changes: pr.review == "CHANGES_REQUESTED", failed: pr.failed });
                        CardProps {
                            root: c.root.display().to_string(),
                            path: c.path.display().to_string(),
                            name: c.name.clone(),
                            sub: if c.branch == c.name { c.project.clone() } else { format!("{} \u{b7} {}", c.project, c.branch) },
                            comment: c.comment.clone(),
                            pinned: c.pinned,
                            dirty: c.dirty > 0,
                            status: runs.iter().copied().max_by_key(|s| s.urgency()).map(crate::overlays::task_natives::status_name),
                            pr,
                        }
                    })
                    .collect(),
            });
        }
        Props {
            vw: 0.,
            vh: 0.,
            empty: self.data.is_empty(),
            filtering,
            matches: tf("board.matches", &[("n", &matched.to_string()), ("total", &total.to_string())]),
            lanes,
            settings: self.settings,
            statuses: statuses.iter().map(|st| StatusProps { id: st.id.clone(), label: status_text(st), icon: status_icon(&st.icon), color: status_color(&st.color), renaming: self.rename.as_ref().is_some_and(|(id, _)| *id == st.id) }).collect(),
        }
    }
}

/// What the board's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Open { root: PathBuf, path: PathBuf },
    New,
    Settings,
    SettingsClose,
    Rename { id: String },
    Icon { id: String },
    Color { id: String },
    Shift { id: String, by: i32 },
    Remove { id: String },
    Add,
    Reset,
    Escape,
    Close,
}

#[derive(Serialize)]
struct PrProps {
    number: u64,
    draft: bool,
    approved: bool,
    changes: bool,
    failed: usize,
}

#[derive(Serialize)]
struct CardProps {
    root: String,
    path: String,
    name: String,
    /// "project · branch" (the project alone when the name is the branch).
    sub: String,
    comment: String,
    pinned: bool,
    dirty: bool,
    /// Its sessions' most urgent status.
    status: Option<&'static str>,
    pr: Option<PrProps>,
}

#[derive(Serialize)]
struct LaneProps {
    id: String,
    label: String,
    icon: &'static str,
    /// A palette colour's name.
    color: &'static str,
    count: String,
    /// What an empty lane says.
    empty: String,
    new_tip: String,
    cards: Vec<CardProps>,
}

#[derive(Serialize)]
struct StatusProps {
    id: String,
    label: String,
    icon: &'static str,
    color: &'static str,
    renaming: bool,
}

#[derive(Serialize)]
struct Props {
    /// The window's size (the board fills most of it).
    vw: f32,
    vh: f32,
    /// No open Git workspace.
    empty: bool,
    filtering: bool,
    matches: String,
    lanes: Vec<LaneProps>,
    settings: bool,
    statuses: Vec<StatusProps>,
}

/// The board's natives: cards drag, lanes take drops and share one width
/// (read here, so a resize redraws without the script), lane edges resize.
fn register_natives(me: WeakEntity<WorkspaceBoard>, cx: &mut App) {
    crate::jsui::bridge::native(cx, "board_card", |p, children, _, _| {
        let drag = CardDrag { root: PathBuf::from(text(p, "root")), path: PathBuf::from(text(p, "path")), name: text(p, "name") };
        div()
            .id(SharedString::from(format!("card-drag-{}", text(p, "path"))))
            .w_full()
            .on_drag(drag, |d, _, _, cx| cx.new(|_| Ghost(d.name.clone())))
            .children(children)
            .into_any_element()
    });
    let m = me.clone();
    crate::jsui::bridge::native(cx, "board_lane", move |p, children, _, cx| {
        let width = m.upgrade().map(|b| b.read(cx).board.column_width).unwrap_or(ws_status::COLUMN_WIDTH_DEFAULT);
        let id = text(p, "status");
        let name = text(p, "color");
        let tint = crate::theme::named_colors(&pal(cx)).into_iter().find(|(k, _)| *k == name).map(|(_, c)| c).unwrap_or(pal(cx).fg3);
        let line = pal(cx).line;
        let m = m.clone();
        div()
            .id(SharedString::from(format!("lane-drop-{id}")))
            .w(px(width as f32))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .relative()
            .rounded(px(8.))
            .border_1()
            .border_t_2()
            .border_color(line)
            .bg(alpha(tint, 0.04))
            .drag_over::<CardDrag>(move |d, _, _, cx| d.bg(alpha(tint, 0.12)).border_color(pal(cx).accent))
            .on_drop(move |d: &CardDrag, _, cx| {
                let _ = m.update(cx, |this, cx| this.set_status(d, id.clone(), cx));
            })
            .children(children)
            .into_any_element()
    });
    let m = me.clone();
    crate::jsui::bridge::native(cx, "board_lanes", move |_, children, _, _| {
        let m = m.clone();
        div()
            .id("board-lanes-drag")
            .size_full()
            .on_drag_move(move |ev: &DragMoveEvent<LaneResize>, window, cx| {
                let _ = m.update(cx, |this, _| {
                    if let Some((x0, w0)) = this.resizing {
                        let w = (w0 as f32 + f32::from(ev.event.position.x) - x0).round().max(0.) as u32;
                        this.board.column_width = ws_status::clamp_width(w);
                    }
                });
                window.refresh();
            })
            .children(children)
            .into_any_element()
    });
    crate::jsui::bridge::native(cx, "board_resize", move |p, _, _, cx| {
        let li = num(p, "lane").unwrap_or(0.) as usize;
        let width = me.upgrade().map(|b| b.read(cx).board.column_width).unwrap_or(ws_status::COLUMN_WIDTH_DEFAULT);
        let (m1, m2) = (me.clone(), me.clone());
        crate::ui::hit(("board-resize", li))
            .absolute()
            .top_0()
            .right(px(-5.))
            .w(px(8.))
            .h(px(36.))
            .cursor_col_resize()
            .on_mouse_down(MouseButton::Left, move |ev: &MouseDownEvent, _, cx| {
                let _ = m1.update(cx, |this, _| this.resizing = Some((f32::from(ev.position.x), width)));
            })
            .on_drag(LaneResize, |_, _, _, cx| cx.new(|_| Ghost(String::new())))
            .on_click(move |ev: &ClickEvent, _, cx| {
                if ev.click_count() > 1 {
                    let _ = m2.update(cx, |this, cx| this.edit_board(|b| b.column_width = ws_status::COLUMN_WIDTH_DEFAULT, cx));
                }
            })
            .into_any_element()
    });
}

impl Render for WorkspaceBoard {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // A finished lane resize is saved once.
        if self.resizing.is_some() && !cx.has_active_drag() {
            self.resizing = None;
            let _ = self.board.save();
        }
        crate::overlays::task_natives::put("board-query", &self.query);
        crate::overlays::task_natives::put_focus("board", &self.focus);
        if let Some((_, input)) = &self.rename {
            crate::overlays::task_natives::put("board-rename", input);
        }
        let size = window.viewport_size();
        let mut props = self.props(cx);
        (props.vw, props.vh) = (f32::from(size.width).round(), f32::from(size.height).round());
        let me = cx.entity().downgrade();
        crate::jsui::surface("board", "board-surface").props(props).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("board: {e}")),
        })
    }
}
