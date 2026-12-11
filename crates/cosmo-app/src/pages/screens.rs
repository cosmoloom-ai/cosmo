//! UI design canvas (optional, like an artifact): describe a screen, an agent
//! writes it as one runnable HTML file; screens sit on a canvas, live, and
//! can be revised or turned into a task.
//!
//! On Windows and macOS the canvas is in the page: a web view
//! ([`crate::ui::webview`]) shows `screens_canvas.html`, where every screen
//! runs at its device's size and can be used right there; the canvas pans
//! and zooms, titles drag screens around (their places are kept) and a
//! click on a title selects it for the panel beside. Elsewhere the screens
//! show as previews and the same canvas opens in a browser.

use super::{report, ws};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::screens::{self, Device, Screen};
use cosmo_core::tasks::{self, Task};
use cosmo_core::{pipeline, providers};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;
use crate::ui::webview::{self, WebPane};
use futures::StreamExt as _;
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

pub struct ScreensPage {
    state: Entity<AppState>,
    screens: Vec<Screen>,
    thumbs: HashMap<String, PathBuf>,
    selected: Option<String>,
    device: Device,
    describe: Entity<InputState>,
    revise: Entity<InputState>,
    busy: Option<SharedString>,
    has_browser: bool,
    rev: u64,
    /// The in-page canvas (Windows, macOS), made when first laid out.
    pane: Option<Rc<WebPane>>,
    pane_making: bool,
    pane_failed: bool,
    /// What the canvas's files come from: shared with the web view's
    /// protocol handler, which runs outside the app's entities.
    shared: Arc<Mutex<Shared>>,
    /// Messages from the canvas (`select`, `move`, `ready`).
    ipc: futures::channel::mpsc::UnboundedSender<String>,
    /// The theme the canvas was last given (dark, accent).
    pushed_theme: Option<(bool, Hsla)>,
    _subs: Vec<Subscription>,
}

/// The canvas's files: the workspace's store and the data `canvas.html` shows.
#[derive(Default)]
struct Shared {
    store: Option<cosmo_core::store::Store>,
    data: serde_json::Value,
}

impl ScreensPage {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let describe = cx.new(|cx| InputState::new(window, cx).placeholder(t("screens.describe_placeholder")));
        let revise = cx.new(|cx| InputState::new(window, cx).placeholder(t("screens.revise_placeholder")));
        let subs = vec![
            cx.observe(&state, |this, state, cx| {
                if state.read(cx).revision != this.rev {
                    this.reload(cx);
                }
            }),
            cx.subscribe_in(&describe, window, |this, _, ev: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { .. } = ev {
                    this.generate(None, window, cx);
                }
            }),
            cx.subscribe_in(&revise, window, |this, _, ev: &InputEvent, window, cx| {
                if let InputEvent::PressEnter { .. } = ev {
                    let sel = this.selected.clone();
                    this.generate(sel, window, cx);
                }
            }),
        ];
        let (ipc, mut messages) = futures::channel::mpsc::unbounded::<String>();
        cx.spawn(async move |this, cx| {
            while let Some(msg) = messages.next().await {
                if this.update(cx, |this, cx| this.on_message(&msg, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
        let mut this = Self {
            state,
            screens: vec![],
            thumbs: HashMap::new(),
            selected: None,
            device: Device::Desktop,
            describe,
            revise,
            busy: None,
            has_browser: screens::headless_browser().is_some(),
            rev: 0,
            pane: None,
            pane_making: false,
            pane_failed: false,
            shared: Default::default(),
            ipc,
            pushed_theme: None,
            _subs: subs,
        };
        this.reload(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        let Some(w) = ws(&self.state, cx) else { return };
        self.screens = screens::list(&w.store);
        self.shared.lock().unwrap_or_else(|e| e.into_inner()).store = Some(w.store.clone());
        self.push(cx);
        if self.canvas_in_page() {
            cx.notify();
            return;
        }
        // Show existing thumbnails at once; render missing ones in the background.
        self.thumbs = self.screens.iter().filter_map(|s| {
            let p = screens::thumb_path(&w.store, s);
            p.exists().then(|| (s.name.clone(), p))
        }).collect();
        let missing: Vec<Screen> = self.screens.iter().filter(|s| !self.thumbs.contains_key(&s.name)).cloned().collect();
        if self.has_browser && !missing.is_empty() {
            let store = w.store.clone();
            let job = blocking(cx, move || missing.iter().filter_map(|s| screens::render_thumb(&store, s).map(|p| (s.name.clone(), p))).collect::<Vec<_>>());
            cx.spawn(async move |this, cx| {
                if let Some(done) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.thumbs.extend(done);
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        cx.notify();
    }

    /// The canvas is in the page (not previews) on this platform.
    fn canvas_in_page(&self) -> bool {
        webview::supported() && !self.pane_failed
    }

    /// What the canvas shows besides the screens: the theme, labels and the
    /// selection.
    fn extra(&self, cx: &App) -> serde_json::Value {
        let p = pal(cx);
        serde_json::json!({
            "theme": {
                "bg": webview::css(if p.dark { p.bg } else { p.raised }),
                "dot": webview::css(p.line),
                "fg": webview::css(p.fg),
                "muted": webview::css(p.fg3),
                "accent": webview::css(p.accent),
                "chrome": webview::css(p.panel),
                "line": webview::css(p.line),
            },
            "labels": { "hint": t("screens.canvas_hint"), "empty": t("screens.empty") },
            "selected": self.selected,
        })
    }

    /// Give the canvas the current screens, theme and selection.
    fn push(&mut self, cx: &App) {
        let data = screens::canvas_data(&self.screens, self.extra(cx));
        let p = pal(cx);
        self.pushed_theme = Some((p.dark, p.accent));
        if let Some(pane) = &self.pane {
            pane.run_script(&format!("window.cosmo && window.cosmo.update({data})"));
        }
        self.shared.lock().unwrap_or_else(|e| e.into_inner()).data = data;
    }

    /// Select a screen (or none) here and on the canvas.
    fn select(&mut self, name: Option<String>, cx: &mut Context<Self>) {
        self.selected = name;
        if let Some(pane) = &self.pane {
            let arg = serde_json::to_string(&self.selected).unwrap_or_else(|_| "null".into());
            pane.run_script(&format!("window.cosmo && window.cosmo.select({arg})"));
        }
        cx.notify();
    }

    /// A message from the canvas: a selection, a moved screen, or the page
    /// loaded (it is then given the newest data).
    fn on_message(&mut self, msg: &str, cx: &mut Context<Self>) {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(msg) else { return };
        let name = v["name"].as_str().filter(|n| screens::valid_name(n)).map(str::to_string);
        match v["type"].as_str() {
            Some("select") => {
                self.selected = name;
                cx.notify();
            }
            // A screen moved, or the canvas placed new ones: keep the places.
            Some("move") | Some("layout") => {
                let one = [v.clone()];
                let items = v["places"].as_array().map(Vec::as_slice).unwrap_or(&one);
                let places: Vec<(String, f32, f32)> = items
                    .iter()
                    .filter_map(|p| Some((p["name"].as_str().filter(|n| screens::valid_name(n))?.to_string(), p["x"].as_f64()? as f32, p["y"].as_f64()? as f32)))
                    .collect();
                if places.is_empty() {
                    return;
                }
                for (name, x, y) in &places {
                    if let Some(s) = self.screens.iter_mut().find(|s| &s.name == name) {
                        (s.x, s.y) = (Some(*x), Some(*y));
                    }
                }
                if let Some(w) = ws(&self.state, cx) {
                    report::<()>(&self.state, screens::set_positions(&w.store, &places), None, cx);
                }
                if v["type"] == "move" {
                    self.push(cx);
                }
            }
            Some("ready") => self.push(cx),
            _ => {}
        }
    }

    /// The canvas's area was laid out at `bounds`: make the web view the
    /// first time, then keep it there.
    fn place_pane(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        if self.pane.is_none() && !self.pane_failed && !self.pane_making {
            self.make_pane(window, cx);
        }
        if let Some(pane) = &self.pane {
            pane.place(bounds, cx);
        }
    }

    /// Make the web view in a task of its own: a WebView2 runs the message
    /// loop while it starts, which must not happen inside an update (see
    /// [`webview::Parent`]). The next frame places it.
    fn make_pane(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(parent) = webview::parent_of(window) else {
            self.pane_failed = true;
            return;
        };
        self.pane_making = true;
        let shared = self.shared.clone();
        let serve: webview::Serve = Box::new(move |path| {
            let shared = shared.lock().unwrap_or_else(|e| e.into_inner());
            let store = shared.store.as_ref()?;
            screens::canvas_file(store, path, || screens::canvas_html(&shared.data)).map(|body| (body, "text/html; charset=utf-8"))
        });
        let tx = self.ipc.clone();
        let bg = {
            let p = pal(cx);
            if p.dark { p.bg } else { p.raised }
        };
        cx.spawn(async move |this, cx| {
            let made = WebPane::new(parent, "canvas.html", serve, move |msg| { let _ = tx.unbounded_send(msg); }, bg);
            let _ = this.update(cx, |this, cx| {
                this.pane_making = false;
                match made {
                    Ok(pane) => {
                        pane.register(cx);
                        this.pane = Some(pane);
                    }
                    Err(e) => {
                        cosmo_core::store::log_warn(&format!("screens canvas: no web view: {e:#}"));
                        this.pane_failed = true;
                        this.reload(cx);
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn context(&self, cx: &App) -> String {
        ws(&self.state, cx)
            .map(|w| format!("{}\n\nRequirements:\n{}", pipeline::intent(&w.store), serde_json::to_string_pretty(&pipeline::requirements(&w.store)).unwrap_or_default()))
            .unwrap_or_default()
    }

    /// Create a new screen (`target` None) or revise an existing one.
    fn generate(&mut self, target: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let input = if target.is_some() { &self.revise } else { &self.describe };
        let text = input.read(cx).value().to_string();
        if text.trim().is_empty() {
            return;
        }
        let existing = target.as_ref().and_then(|n| self.screens.iter().find(|s| &s.name == n).cloned());
        let device = existing.as_ref().map(|s| s.device).unwrap_or(self.device);
        let current_html = existing.as_ref().and_then(|s| std::fs::read_to_string(screens::html_path(&w.store, &s.name)).ok());
        let prompt = screens::prompt(&text, device, &self.context(cx), current_html.as_deref());
        let settings = self.state.read(cx).config.oneshot_provider();
        self.busy = Some(tf("flow.thinking", &[("agent", settings.kind.label())]).into());
        input.update(cx, |s, cx| s.set_value("", window, cx));
        cx.notify();
        let screen = existing.unwrap_or_else(|| Screen { title: text.chars().take(60).collect(), prompt: text.clone(), device, ..Default::default() });
        let has_browser = self.has_browser;
        let job = blocking(cx, move || {
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let html = screens::extract_html(&reply)?;
            let saved = screens::save(&w.store, screen, &html)?;
            let thumb = if has_browser { screens::render_thumb(&w.store, &saved) } else { None };
            Ok::<_, anyhow::Error>((saved, thumb))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                if let Some((saved, thumb)) = report(&this.state, res, Some(t("screens.ready")), cx) {
                    this.select(Some(saved.name.clone()), cx);
                    if let Some(p) = thumb {
                        this.thumbs.insert(saved.name, p);
                    }
                }
                this.reload(cx);
            });
        })
        .detach();
    }

    fn run(&self, name: &str, cx: &mut Context<Self>) {
        if let Some(w) = ws(&self.state, cx) {
            cx.open_url(&screens::file_url(&screens::html_path(&w.store, name)));
        }
    }

    fn open_canvas(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        if let Some(path) = report(&self.state, screens::write_canvas(&w.store), None, cx) {
            cx.open_url(&screens::file_url(&path));
        }
    }

    fn make_task(&mut self, s: Screen, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let mut task = Task::new(
            tf("screens.task_title", &[("title", &s.title)]),
            format!("Implement this screen in the application. The approved design is `.cosmo/ui/{}.html` ({:?}). Match layout, content and interactions.", s.name, s.device),
        );
        task.source = Some(format!("ui/{}", s.name));
        report(&self.state, tasks::upsert(&w.store, task), Some(t("screens.task_created")), cx);
    }

    fn delete(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        report(&self.state, screens::delete(&w.store, &name), None, cx);
        self.select(None, cx);
        self.reload(cx);
    }

    fn card_view(&self, s: &Screen, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (w, h) = s.device.size();
        let scale = 260. / w as f32;
        let (cw, ch) = (260., (h as f32 * scale).min(340.));
        let sel = self.selected.as_deref() == Some(&s.name);
        let name = s.name.clone();
        let thumb = self.thumbs.get(&s.name).cloned();
        col()
            .id(SharedString::from(format!("screen-{}", s.name)))
            .gap(px(8.))
            .cursor_pointer()
            .child(
                row()
                    .gap(px(6.))
                    .child(div().text_size(px(12.5)).font_weight(FontWeight::MEDIUM).max_w(px(200.)).truncate().child(s.title.clone()))
                    .child(tag(t(s.device.key()), Tone::Accent, cx)),
            )
            .child(
                div()
                    .w(px(cw))
                    .h(px(ch))
                    .rounded(px(10.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(if sel { p.accent } else { p.border })
                    .when(sel, |d| d.border_2())
                    .bg(p.panel)
                    .shadow_md()
                    .child(match thumb {
                        Some(path) => img(path).w(px(cw)).h(px(ch)).object_fit(ObjectFit::Cover).into_any_element(),
                        None => col()
                            .size_full()
                            .items_center()
                            .justify_center()
                            .gap(px(6.))
                            .child(ico(IconName::AppWindow, 26., p.faint))
                            .child(div().text_size(px(11.)).text_color(p.faint).child(if self.has_browser { t("screens.rendering") } else { t("screens.no_preview") }))
                            .into_any_element(),
                    }),
            )
            .on_click(cx.listener(move |this, _, _, cx| {
                this.selected = Some(name.clone());
                cx.notify();
            }))
            .into_any_element()
    }

    fn side(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let s = self.selected.as_ref().and_then(|n| self.screens.iter().find(|s| &s.name == n))?.clone();
        let (n1, n2, s2) = (s.name.clone(), s.name.clone(), s.clone());
        Some(
            col()
                .w(px(320.))
                .h_full()
                .flex_none()
                .border_l_1()
                .border_color(p.border)
                .bg(p.panel)
                .child(
                    row()
                        .px(px(14.))
                        .h(px(44.))
                        .gap(px(6.))
                        .border_b_1()
                        .border_color(p.border)
                        .child(div().flex_1().min_w_0().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).truncate().child(s.title.clone()))
                        .child(icon_button("scr-close", IconName::X, t("common.close"), cx).on_click(cx.listener(|this, _, _, cx| this.select(None, cx)))),
                )
                .child(
                    col()
                        .p(px(14.))
                        .gap(px(12.))
                        .child(
                            row()
                                .gap(px(8.))
                                .child(button("scr-run", t("screens.run"), Some(IconName::Play), true, cx).on_click(cx.listener(move |this, _, _, cx| this.run(&n1, cx))))
                                .child(button("scr-task", t("screens.to_task"), Some(IconName::Kanban), false, cx).on_click(cx.listener(move |this, _, _, cx| this.make_task(s2.clone(), cx)))),
                        )
                        .child(field(t("screens.revise"), Input::new(&self.revise).prefix(ico(IconName::Sparkles, 14., p.accent)), cx))
                        .child(field(t("screens.prompt"), muted(s.prompt.clone(), cx), cx))
                        .child(code(format!(".cosmo/ui/{}.html", s.name), cx))
                        .child(row().child(danger_button("scr-del", t("common.delete"), cx).on_click(cx.listener(move |this, _, _, cx| this.delete(n2.clone(), cx))))),
                )
                .into_any_element(),
        )
    }
}

impl Render for ScreensPage {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let actions = row()
            .gap(px(8.))
            .child(code(".cosmo/ui", cx))
            .child(button("canvas", t("screens.open_canvas"), Some(IconName::LayoutGrid), false, cx).on_click(cx.listener(|this, _, _, cx| this.open_canvas(cx))))
            .into_any_element();
        let device = self.device;
        let bar = row()
            .px(px(20.))
            .py(px(10.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.border)
            .child(div().flex_1().child(Input::new(&self.describe).prefix(ico(IconName::Palette, 14., p.accent))))
            .child(segmented(cx).children(Device::ALL.iter().map(|&d| {
                seg(SharedString::from(format!("dev-{d:?}")), t(d.key()), d == device, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.device = d;
                    cx.notify();
                }))
            })))
            .child(button("scr-gen", t("screens.generate"), Some(IconName::Sparkles), true, cx).on_click(cx.listener(|this, _, w, cx| this.generate(None, w, cx))));
        // A new theme reaches the canvas too.
        if self.pushed_theme != Some((p.dark, p.accent)) {
            self.push(cx);
        }
        let cards: Vec<AnyElement> = if self.canvas_in_page() { vec![] } else { self.screens.clone().iter().map(|s| self.card_view(s, cx)).collect() };
        let board: AnyElement = if self.screens.is_empty() && self.busy.is_none() {
            empty(IconName::Palette, t("screens.empty"), t("screens.empty_hint"), cx).into_any_element()
        } else if self.canvas_in_page() {
            // The web view sits over this area; the busy card shows above it.
            let me = cx.entity().downgrade();
            div()
                .size_full()
                .relative()
                .bg(if p.dark { p.bg } else { p.raised })
                .child(
                    canvas(
                        move |bounds, window, cx| {
                            if let Some(me) = me.upgrade() {
                                me.update(cx, |this, cx| this.place_pane(bounds, window, cx));
                            }
                        },
                        |_, _, _, _| {},
                    )
                    .size_full(),
                )
                .into_any_element()
        } else {
            scroll("screens-board")
                .bg(if p.dark { p.bg } else { p.raised })
                .child(
                    div()
                        .p(px(28.))
                        .flex()
                        .flex_wrap()
                        .gap(px(28.))
                        .when_some(self.busy.clone(), |d, b| d.child(div().w(px(260.)).h(px(170.)).rounded(px(10.)).border_1().border_dashed().border_color(p.accent).flex().items_center().justify_center().child(busy(b, cx))))
                        .children(cards),
                )
                .into_any_element()
        };
        let side = self.side(cx);
        let body = col().size_full().child(bar).child(row().flex_1().min_h_0().items_start().child(div().flex_1().h_full().min_w_0().child(board)).children(side));
        page("screens", t("nav.screens"), actions, body, cx)
    }
}
