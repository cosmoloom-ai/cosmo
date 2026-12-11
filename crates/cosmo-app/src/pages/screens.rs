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
//!
//! Drawn by the UI script `ui/surfaces/screens.js`; this entity is its
//! controller. The web view's area is the native `screens_canvas`.

use super::{report, ws};
use crate::jsui;
use crate::places::natives::{self, on};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::manifest::platform;
use cosmo_core::screens::{self, Device, Screen};
use cosmo_core::tasks::{self, Task};
use cosmo_core::{pipeline, providers};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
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
    /// The describe and revise fields' rounds (a request clears its field).
    describe_n: u64,
    revise_n: u64,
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
        natives::ensure(cx);
        let _ = window;
        let me = cx.weak_entity();
        // The web view's area: placed by the script, laid out here.
        crate::jsui::bridge::native(cx, "screens_canvas", move |_, _, _, _| {
            let me = me.clone();
            canvas(
                move |bounds, window, cx| {
                    if let Some(me) = me.upgrade() {
                        me.update(cx, |this, cx| this.place_pane(bounds, window, cx));
                    }
                },
                |_, _, _, _| {},
            )
            .size_full()
            .into_any_element()
        });
        let subs = vec![cx.observe(&state, |this, state, cx| {
            if state.read(cx).revision != this.rev {
                this.reload(cx);
            }
        })];
        let (ipc, mut messages) = futures::channel::mpsc::unbounded::<String>();
        cx.spawn(async move |this, cx| {
            while let Some(msg) = messages.next().await {
                if this.update(cx, |this, cx| this.on_message(&msg, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
        // The Manifest's platform: a mobile product starts on the phone.
        let device = state.read(cx).ws.as_ref().map(|w| platform::device_for(Device::Desktop, &platform::platforms(&w.store))).unwrap_or(Device::Desktop);
        let mut this = Self {
            state,
            screens: vec![],
            thumbs: HashMap::new(),
            selected: None,
            device,
            describe_n: 0,
            revise_n: 0,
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

    /// Intent, requirements, the Manifest's platform and rules.
    fn context(&self, cx: &App) -> String {
        ws(&self.state, cx).map(|w| pipeline::design_context(&w.store)).unwrap_or_default()
    }

    /// Create a new screen (`target` None) or revise an existing one.
    fn generate(&mut self, text: String, target: Option<String>, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        if text.trim().is_empty() {
            return;
        }
        let existing = target.as_ref().and_then(|n| self.screens.iter().find(|s| &s.name == n).cloned());
        let device = existing.as_ref().map(|s| s.device).unwrap_or(self.device);
        let current_html = existing.as_ref().and_then(|s| std::fs::read_to_string(screens::html_path(&w.store, &s.name)).ok());
        let prompt = screens::prompt(&text, device, &self.context(cx), current_html.as_deref());
        let settings = self.state.read(cx).config.oneshot_provider();
        self.busy = Some(tf("flow.thinking", &[("agent", settings.kind.label())]).into());
        if target.is_some() {
            self.revise_n += 1;
        } else {
            self.describe_n += 1;
        }
        cx.notify();
        let screen = existing.unwrap_or_else(|| Screen { title: text.chars().take(60).collect(), prompt: text.clone(), device, ..Default::default() });
        let has_browser = self.has_browser;
        let job = blocking(cx, move || {
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let html = screens::extract_html(&reply)?;
            // A screen that strays from the Manifest's platform is kept and reported.
            let warning = platform::check_html(&html, screen.device, &platform::platforms(&w.store));
            let saved = screens::save(&w.store, screen, &html)?;
            let thumb = if has_browser { screens::render_thumb(&w.store, &saved) } else { None };
            Ok::<_, anyhow::Error>((saved, thumb, warning))
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                if let Some((saved, thumb, warning)) = report(&this.state, res, Some(t("screens.ready")), cx) {
                    this.select(Some(saved.name.clone()), cx);
                    if let Some(p) = thumb {
                        this.thumbs.insert(saved.name, p);
                    }
                    if let Some(w) = warning {
                        this.state.update(cx, |s, cx| {
                            s.toast(w, true);
                            cx.notify();
                        });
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

    fn props(&self, cx: &App) -> Props {
        let in_page = self.canvas_in_page();
        let cards = if in_page {
            vec![]
        } else {
            self.screens
                .iter()
                .map(|s| {
                    let (w, h) = s.device.size();
                    let scale = 260. / w as f32;
                    Card {
                        name: s.name.clone(),
                        title: s.title.clone(),
                        device: t(s.device.key()),
                        w: 260.,
                        h: (h as f32 * scale).min(340.),
                        thumb: self.thumbs.get(&s.name).map(|p| p.display().to_string()),
                    }
                })
                .collect()
        };
        let side = self.selected.as_ref().and_then(|n| self.screens.iter().find(|s| &s.name == n)).map(|s| Side { title: s.title.clone(), prompt: s.prompt.clone(), file: format!(".cosmo/ui/{}.html", s.name) });
        let _ = cx;
        Props {
            devices: Device::ALL.iter().map(|&d| DeviceSnap { key: format!("{d:?}"), label: t(d.key()), on: d == self.device }).collect(),
            describe_n: self.describe_n,
            revise_n: self.revise_n,
            empty: self.screens.is_empty() && self.busy.is_none(),
            in_page,
            busy: self.busy.as_ref().map(|b| b.to_string()),
            has_browser: self.has_browser,
            selected: self.selected.clone(),
            cards,
            side,
        }
    }
}

#[derive(Serialize)]
struct DeviceSnap {
    key: String,
    label: String,
    on: bool,
}

#[derive(Serialize)]
struct Card {
    name: String,
    title: String,
    device: String,
    w: f32,
    h: f32,
    thumb: Option<String>,
}

#[derive(Serialize)]
struct Side {
    title: String,
    prompt: String,
    file: String,
}

#[derive(Serialize)]
struct Props {
    devices: Vec<DeviceSnap>,
    describe_n: u64,
    revise_n: u64,
    empty: bool,
    in_page: bool,
    busy: Option<String>,
    has_browser: bool,
    selected: Option<String>,
    cards: Vec<Card>,
    side: Option<Side>,
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

#[derive(Deserialize)]
struct Name {
    name: Option<String>,
}

impl Render for ScreensPage {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        // A new theme reaches the canvas too.
        if self.pushed_theme != Some((p.dark, p.accent)) {
            self.push(cx);
        }
        let me = cx.entity().downgrade();
        jsui::surface("screens", "screens-page")
            .props(self.props(cx))
            .on("generate", on(&me, |this, p: Text, _, cx| this.generate(p.text, None, cx)))
            .on("revise", on(&me, |this, p: Text, _, cx| {
                let sel = this.selected.clone();
                if sel.is_some() {
                    this.generate(p.text, sel, cx);
                }
            }))
            .on("device", on(&me, |this, p: Value, _, cx| {
                if let Some(d) = p.get("d").and_then(|d| d.as_str()).and_then(|k| Device::ALL.into_iter().find(|d| format!("{d:?}") == k)) {
                    this.device = d;
                }
                cx.notify();
            }))
            .on("select", on(&me, |this, p: Name, _, cx| this.select(p.name, cx)))
            .on("run", on(&me, |this, _: Value, _, cx| {
                if let Some(n) = this.selected.clone() {
                    this.run(&n, cx);
                }
            }))
            .on("task", on(&me, |this, _: Value, _, cx| {
                if let Some(s) = this.selected.as_ref().and_then(|n| this.screens.iter().find(|s| &s.name == n)).cloned() {
                    this.make_task(s, cx);
                }
            }))
            .on("delete", on(&me, |this, _: Value, _, cx| {
                if let Some(n) = this.selected.clone() {
                    this.delete(n, cx);
                }
            }))
            .on("canvas", on(&me, |this, _: Value, _, cx| this.open_canvas(cx)))
    }
}
