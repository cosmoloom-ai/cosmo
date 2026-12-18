//! Search in files (Files › Search text): a query with match case,
//! whole word and regex toggles, include / exclude globs behind a
//! disclosure, an optional folder scope (Find in Folder), and the matches
//! grouped by file. A click opens the file at the match. Runs ripgrep when
//! it is installed, else Cosmo's walker (`cosmo_core::search`); typing
//! restarts the search and cancels the one in flight.

use crate::ui::{blocking, split_path, t, tf};
use cosmo_core::search::{self, Found, Options};
use gpui_kit::*;
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

pub enum SearchEvent {
    Open(String, u32, u32),
    Close,
}

impl EventEmitter<SearchEvent> for SearchPanel {}

pub struct SearchPanel {
    root: PathBuf,
    /// The query and the globs as typed (the script's fields report them).
    query: String,
    include: String,
    exclude: String,
    /// Set the query field's text again (a seed) when this moves on.
    query_rev: u64,
    /// Give the query field the keyboard when this moves on.
    focus_n: u64,
    case: bool,
    word: bool,
    regex: bool,
    filters: bool,
    /// Find in Folder: the folder searched (`""` = everything).
    scope: String,
    found: Found,
    /// Moves on whenever the results or their folds change (the script
    /// reads the rows again then).
    rows_rev: u64,
    error: Option<String>,
    running: bool,
    collapsed: HashSet<String>,
    cancel: Arc<AtomicBool>,
    generation: u64,
}

/// A closed panel stops its search (ripgrep, or the walker) instead of
/// letting it run to the end for nobody.
impl Drop for SearchPanel {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
    }
}

impl SearchPanel {
    pub fn new(root: PathBuf, _window: &mut Window, _cx: &mut Context<Self>) -> Self {
        Self {
            root,
            query: String::new(),
            include: String::new(),
            exclude: String::new(),
            query_rev: 0,
            focus_n: 0,
            case: false,
            word: false,
            regex: false,
            filters: false,
            scope: String::new(),
            found: Found::default(),
            rows_rev: 0,
            error: None,
            running: false,
            collapsed: HashSet::new(),
            cancel: Arc::new(AtomicBool::new(false)),
            generation: 0,
        }
    }

    /// Point the search at a folder (`""` = the whole checkout) and focus it,
    /// seeded with `seed` when given (the editor's selection).
    pub fn start(&mut self, scope: String, seed: Option<String>, _window: &mut Window, cx: &mut Context<Self>) {
        self.scope = scope;
        if let Some(s) = seed.filter(|s| !s.is_empty() && !s.contains('\n')) {
            self.query = s;
            self.query_rev += 1;
        }
        self.focus_n += 1;
        self.run(cx);
    }

    pub fn set_root(&mut self, root: PathBuf) {
        self.root = root;
    }

    fn options(&self) -> Options {
        Options { case_sensitive: self.case, whole_word: self.word, regex: self.regex, include: self.include.clone(), exclude: self.exclude.clone() }
    }

    /// Debounced while typing.
    fn run_soon(&mut self, cx: &mut Context<Self>) {
        self.generation += 1;
        let g = self.generation;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(250)).await;
            let _ = this.update(cx, |this, cx| {
                if this.generation == g {
                    this.run(cx);
                }
            });
        })
        .detach();
    }

    fn run(&mut self, cx: &mut Context<Self>) {
        self.cancel.store(true, Ordering::Relaxed);
        let cancel = Arc::new(AtomicBool::new(false));
        self.cancel = cancel.clone();
        self.generation += 1;
        let g = self.generation;
        let q = self.query.clone();
        if q.is_empty() {
            self.found = Found::default();
            self.rows_rev += 1;
            self.error = None;
            self.running = false;
            cx.notify();
            return;
        }
        let (root, scope, opts) = (self.root.clone(), self.scope.clone(), self.options());
        self.running = true;
        cx.notify();
        let job = blocking(cx, move || search::search(&root, &scope, &q, &opts, search::MAX_RESULTS, &cancel));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                if this.generation != g {
                    return;
                }
                this.running = false;
                match res {
                    Some(Ok(found)) => {
                        this.found = found;
                        this.error = None;
                    }
                    Some(Err(e)) => {
                        this.found = Found::default();
                        this.error = Some(e.to_string());
                    }
                    None => {}
                }
                this.rows_rev += 1;
                cx.notify();
            });
        })
        .detach();
    }

    fn toggle(&mut self, which: u8, cx: &mut Context<Self>) {
        match which {
            0 => self.case = !self.case,
            1 => self.word = !self.word,
            _ => self.regex = !self.regex,
        }
        self.run(cx);
    }

    /// The result rows as the script lists them: a file, then its matches
    /// (unless folded), the match cut into before / match / after.
    fn rows(&self) -> Vec<Row> {
        let mut out = Vec::new();
        for f in &self.found.files {
            let open = !self.collapsed.contains(&f.path);
            let (dir, name) = split_path(&f.path);
            out.push(Row::File { path: f.path.clone(), name, dir, n: f.matches.len(), open });
            if !open {
                continue;
            }
            for m in &f.matches {
                let text = &m.text;
                let lead = (text.len() - text.trim_start().len()).min(m.start);
                let (start, end) = (m.start.min(text.len()), m.end.min(text.len()));
                let col = text[..start].chars().count() as u32 + 1;
                out.push(Row::Match { path: f.path.clone(), line: m.line, col, pre: text[lead..start].to_string(), hit: text[start..end].to_string(), post: text[end..].to_string() });
            }
        }
        out
    }

    fn handle(&mut self, m: Msg, cx: &mut Context<Self>) {
        match m {
            Msg::Query { text } => {
                self.query = text;
                self.run_soon(cx);
            }
            Msg::Include { text } => {
                self.include = text;
                self.run_soon(cx);
            }
            Msg::Exclude { text } => {
                self.exclude = text;
                self.run_soon(cx);
            }
            Msg::Run => self.run(cx),
            Msg::Toggle { which } => self.toggle(which, cx),
            Msg::Filters => self.filters = !self.filters,
            Msg::AllFiles => {
                self.scope.clear();
                self.run(cx);
            }
            Msg::Fold { path } => {
                if !self.collapsed.remove(&path) {
                    self.collapsed.insert(path);
                }
                self.rows_rev += 1;
            }
            Msg::Open { path, line, col } => cx.emit(SearchEvent::Open(path, line, col)),
            Msg::Close => cx.emit(SearchEvent::Close),
        }
        cx.notify();
    }

    fn props(&self, cx: &App) -> Props {
        let status = if let Some(e) = &self.error {
            Some(Status { error: true, text: e.clone() })
        } else if self.running {
            Some(Status { error: false, text: t("search.searching") })
        } else if !self.query.is_empty() {
            let n = self.found.total.to_string();
            let f = self.found.files.len().to_string();
            let key = match (self.found.total, self.found.files.len()) {
                (1, 1) => "search.count_one_one",
                (_, 1) => "search.count_one",
                _ => "search.count",
            };
            let mut s = tf(key, &[("n", &n), ("files", &f)]);
            if self.found.truncated {
                s.push_str(" \u{b7} ");
                s.push_str(&t("search.truncated"));
            }
            Some(Status { error: false, text: s })
        } else {
            None
        };
        let _ = cx;
        Props {
            owner: 0,
            query: self.query.clone(),
            query_rev: self.query_rev,
            focus_n: self.focus_n,
            case: self.case,
            word: self.word,
            regex: self.regex,
            filters: self.filters,
            scope: (!self.scope.is_empty()).then(|| tf("search.in_folder", &[("folder", &self.scope)])),
            status,
            rows_rev: self.rows_rev,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Row {
    File { path: String, name: String, dir: String, n: usize, open: bool },
    Match { path: String, line: u32, col: u32, pre: String, hit: String, post: String },
}

#[derive(Serialize)]
struct Status {
    error: bool,
    text: String,
}

#[derive(Serialize)]
struct Props {
    owner: u64,
    query: String,
    query_rev: u64,
    focus_n: u64,
    case: bool,
    word: bool,
    regex: bool,
    filters: bool,
    scope: Option<String>,
    status: Option<Status>,
    rows_rev: u64,
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Query { text: String },
    Include { text: String },
    Exclude { text: String },
    Run,
    Toggle { which: u8 },
    Filters,
    AllFiles,
    Fold { path: String },
    Open { path: String, line: u32, col: u32 },
    Close,
}

thread_local! {
    static PANELS: std::cell::RefCell<std::collections::HashMap<u64, WeakEntity<SearchPanel>>> = std::cell::RefCell::new(std::collections::HashMap::new());
}

#[derive(serde::Deserialize)]
struct RowsArg {
    owner: u64,
}

struct Registered;
impl Global for Registered {}

/// `search.rows` ({ owner }): a panel's result rows (asked again when
/// `rows_rev` moves on, so a long list is not copied every frame).
fn register(cx: &mut App) {
    if cx.has_global::<Registered>() {
        return;
    }
    cx.set_global(Registered);
    crate::jsui::bridge::query(cx, "search.rows", |a: RowsArg, cx| PANELS.with(|m| m.borrow().get(&a.owner).and_then(|w| w.upgrade())).map(|p| p.read(cx).rows()).unwrap_or_default());
}

impl Render for SearchPanel {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        register(cx);
        let owner = cx.entity_id().as_u64();
        PANELS.with(|m| {
            let mut m = m.borrow_mut();
            m.retain(|_, w| w.upgrade().is_some());
            m.insert(owner, cx.entity().downgrade());
        });
        let mut props = self.props(cx);
        props.owner = owner;
        let me = cx.entity().downgrade();
        crate::jsui::surface("file_search", SharedString::from(format!("file-search-{owner}"))).props(props).on("do", move |v, _, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("search: {e}")),
        })
    }
}
