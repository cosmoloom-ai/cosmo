//! Search in files (Files › Search text): a query with match case,
//! whole word and regex toggles, include / exclude globs behind a
//! disclosure, an optional folder scope (Find in Folder), and the matches
//! grouped by file. A click opens the file at the match. Runs ripgrep when
//! it is installed, else Cosmo's walker (`cosmo_core::search`); typing
//! restarts the search and cancels the one in flight.

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::search::{self, Found, Options};
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;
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
    query: Entity<InputState>,
    include: Entity<InputState>,
    exclude: Entity<InputState>,
    case: bool,
    word: bool,
    regex: bool,
    filters: bool,
    /// Find in Folder: the folder searched (`""` = everything).
    scope: String,
    found: Found,
    error: Option<String>,
    running: bool,
    collapsed: HashSet<String>,
    cancel: Arc<AtomicBool>,
    generation: u64,
    _subs: Vec<Subscription>,
}

impl SearchPanel {
    pub fn new(root: PathBuf, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let query = cx.new(|cx| InputState::new(window, cx).placeholder(t("search.placeholder")));
        let include = cx.new(|cx| InputState::new(window, cx).placeholder(t("search.include")));
        let exclude = cx.new(|cx| InputState::new(window, cx).placeholder(t("search.exclude")));
        let mut subs = vec![];
        for input in [&query, &include, &exclude] {
            subs.push(cx.subscribe_in(input, window, |this, _, ev: &InputEvent, _, cx| match ev {
                InputEvent::Change => this.run_soon(cx),
                InputEvent::PressEnter { .. } => this.run(cx),
                _ => {}
            }));
        }
        Self { root, query, include, exclude, case: false, word: false, regex: false, filters: false, scope: String::new(), found: Found::default(), error: None, running: false, collapsed: HashSet::new(), cancel: Arc::new(AtomicBool::new(false)), generation: 0, _subs: subs }
    }

    /// Point the search at a folder (`""` = the whole checkout) and focus it,
    /// seeded with `seed` when given (the editor's selection).
    pub fn start(&mut self, scope: String, seed: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.scope = scope;
        if let Some(s) = seed.filter(|s| !s.is_empty() && !s.contains('\n')) {
            self.query.update(cx, |q, cx| q.set_value(s, window, cx));
        }
        let h = self.query.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        self.run(cx);
    }

    pub fn set_root(&mut self, root: PathBuf) {
        self.root = root;
    }

    fn options(&self, cx: &App) -> Options {
        Options { case_sensitive: self.case, whole_word: self.word, regex: self.regex, include: self.include.read(cx).value().to_string(), exclude: self.exclude.read(cx).value().to_string() }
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
        let q = self.query.read(cx).value().to_string();
        if q.is_empty() {
            self.found = Found::default();
            self.error = None;
            self.running = false;
            cx.notify();
            return;
        }
        let (root, scope, opts) = (self.root.clone(), self.scope.clone(), self.options(cx));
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

    fn toggle_button(&self, id: &'static str, label: &'static str, tip: String, on: bool, which: u8, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        div()
            .id(id)
            .h(px(22.))
            .min_w(px(22.))
            .px(px(4.))
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(4.))
            .cursor_pointer()
            .font_family(crate::fonts::MONO)
            .text_size(px(11.))
            .when(on, |d| d.bg(p.accent_soft).text_color(p.accent_text))
            .when(!on, |d| d.text_color(p.fg3).hover(|s| s.bg(p.hover)))
            .child(label)
            .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
            .on_click(cx.listener(move |this, _, _, cx| this.toggle(which, cx)))
            .into_any_element()
    }

    fn input_box(&self, state: &Entity<InputState>, window: &Window, cx: &App) -> Div {
        let p = pal(cx);
        let focused = state.read(cx).focus_handle(cx).is_focused(window);
        row()
            .h(px(28.))
            .px(px(4.))
            .rounded(px(6.))
            .bg(if p.dark { p.bg_sunk } else { p.sheet })
            .shadow(if focused { p.focus_ring() } else { p.ring(p.line_strong) })
            .child(div().flex_1().min_w_0().child(Input::new(state).appearance(false).small()))
    }
}

impl Render for SearchPanel {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let head = row()
            .h(px(36.))
            .flex_none()
            .px(px(10.))
            .gap(px(6.))
            .child(div().flex_1().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg2).child(t("search.title")))
            .child(icon_button_sized("se-filters", IconName::Ellipsis, t("search.filters"), 24., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                this.filters = !this.filters;
                cx.notify();
            })))
            .child(icon_button_sized("se-close", IconName::Close, t("search.back"), 24., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(SearchEvent::Close))));
        let toggles = row()
            .gap(px(2.))
            .child(self.toggle_button("se-case", "Aa", t("search.case"), self.case, 0, cx))
            .child(self.toggle_button("se-word", "ab", t("search.word"), self.word, 1, cx))
            .child(self.toggle_button("se-regex", ".*", t("search.regex"), self.regex, 2, cx));
        let mut controls = col().px(px(10.)).gap(px(6.)).child(row().gap(px(4.)).child(div().flex_1().min_w_0().child(self.input_box(&self.query, window, cx))).child(toggles));
        if !self.scope.is_empty() {
            controls = controls.child(
                row()
                    .gap(px(6.))
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .child(ico(IconName::Folder, 12., p.fg3))
                    .child(div().flex_1().min_w_0().truncate().child(tf("search.in_folder", &[("folder", &self.scope)])))
                    .child(icon_button_sized("se-scope-x", IconName::Close, t("search.all_files"), 20., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                        this.scope.clear();
                        this.run(cx);
                    }))),
            );
        }
        if self.filters {
            controls = controls.child(self.input_box(&self.include, window, cx)).child(self.input_box(&self.exclude, window, cx));
        }
        let status = if let Some(e) = &self.error {
            Some(div().text_color(p.st_err).child(e.clone()))
        } else if self.running {
            Some(div().child(t("search.searching")))
        } else if !self.query.read(cx).value().is_empty() {
            let n = self.found.total.to_string();
            let f = self.found.files.len().to_string();
            let mut s = tf("search.count", &[("n", &n), ("files", &f)]);
            if self.found.truncated {
                s.push_str(" \u{b7} ");
                s.push_str(&t("search.truncated"));
            }
            Some(div().child(s))
        } else {
            None
        };
        let mut list = col().py(px(4.));
        for (fi, f) in self.found.files.iter().enumerate() {
            let open = !self.collapsed.contains(&f.path);
            let (dir, name) = split_path(&f.path);
            let key = f.path.clone();
            list = list.child(
                div()
                    .id(("sf", fi))
                    .h(px(26.))
                    .px(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(6.))
                    .cursor_pointer()
                    .whitespace_nowrap()
                    .hover(|s| s.bg(p.hover))
                    .child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 12., p.fg4))
                    .child(div().flex_none().text_size(px(13.)).text_color(p.fg).child(name))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(11.)).text_color(p.fg3).child(dir))
                    .child(div().text_size(px(11.)).text_color(p.fg3).child(f.matches.len().to_string()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.collapsed.remove(&key) {
                            this.collapsed.insert(key.clone());
                        }
                        cx.notify();
                    })),
            );
            if !open {
                continue;
            }
            for (mi, m) in f.matches.iter().enumerate() {
                let (path, line, col) = (f.path.clone(), m.line, m.text[..m.start].chars().count() as u32 + 1);
                let hl = vec![(m.start..m.end, HighlightStyle { background_color: Some(crate::theme::alpha(p.st_wait, 0.35)), font_weight: Some(FontWeight::SEMIBOLD), ..Default::default() })];
                let text = m.text.clone();
                let lead = text.len() - text.trim_start().len();
                let (text, hl) = if lead > 0 && lead <= m.start { (text[lead..].to_string(), vec![(m.start - lead..m.end - lead, hl[0].1)]) } else { (text, hl) };
                list = list.child(
                    div()
                        .id(SharedString::from(format!("sm-{fi}-{mi}")))
                        .h(px(24.))
                        .pl(px(28.))
                        .pr(px(8.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(8.))
                        .cursor_pointer()
                        .whitespace_nowrap()
                        .overflow_hidden()
                        .hover(|s| s.bg(p.hover))
                        .child(div().flex_none().w(px(28.)).text_right().font_family(crate::fonts::MONO).text_size(px(11.)).text_color(p.fg4).child(m.line.to_string()))
                        .child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(StyledText::new(text).with_highlights(hl)))
                        .on_click(cx.listener(move |_, _, _, cx| cx.emit(SearchEvent::Open(path.clone(), line, col)))),
                );
            }
        }
        col()
            .id("search-panel")
            .size_full()
            .key_context("FileSearch")
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.emit(SearchEvent::Close);
                    cx.stop_propagation();
                }
            }))
            .child(head)
            .child(controls)
            .children(status.map(|s| div().px(px(12.)).pt(px(6.)).text_size(px(12.)).text_color(p.fg3).child(s)))
            .child(div().id("search-results").flex_1().min_h_0().overflow_y_scrollbar().child(list))
    }
}
