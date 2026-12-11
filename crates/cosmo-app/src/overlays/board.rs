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

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::palette::{Jump, JumpData, run_jump};
use crate::state::AppState;
use crate::theme::{alpha, pal};
use crate::ui::*;
use cosmo_core::workspace_status::{self as ws_status, Board, StatusDef};
use cosmo_core::worktree_create::CardPr;
use cosmo_core::worktree_meta;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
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

/// A lane colour name ([`ws_status::COLORS`]) as a palette colour.
pub fn status_color(id: &str, cx: &App) -> Hsla {
    let p = pal(cx);
    match id {
        "blue" => p.t_blue,
        "teal" => p.t_teal,
        "violet" => p.t_violet,
        "orange" => p.t_orange,
        "green" => p.t_green,
        "red" => p.t_red,
        "gray" => p.fg4,
        "running" => p.st_run,
        "waiting" => p.st_wait,
        "done" => p.st_done,
        _ => p.fg3,
    }
}

/// A lane icon name ([`ws_status::ICONS`]) as an icon.
pub fn status_icon(id: &str) -> IconName {
    match id {
        "ring" => IconName::Circle,
        "spinner" => IconName::LoaderCircle,
        "dashed" => IconName::CircleDashed,
        "ellipsis" => IconName::CircleEllipsis,
        "pull-request" => IconName::GitPullRequest,
        "timer" => IconName::Timer,
        "flag" => IconName::Flag,
        "alert" => IconName::CircleAlert,
        "pause" => IconName::CirclePause,
        "play" => IconName::CirclePlay,
        "check" => IconName::CircleCheck,
        "ban" => IconName::Ban,
        _ => IconName::CircleDot,
    }
}

/// A status's label: defaults translated, custom ones as written.
pub fn status_text(s: &StatusDef) -> String {
    if s.is_default_label() { t(&format!("side.status_{}", s.id.replace('-', "_"))) } else { s.label.clone() }
}

impl WorkspaceBoard {
    pub fn new(state: Entity<AppState>, data: Vec<JumpData>, window: &mut Window, cx: &mut Context<Self>) -> Self {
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
        let sub = cx.subscribe(&input, move |this, input, ev: &InputEvent, cx| match ev {
            InputEvent::PressEnter { .. } | InputEvent::Blur => {
                let v = input.read(cx).value().to_string();
                let id = id.clone();
                this.rename = None;
                this.edit_board(|b| b.rename(&id, &v), cx);
            }
            _ => {}
        });
        input.update(cx, |s, cx| s.focus(window, cx));
        self._subs.push(sub);
        self.rename = Some((s.id.clone(), input));
        cx.notify();
    }

    fn card_view(&self, i: usize, c: &Card, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let s = self.state.read(cx);
        let runs: Vec<Status> = s.open_list().iter().filter(|w| cosmo_core::git::same_path(w.root(), &c.root)).flat_map(|w| w.runs.iter().filter(|r| cosmo_core::git::same_path(&r.cwd, &c.path) || r.cwd.starts_with(&c.path)).map(Status::of_run).collect::<Vec<_>>()).collect();
        let agg = runs.iter().copied().max_by_key(|s| s.urgency());
        let pr = self.prs.get(&c.root).and_then(|m| m.get(&c.branch)).cloned();
        let drag = CardDrag { root: c.root.clone(), path: c.path.clone(), name: c.name.clone() };
        let (root, path) = (c.root.clone(), c.path.clone());
        let state = self.state.clone();
        hit(("board-card", i))
            .p(px(10.))
            .gap(px(4.))
            .flex()
            .flex_col()
            .rounded(px(8.))
            .bg(p.card)
            .border_1()
            .border_color(p.card_line)
            .cursor_pointer()
            .hover(|d| d.border_color(p.line_strong))
            .on_drag(drag, |d, _, _, cx| cx.new(|_| Ghost(d.name.clone())))
            .on_click(cx.listener(move |_, _, _, cx| {
                run_jump(Jump::Worktree(root.clone(), path.clone()), &state, cx);
                cx.emit(BoardEvent::Close);
            }))
            .child(
                row()
                    .gap(px(6.))
                    .child(ico(IconName::GitBranch, 13., p.fg3))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(c.name.clone()))
                    .when(c.pinned, |d| d.child(ico(IconName::Pin, 11., p.fg3)))
                    .when(c.dirty > 0, |d| d.child(dot(p.fg3, 6.)))
                    .when_some(agg, |d, s| d.child(status_dot(s, cx))),
            )
            .child(div().text_size(px(11.)).text_color(p.fg3).truncate().child(if c.branch == c.name { c.project.clone() } else { format!("{} \u{b7} {}", c.project, c.branch) }))
            .when(!c.comment.is_empty(), |d| d.child(div().text_size(px(12.)).text_color(p.fg2).truncate().child(c.comment.clone())))
            .when_some(pr, |d, pr| {
                d.child(
                    row()
                        .gap(px(6.))
                        .text_size(px(11.))
                        .text_color(p.fg3)
                        .child(ico(IconName::GitPullRequest, 11., if pr.draft { p.fg4 } else { p.st_done }))
                        .child(format!("#{}", pr.number))
                        .when(pr.review == "APPROVED", |d| d.child(div().text_color(p.st_done).child(t("side.pr_approved"))))
                        .when(pr.review == "CHANGES_REQUESTED", |d| d.child(div().text_color(p.st_err).child(t("side.pr_changes"))))
                        .when(pr.failed > 0, |d| d.child(row().gap(px(2.)).px(px(4.)).rounded(px(6.)).bg(alpha(p.st_err, 0.15)).text_color(p.st_err).child(ico(IconName::X, 9., p.st_err)).child(pr.failed.to_string()))),
                )
            })
            .into_any_element()
    }

    fn lane_view(&self, li: usize, s: &StatusDef, cards: &[&Card], total: usize, filtering: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let color = status_color(&s.color, cx);
        let width = self.board.column_width;
        let id = s.id.clone();
        let label = status_text(s);
        let count = if filtering { format!("{} / {total}", cards.len()) } else { cards.len().to_string() };
        let mut list = col().gap(px(6.));
        if cards.is_empty() {
            list = list.child(div().h(px(64.)).rounded(px(6.)).border_1().border_dashed().border_color(p.line).flex().items_center().justify_center().text_size(px(11.)).text_color(p.fg3).child(if filtering && total > 0 { t("board.no_matches") } else { t("board.empty") }));
        }
        for (i, c) in cards.iter().enumerate() {
            list = list.child(self.card_view(li * 10_000 + i, c, cx));
        }
        let new_tip = tf("board.new_in", &[("status", &label)]);
        col()
            .id(("board-lane", li))
            .w(px(width as f32))
            .h_full()
            .flex_none()
            .relative()
            .rounded(px(8.))
            .border_1()
            .border_t_2()
            .border_color(p.line)
            .bg(alpha(color, 0.04))
            .drag_over::<CardDrag>(move |d, _, _, cx| d.bg(alpha(color, 0.12)).border_color(pal(cx).accent))
            .on_drop(cx.listener(move |this, d: &CardDrag, _, cx| this.set_status(d, id.clone(), cx)))
            .child(
                row()
                    .h(px(36.))
                    .flex_none()
                    .pl(px(12.))
                    .pr(px(8.))
                    .gap(px(6.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(ico(status_icon(&s.icon), 14., color))
                    .child(div().min_w_0().truncate().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(label))
                    .child(div().px(px(6.)).rounded(px(8.)).bg(p.bg_sunk).text_size(px(10.)).text_color(p.fg3).child(count))
                    .child(div().flex_1())
                    .child(icon_button_sized(("board-new", li), IconName::Plus, new_tip, 24., 13., cx).on_click(cx.listener(|_, _, window, cx| {
                        cx.emit(BoardEvent::Close);
                        window.dispatch_action(Box::new(crate::NewWorktreeAction), cx);
                    }))),
            )
            .child(div().id(("board-lane-scroll", li)).flex_1().min_h_0().overflow_y_scrollbar().p(px(6.)).child(list))
            // Column resize handle (all lanes share one width).
            .child(
                div()
                    .id(("board-resize", li))
                    .absolute()
                    .top_0()
                    .right(px(-5.))
                    .w(px(8.))
                    .h(px(36.))
                    .cursor_col_resize()
                    .on_mouse_down(MouseButton::Left, cx.listener(move |this, ev: &MouseDownEvent, _, _| this.resizing = Some((f32::from(ev.position.x), width))))
                    .on_drag(LaneResize, |_, _, _, cx| cx.new(|_| Ghost(String::new())))
                    .on_click(cx.listener(|this, ev: &ClickEvent, _, cx| {
                        if ev.click_count() > 1 {
                            this.edit_board(|b| b.column_width = ws_status::COLUMN_WIDTH_DEFAULT, cx);
                        }
                    })),
            )
            .into_any_element()
    }

    /// Board settings: the statuses (rename, colour, icon, order, remove) and Add status.
    fn settings_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let n = self.board.statuses.len();
        let mut items: Vec<AnyElement> = vec![menu_label(t("board.statuses"), cx)];
        for (i, s) in self.board.statuses.iter().enumerate() {
            let color = status_color(&s.color, cx);
            let (id1, id2, id3, id4, id5) = (s.id.clone(), s.id.clone(), s.id.clone(), s.id.clone(), s.id.clone());
            let s2 = s.clone();
            let name: AnyElement = match &self.rename {
                Some((rid, input)) if *rid == s.id => div().flex_1().child(text_field(input, true, cx).h(px(26.))).into_any_element(),
                _ => hit(("bs-name", i))
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .cursor_text()
                    .text_size(px(12.))
                    .text_color(p.fg)
                    .child(status_text(s))
                    .on_click(cx.listener(move |this, _, window, cx| this.start_rename(&s2, window, cx)))
                    .into_any_element(),
            };
            items.push(
                row()
                    .h(px(32.))
                    .px(px(6.))
                    .gap(px(4.))
                    .child(icon_button_sized(("bs-icon", i), status_icon(&s.icon), t("board.change_icon"), 24., 13., cx).text_color(color).on_click(cx.listener(move |this, _, _, cx| this.edit_board(|b| b.cycle_icon(&id1), cx))))
                    .child(hit(("bs-color", i)).size(px(14.)).flex_none().rounded_full().bg(color).cursor_pointer().on_click(cx.listener(move |this, _, _, cx| this.edit_board(|b| b.cycle_color(&id2), cx))))
                    .child(name)
                    .child(icon_button_sized(("bs-left", i), IconName::ArrowLeft, t("board.move_left"), 22., 12., cx).when(i == 0, |d| d.opacity(0.3)).on_click(cx.listener(move |this, _, _, cx| this.edit_board(|b| b.shift(&id3, -1), cx))))
                    .child(icon_button_sized(("bs-right", i), IconName::ArrowRight, t("board.move_right"), 22., 12., cx).when(i + 1 == n, |d| d.opacity(0.3)).on_click(cx.listener(move |this, _, _, cx| this.edit_board(|b| b.shift(&id4, 1), cx))))
                    .child(icon_button_sized(("bs-remove", i), IconName::Trash, t("board.remove_status"), 22., 12., cx).when(n <= 1, |d| d.opacity(0.3)).on_click(cx.listener(move |this, _, _, cx| {
                        let id = id5.clone();
                        this.edit_board(|b| {
                            b.remove(&id);
                        }, cx);
                    })))
                    .into_any_element(),
            );
        }
        items.push(menu_sep(cx));
        items.push(
            menu_row("bs-add", Some(ico(IconName::Plus, 14., p.fg3).into_any_element()), t("board.add_status"), None, false, cx)
                .on_click(cx.listener(|this, _, _, cx| {
                    let label = t("board.new_status");
                    this.edit_board(|b| {
                        b.add(&label);
                    }, cx)
                }))
                .into_any_element(),
        );
        items.push(
            menu_row("bs-reset", Some(ico(IconName::RotateCcw, 14., p.fg3).into_any_element()), t("board.reset_statuses"), None, false, cx)
                .on_click(cx.listener(|this, _, _, cx| this.edit_board(|b| b.statuses = ws_status::defaults(), cx)))
                .into_any_element(),
        );
        div()
            .absolute()
            .top(px(44.))
            .right(px(48.))
            .child(menu_w(
                items,
                320.,
                cx.listener(|this, _, _, cx| {
                    this.settings = false;
                    this.rename = None;
                    cx.notify();
                }),
                cx,
            ))
            .into_any_element()
    }
}

impl Render for WorkspaceBoard {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // A finished lane resize is saved once.
        if self.resizing.is_some() && !cx.has_active_drag() {
            self.resizing = None;
            let _ = self.board.save();
        }
        let p = pal(cx);
        let size = window.viewport_size();
        let query = self.query.read(cx).value().to_string();
        let filtering = !query.trim().is_empty();
        let cards = self.cards(cx);
        let statuses = self.board.statuses.clone();
        let total = cards.len();
        let mut matched = 0;
        let mut lanes: Vec<AnyElement> = vec![];
        for (li, s) in statuses.iter().enumerate() {
            let in_lane: Vec<&Card> = cards.iter().filter(|c| ws_status::lane_of(c.status.as_deref(), &statuses).is_some_and(|l| l.id == s.id)).collect();
            let shown: Vec<&Card> = in_lane.iter().copied().filter(|c| !filtering || ws_status::matches(&query, &[&c.name, &c.branch, &c.comment, &c.project, &status_text(s)])).collect();
            matched += shown.len();
            lanes.push(self.lane_view(li, s, &shown, in_lane.len(), filtering, cx));
        }
        let focused = is_focused(&self.query, window, cx);
        let header = row()
            .h(px(52.))
            .flex_none()
            .pl(px(20.))
            .pr(px(12.))
            .gap(px(12.))
            .border_b_1()
            .border_color(p.line)
            .child(ico(IconName::SquareKanban, 16., p.accent_text))
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("board.title")))
            .child(div().w(px(280.)).child(text_field(&self.query, focused, cx).h(px(30.))))
            .when(filtering, |d| d.child(div().text_size(px(12.)).text_color(p.fg3).child(tf("board.matches", &[("n", &matched.to_string()), ("total", &total.to_string())]))))
            .child(div().flex_1())
            .child(icon_button_sized("board-settings", IconName::Settings, t("board.settings"), 28., 14., cx).when(self.settings, |d| d.bg(p.hover)).on_click(cx.listener(|this, _, _, cx| {
                this.settings = !this.settings;
                cx.notify();
            })))
            .child(icon_button_sized("board-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(BoardEvent::Close))));
        let body: AnyElement = if self.data.is_empty() {
            div().flex_1().child(empty(IconName::SquareKanban, t("board.no_projects"), t("board.no_projects_hint"), cx)).into_any_element()
        } else {
            div()
                .id("board-lanes")
                .flex_1()
                .min_h_0()
                .overflow_x_scroll()
                .p(px(12.))
                .child(row().h_full().items_start().gap(px(10.)).children(lanes))
                .on_drag_move(cx.listener(|this, ev: &DragMoveEvent<LaneResize>, _, cx| {
                    if let Some((x0, w0)) = this.resizing {
                        let w = (w0 as f32 + f32::from(ev.event.position.x) - x0).round().max(0.) as u32;
                        this.board.column_width = ws_status::clamp_width(w);
                        cx.notify();
                    }
                }))
                .into_any_element()
        };
        modal(cx)
            .id("workspace-board")
            .relative()
            .w((size.width - px(64.)).max(px(640.)))
            .h((size.height - px(150.)).max(px(400.)))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    if this.settings {
                        this.settings = false;
                        cx.notify();
                    } else {
                        cx.emit(BoardEvent::Close);
                    }
                }
            }))
            .child(header)
            .child(body)
            .when(self.settings, |d| d.child(self.settings_menu(cx)))
    }
}
