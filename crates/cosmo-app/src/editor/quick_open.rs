//! Quick Open (Cmd/Ctrl+P): file search in the checkout, ranked by
//! recency plus the fuzzy score (`cosmo_core::files::rank_with_history`);
//! terms match across path segments; `path:line[:column]` opens at the
//! place. Rows lead with the file name and truncate the folder. Git-ignored
//! files come as a second pass after the tracked matches; a stale search is
//! dropped (a newer query wins).

use crate::i18n::t;
use crate::ui::blocking;
use cosmo_core::files;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
use serde::Serialize;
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
        crate::overlays::task_natives::register(cx);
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

/// What the script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Pick { ix: usize },
    /// The keyboard's row (Up / Down).
    Select { n: usize },
    Close,
}

#[derive(Serialize)]
struct Row {
    path: String,
    name: String,
    dir: String,
    /// Git-ignored (the second pass).
    ignored: bool,
}

#[derive(Serialize)]
struct Props {
    rows: Vec<Row>,
    selected: usize,
}

impl QuickOpenView {
    fn handle(&mut self, msg: Msg, cx: &mut Context<Self>) {
        match msg {
            Msg::Pick { ix } => self.pick(ix, cx),
            Msg::Select { n } => {
                self.selected = n.min(self.results.len().saturating_sub(1));
                cx.notify();
            }
            Msg::Close => cx.emit(QuickOpenEvent::Dismiss),
        }
    }

    fn props(&self) -> Props {
        let rows = self
            .results
            .iter()
            .map(|(path, ignored)| {
                let (dir, name) = match path.rsplit_once('/') {
                    Some((d, n)) => (d.to_string(), n.to_string()),
                    None => (String::new(), path.clone()),
                };
                Row { path: path.clone(), name, dir, ignored: *ignored }
            })
            .collect();
        Props { rows, selected: self.selected.min(self.results.len().saturating_sub(1)) }
    }
}

impl Render for QuickOpenView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put("quick-open", &self.input);
        let me = cx.entity().downgrade();
        let surface = crate::jsui::surface("quick_open", "quick-open-surface").props(self.props()).on("do", move |v, _, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("quick open: {e}")),
        });
        // A layer over the whole window (the script draws the scrim).
        let size = window.viewport_size();
        crate::ui::webview::note_cover();
        deferred(anchored().position(point(px(0.), px(0.))).child(div().w(size.width).h(size.height).child(surface))).with_priority(2)
    }
}
