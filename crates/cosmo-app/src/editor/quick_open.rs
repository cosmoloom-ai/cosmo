//! Quick Open (Cmd/Ctrl+P): file search in the checkout, ranked by
//! recency plus the fuzzy score (`cosmo_core::files::rank_with_history`);
//! terms match across path segments; `path:line[:column]` opens at the
//! place. Rows lead with the file name and truncate the folder. Git-ignored
//! files come as a second pass after the tracked matches; a stale search is
//! dropped (a newer query wins).

use crate::ui::blocking;
use cosmo_core::files;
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
    root: PathBuf,
    /// The query as typed (the script's field reports it).
    query: String,
    /// What the app focuses when it opens (the field takes over).
    focus: FocusHandle,
    files: Arc<Vec<String>>,
    ignored: Arc<Vec<String>>,
    history: Vec<String>,
    results: Vec<(String, bool)>,
    selected: usize,
    /// The query the results belong to (a newer one makes older work stale).
    query_gen: u64,
}

impl QuickOpenView {
    pub fn new(root: PathBuf, files: Arc<Vec<String>>, history: Vec<String>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let mut this = Self { root, query: String::new(), focus: cx.focus_handle(), files, ignored: Arc::new(vec![]), history, results: vec![], selected: 0, query_gen: 0 };
        this.refresh(cx);
        this.list_ignored(cx);
        this
    }

    /// The checkout's files arrived (Quick Open was opened before the Code
    /// place had listed them): the list follows.
    pub fn set_files(&mut self, files: Arc<Vec<String>>, cx: &mut Context<Self>) {
        if Arc::ptr_eq(&files, &self.files) {
            return;
        }
        self.files = files;
        self.refresh(cx);
        self.list_ignored(cx);
    }

    /// The ignored files, listed in the background for the second pass.
    fn list_ignored(&mut self, cx: &mut Context<Self>) {
        let (root, files) = (self.root.clone(), self.files.clone());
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
    }

    pub fn input_focus(&self, cx: &App) -> FocusHandle {
        let _ = cx;
        self.focus.clone()
    }

    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.query_gen += 1;
        let gen_now = self.query_gen;
        let q = self.query.clone();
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
        let q = self.query.clone();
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
    Query { text: String },
    /// Enter in the query: the keyboard's row.
    Enter,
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
            Msg::Query { text } => {
                self.query = text;
                self.refresh(cx);
            }
            Msg::Enter => self.pick(self.selected, cx),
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
        crate::overlays::task_natives::put_focus("quick-open", &self.focus);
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
