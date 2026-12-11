//! Quick Open (Cmd/Ctrl+P): file search in the checkout, ranked by
//! recency plus the fuzzy score (`cosmo_core::files::rank_with_history`);
//! terms match across path segments; `path:line[:column]` opens at the
//! place. Rows lead with the file name and truncate the folder. Git-ignored
//! files come as a second pass after the tracked matches; a stale search is
//! dropped (a newer query wins).

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::files;
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;
use std::path::PathBuf;
use std::sync::Arc;

pub enum QuickOpenEvent {
    /// Open a file (relative path) at an optional line and column.
    Open(String, Option<u32>, Option<u32>),
    Dismiss,
}

impl EventEmitter<QuickOpenEvent> for QuickOpenView {}

pub struct QuickOpenView {
    input: Entity<InputState>,
    files: Arc<Vec<String>>,
    ignored: Arc<Vec<String>>,
    history: Vec<String>,
    results: Vec<(String, bool)>,
    selected: usize,
    /// The query the results belong to (a newer one makes older work stale).
    query_gen: u64,
    _subs: Vec<Subscription>,
}

impl QuickOpenView {
    pub fn new(root: PathBuf, files: Arc<Vec<String>>, history: Vec<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(t("quick_open.placeholder")));
        let subs = vec![cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::Change => this.refresh(cx),
            InputEvent::PressEnter { .. } => this.pick(this.selected, cx),
            _ => {}
        })];
        let mut this = Self { input, files: files.clone(), ignored: Arc::new(vec![]), history, results: vec![], selected: 0, query_gen: 0, _subs: subs };
        this.refresh(cx);
        // The ignored files, listed in the background for the second pass.
        let job = blocking(cx, move || {
            let shown: std::collections::HashSet<String> = files.iter().cloned().collect();
            files::list_ignored(&root, &shown, files::LIST_LIMIT)
        });
        cx.spawn(async move |this, cx| {
            if let Some(ignored) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.ignored = Arc::new(ignored);
                    this.refresh(cx);
                });
            }
        })
        .detach();
        this
    }

    pub fn input_focus(&self, cx: &App) -> FocusHandle {
        self.input.read(cx).focus_handle(cx)
    }

    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.query_gen += 1;
        let gen_now = self.query_gen;
        let q = self.input.read(cx).value().to_string();
        let target = files::parse_target(&q);
        let (files, ignored, history) = (self.files.clone(), self.ignored.clone(), self.history.clone());
        let job = blocking(cx, move || {
            let mut out: Vec<(String, bool)> = files::rank_with_history(&target.path, &files, &history, files::QUICK_OPEN_LIMIT).into_iter().map(|f| (f, false)).collect();
            if out.len() < files::QUICK_OPEN_LIMIT && !target.path.is_empty() {
                let rest = files::rank(&target.path, &ignored, files::QUICK_OPEN_LIMIT - out.len());
                out.extend(rest.into_iter().map(|f| (f, true)));
            }
            out
        });
        cx.spawn(async move |this, cx| {
            if let Some(results) = job.await {
                let _ = this.update(cx, |this, cx| {
                    // A newer query is on its way: these results are stale.
                    if this.query_gen != gen_now {
                        return;
                    }
                    this.results = results;
                    this.selected = 0;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn pick(&mut self, ix: usize, cx: &mut Context<Self>) {
        let q = self.input.read(cx).value().to_string();
        let target = files::parse_target(&q);
        if let Some((path, _)) = self.results.get(ix) {
            cx.emit(QuickOpenEvent::Open(path.clone(), target.line, target.column));
        }
    }
}

impl Render for QuickOpenView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let selected = self.selected.min(self.results.len().saturating_sub(1));
        let mut list = col().py(px(4.));
        let mut shown_ignored = false;
        for (ix, (path, ignored)) in self.results.iter().enumerate() {
            if *ignored && !shown_ignored {
                shown_ignored = true;
                list = list.child(div().px(px(20.)).pt(px(10.)).pb(px(4.)).child(section_label(t("quick_open.ignored"), cx)));
            }
            let (dir, name) = match path.rsplit_once('/') {
                Some((d, n)) => (d.to_string(), n.to_string()),
                None => (String::new(), path.clone()),
            };
            let sel = ix == selected;
            list = list.child(
                div()
                    .id(("qo", ix))
                    .h(px(32.))
                    .mx(px(8.))
                    .px(px(12.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(10.))
                    .rounded(px(8.))
                    .cursor_pointer()
                    .whitespace_nowrap()
                    .when(sel, |d| d.bg(p.sel))
                    .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                    .child(ico(IconName::File, 14., if *ignored { p.fg4 } else { p.fg3 }))
                    .child(div().flex_none().text_size(px(13.)).text_color(if *ignored { p.fg3 } else { p.fg }).child(name))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(p.fg3).child(dir))
                    .tooltip({
                        let path = path.clone();
                        move |window, cx| gpui_kit::component::tooltip::Tooltip::new(path.clone()).build(window, cx)
                    })
                    .on_click(cx.listener(move |this, _, _, cx| this.pick(ix, cx))),
            );
        }
        if self.results.is_empty() {
            list = list.child(div().px(px(20.)).py(px(16.)).text_size(px(13.)).text_color(p.fg3).child(t("quick_open.none")));
        }
        let size = window.viewport_size();
        crate::ui::webview::note_cover();
        deferred(
            anchored().position(point(px(0.), px(0.))).child(crate::ui::motion::fade_in(
                div()
                    .w(size.width)
                    .h(size.height)
                    .bg(p.scrim)
                    .flex()
                    .flex_col()
                    .items_center()
                    .occlude()
                    .child(div().id("qo-scrim").absolute().inset_0().on_click(cx.listener(|_, _, _, cx| cx.emit(QuickOpenEvent::Dismiss))))
                    .child(crate::ui::motion::enter(
                        modal(cx)
                            .id("quick-open")
                            .mt(px(96.))
                            .w(px(640.))
                            .max_h(px(520.))
                            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| match ev.keystroke.key.as_str() {
                                "escape" => cx.emit(QuickOpenEvent::Dismiss),
                                "down" => {
                                    this.selected = (this.selected + 1).min(this.results.len().saturating_sub(1));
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
                                    .h(px(52.))
                                    .flex_none()
                                    .px(px(16.))
                                    .gap(px(12.))
                                    .border_b_1()
                                    .border_color(p.line)
                                    .child(ico(IconName::Search, 16., p.fg3))
                                    .child(div().flex_1().child(Input::new(&self.input).appearance(false).large()))
                                    .child(kbd("Esc", cx)),
                            )
                            .child(div().id("qo-list").flex_1().min_h_0().overflow_y_scrollbar().child(list)),
                        "quick-open-in",
                        0.,
                        -6.,
                        crate::ui::motion::BASE,
                    )),
                "quick-open-scrim-in",
                crate::ui::motion::QUICK,
            )),
        )
        .with_priority(2)
    }
}
