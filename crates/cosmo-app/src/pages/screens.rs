//! UI design canvas (optional, like an artifact): describe a screen, an agent
//! writes it as one runnable HTML file; screens sit on a canvas, live, and
//! can be revised, run full screen as a clickable prototype, or turned into
//! a task.
//!
//! On Windows and macOS the canvas is in the page: a web view
//! ([`crate::ui::webview`]) shows `screens_canvas.html`, where every screen
//! runs at its device's size; the canvas zooms with the wheel and pans,
//! titles drag screens around (their places are kept), a click selects a
//! screen for the panel beside, and full screen runs one screen with its
//! links to the others followed and, on request, its clickable areas
//! marked. Elsewhere the screens show as previews and the same canvas
//! opens in a browser.
//!
//! Requests go through the "Ask an agent" bar Diagrams has too
//! ([`super::ask`]): to a one-shot job by the default agent (one screen per
//! picked device, with progress per device: [`generate`]), a new task, or a
//! live session. With a screen selected the bar changes that screen.
//!
//! Drawn by the UI script `ui/surfaces/screens.js`; this entity is its
//! controller. The web view's area is the native `screens_canvas`.

mod generate;

use super::ask::{self, AskTarget};
use super::{report, ws};
use crate::jsui;
use crate::places::natives::{self, on};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::webview::{self, WebPane};
use crate::ui::*;
use cosmo_core::screens::{self, Device, Screen};
use cosmo_core::tasks::{self, Task};
use futures::StreamExt as _;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

pub struct ScreensPage {
    state: Entity<AppState>,
    screens: Vec<Screen>,
    thumbs: HashMap<String, PathBuf>,
    /// Thumbnails being drawn now: a reload while a headless browser draws
    /// one does not start another for the same picture.
    drawing: HashSet<PathBuf>,
    selected: Option<String>,
    /// The devices a new screen is designed for (one screen each).
    devices: Vec<Device>,
    /// The workspace `devices` was picked in: another one starts again from
    /// what its manifest says the product is.
    devices_for: Option<PathBuf>,
    /// The ask field's round (a sent request clears it), and where requests go.
    ask_n: u64,
    ask_target: AskTarget,
    /// The screen a quick change is running on.
    revising: Option<String>,
    batch: Option<generate::Batch>,
    /// The screen the canvas shows full screen.
    full: Option<String>,
    /// Full screen marks the clickable areas (kept while the page lives).
    hotspots: bool,
    has_browser: bool,
    rev: u64,
    /// The in-page canvas (Windows, macOS), made when first laid out.
    pane: Option<Rc<WebPane>>,
    pane_making: bool,
    pane_failed: bool,
    /// What the canvas's files come from: shared with the web view's
    /// protocol handler, which runs outside the app's entities.
    shared: Arc<Mutex<Shared>>,
    /// Messages from the canvas (`select`, `move`, `layout`, `fullscreen`,
    /// `hotspots`, `ready`).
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
        crate::jsui::bridge::native(cx, "screens_canvas", move |_, _, _, cx| {
            // Linux draws the page itself: an open `<select>` list goes over it.
            let list = me.upgrade().and_then(|v| v.read(cx).pane.clone()).and_then(|p| p.options().map(|o| options_list(p, o, cx)));
            let (me, painter) = (me.clone(), me.clone());
            let page = canvas(
                move |bounds, window, cx| {
                    if let Some(me) = me.upgrade() {
                        me.update(cx, |this, cx| this.place_pane(bounds, window, cx));
                    }
                },
                move |_, _, window, cx| {
                    if let Some(pane) = painter.upgrade().and_then(|v| v.read(cx).pane.clone()) {
                        pane.paint(window, cx);
                    }
                },
            )
            .size_full();
            div().size_full().relative().child(page).children(list).into_any_element()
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
        let mut this = Self {
            state,
            screens: vec![],
            thumbs: HashMap::new(),
            drawing: HashSet::new(),
            selected: None,
            devices: vec![Device::Web],
            devices_for: None,
            ask_n: 0,
            ask_target: AskTarget::Quick,
            revising: None,
            batch: None,
            full: None,
            hotspots: false,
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
        if self.devices_for.as_ref() != Some(&w.root) {
            self.devices = vec![screens::default_device(&w.store)];
            self.devices_for = Some(w.root.clone());
        }
        self.screens = screens::list(&w.store);
        if self.selected.as_ref().is_some_and(|n| !self.screens.iter().any(|s| &s.name == n)) {
            self.selected = None;
        }
        self.shared.lock().unwrap_or_else(|e| e.into_inner()).store = Some(w.store.clone());
        self.push(cx);
        if self.canvas_in_page() {
            cx.notify();
            return;
        }
        // Show existing thumbnails at once; render missing ones in the background.
        self.thumbs = self
            .screens
            .iter()
            .filter_map(|s| {
                let p = screens::thumb_path(&w.store, s);
                p.exists().then(|| (s.name.clone(), p))
            })
            .collect();
        let missing: Vec<Screen> = self.screens.iter().filter(|s| !self.thumbs.contains_key(&s.name) && !self.drawing.contains(&screens::thumb_path(&w.store, s))).cloned().collect();
        if self.has_browser && !missing.is_empty() {
            let store = w.store.clone();
            let paths: Vec<PathBuf> = missing.iter().map(|s| screens::thumb_path(&store, s)).collect();
            self.drawing.extend(paths.iter().cloned());
            let job = blocking(cx, move || missing.iter().filter_map(|s| screens::render_thumb(&store, s).map(|p| (s.name.clone(), p))).collect::<Vec<_>>());
            cx.spawn(async move |this, cx| {
                let done = job.await.unwrap_or_default();
                let _ = this.update(cx, |this, cx| {
                    for p in &paths {
                        this.drawing.remove(p);
                    }
                    // Only pictures still current: the screen may have
                    // changed (a new stamp) while this one was drawn.
                    this.thumbs.extend(done.into_iter().filter(|(_, p)| p.exists()));
                    cx.notify();
                });
            })
            .detach();
        }
        cx.notify();
    }

    /// The canvas is in the page (not previews) on this platform.
    fn canvas_in_page(&self) -> bool {
        webview::supported() && !self.pane_failed
    }

    /// What the canvas shows besides the screens: the theme, the selection,
    /// the screens being designed or changed, the full-screen choices.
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
            "selected": self.selected,
            "busy": self.revising,
            "pending": self.pending(),
            "hotspots": self.hotspots,
        })
    }

    /// Give the canvas the current screens, theme and selection.
    fn push(&mut self, cx: &App) {
        let data = screens::canvas_data(&self.screens, self.extra(cx));
        let p = pal(cx);
        self.pushed_theme = Some((p.dark, p.accent));
        self.script(&format!("window.cosmo && window.cosmo.update({data})"));
        self.shared.lock().unwrap_or_else(|e| e.into_inner()).data = data;
    }

    /// Call into the canvas, when it is in the page.
    fn script(&self, js: &str) {
        if let Some(pane) = &self.pane {
            pane.run_script(js);
        }
    }

    /// Select a screen (or none) here and on the canvas.
    fn select(&mut self, name: Option<String>, cx: &mut Context<Self>) {
        self.selected = name;
        let arg = serde_json::to_string(&self.selected).unwrap_or_else(|_| "null".into());
        self.script(&format!("window.cosmo && window.cosmo.select({arg})"));
        cx.notify();
    }

    /// Bring a screen into view on the canvas.
    fn focus(&self, name: &str) {
        let arg = serde_json::to_string(name).unwrap_or_else(|_| "null".into());
        self.script(&format!("window.cosmo && window.cosmo.focus({arg})"));
    }

    /// A message from the canvas: a selection, a moved screen, the
    /// full-screen view opened or closed, or the page loaded (it is then
    /// given the newest data).
    fn on_message(&mut self, msg: &str, cx: &mut Context<Self>) {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(msg) else { return };
        let name = v["name"].as_str().filter(|n| screens::valid_name(n)).map(str::to_string);
        match v["type"].as_str() {
            Some("select") => {
                self.selected = name;
                cx.notify();
            }
            Some("fullscreen") => {
                self.full = name;
                cx.notify();
            }
            Some("hotspots") => self.hotspots = v["on"].as_bool().unwrap_or(false),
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
            // A web link clicked in a screen: the system's browser opens it.
            Some("open") => {
                if let Some(url) = v["url"].as_str().map(str::trim).filter(|u| web_link(u)) {
                    cx.open_url(url);
                }
            }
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
            pane.place(bounds, window, cx);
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
            let made = WebPane::new(parent, "canvas.html", serve, move |msg| {
                let _ = tx.unbounded_send(msg);
            }, bg);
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

    fn selected_screen(&self) -> Option<&Screen> {
        self.selected.as_ref().and_then(|n| self.screens.iter().find(|s| &s.name == n))
    }

    /// A request from the ask bar: a new screen for each picked device, or a
    /// change to the selected one; done here at once (quick) or handed to an
    /// agent session.
    fn ask(&mut self, text: String, target: AskTarget, cx: &mut Context<Self>) {
        self.ask_target = target.clone();
        if text.trim().is_empty() {
            cx.notify();
            return;
        }
        let selected = self.selected_screen().cloned();
        match (&target, selected) {
            (AskTarget::Quick, Some(s)) => {
                if !self.revise_quick(s, text, cx) {
                    return;
                }
            }
            (AskTarget::Quick, None) => {
                if !self.create_quick(text, cx) {
                    return;
                }
            }
            (_, Some(s)) => ask::hand_off(&self.state, &target, screens::agent_request_revise(&s, &text), cx),
            (_, None) => ask::hand_off(&self.state, &target, screens::agent_request_new(&text, &self.devices, &self.screens), cx),
        }
        self.ask_n += 1;
        cx.notify();
    }

    /// Turn a picked device on or off (one stays on).
    fn toggle_device(&mut self, d: Device, cx: &mut Context<Self>) {
        if let Some(i) = self.devices.iter().position(|x| *x == d) {
            if self.devices.len() > 1 {
                self.devices.remove(i);
            }
        } else {
            self.devices.push(d);
            // In the order the menu lists them.
            self.devices.sort_by_key(|d| Device::ALL.iter().position(|x| x == d));
        }
        cx.notify();
    }

    /// Open a screen full screen: on the canvas, or (previews) the canvas
    /// page in the browser.
    fn fullscreen(&mut self, name: &str, cx: &mut Context<Self>) {
        if self.pane.is_some() {
            let arg = serde_json::to_string(name).unwrap_or_else(|_| "null".into());
            self.script(&format!("window.cosmo && window.cosmo.fullscreen({arg})"));
            return;
        }
        let Some(w) = ws(&self.state, cx) else { return };
        if let Some(path) = report(&self.state, screens::write_canvas(&w.store), None, cx) {
            cx.open_url(&format!("{}#full={name}", screens::file_url(&path)));
        }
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
        let (width, height) = s.device.size();
        // The agent that takes the task also gets the screens as its
        // specification (`screens::agent_brief`); the detail names this one.
        let mut task = Task::new(
            tf("screens.task_title", &[("title", &s.title)]),
            format!(
                "Implement the screen \"{}\" in the application. The approved design is `.cosmo/ui/{}.html` ({}, {width}×{height}): \
open it and reproduce it 1:1 — the same layout and structure, spacing and sizes, colours and design tokens (its Tailwind config), \
typography, icons, copy, states and interactions; its links to other screens become the app's navigation. Do not restyle it. \
Compare the result with the screen side by side before you finish.",
                s.title,
                s.name,
                s.device.id()
            ),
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

    fn devices_label(&self) -> String {
        match self.devices.as_slice() {
            [d] => t(d.key()),
            [a, b] => format!("{} + {}", t(a.key()), t(b.key())),
            many => tf("screens.devices_n", &[("n", &many.len().to_string())]),
        }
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
        let side = self.selected_screen().map(|s| {
            let (w, h) = s.device.size();
            Side {
                title: s.title.clone(),
                prompt: s.prompt.clone(),
                file: format!(".cosmo/ui/{}.html", s.name),
                device: t(s.device.key()),
                size: format!("{w}×{h}"),
                busy: self.revising.as_ref() == Some(&s.name),
            }
        });
        let placeholder = match self.selected_screen() {
            Some(s) => tf("screens.ask_selection", &[("title", &s.title)]),
            None => t("screens.describe_placeholder"),
        };
        let generating = self.batch.as_ref().is_some_and(|b| b.running);
        Props {
            devices: Device::ALL
                .iter()
                .map(|&d| {
                    let (w, h) = d.size();
                    DeviceSnap { key: d.id(), label: t(d.key()), icon: device_icon(d), size: format!("{w}×{h}"), on: self.devices.contains(&d) }
                })
                .collect(),
            devices_label: self.devices_label(),
            devices_icon: if self.devices.len() == 1 { device_icon(self.devices[0]) } else { "monitor-smartphone" },
            ask: ask::snap(&self.state, &self.ask_target, self.ask_n, placeholder, Some(t("screens.ask_quick")), cx),
            empty: self.screens.is_empty() && !generating,
            in_page,
            full: self.full.is_some(),
            busy: (generating || self.revising.is_some()).then(|| t(if generating { "screens.generating" } else { "screens.revising" })),
            has_browser: self.has_browser,
            selected: self.selected.clone(),
            cards,
            side,
            batch: self.batch_snap(),
        }
    }
}

fn device_icon(d: Device) -> &'static str {
    match d {
        Device::Web => "globe",
        Device::Desktop => "monitor",
        Device::Tablet => "tablet",
        Device::Mobile => "smartphone",
    }
}

#[derive(Serialize)]
struct DeviceSnap {
    key: &'static str,
    label: String,
    icon: &'static str,
    size: String,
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
    device: String,
    size: String,
    /// A quick change is running on it.
    busy: bool,
}

#[derive(Serialize)]
struct Props {
    devices: Vec<DeviceSnap>,
    devices_label: String,
    devices_icon: &'static str,
    ask: ask::AskSnap,
    empty: bool,
    in_page: bool,
    /// A screen is open full screen on the canvas.
    full: bool,
    busy: Option<String>,
    has_browser: bool,
    selected: Option<String>,
    cards: Vec<Card>,
    side: Option<Side>,
    batch: Option<ask::BatchSnap>,
}

#[derive(Deserialize)]
struct AskArg {
    text: String,
    target: String,
}

#[derive(Deserialize)]
struct Name {
    name: Option<String>,
}

#[derive(Deserialize)]
struct Key {
    key: String,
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
            .on("ask", on(&me, |this, p: AskArg, _, cx| this.ask(p.text, AskTarget::from_key(&p.target), cx)))
            .on("device", on(&me, |this, p: Value, _, cx| {
                if let Some(d) = p.get("d").and_then(|d| d.as_str()).and_then(Device::from_id) {
                    this.toggle_device(d, cx);
                }
            }))
            .on("select", on(&me, |this, p: Name, _, cx| this.select(p.name, cx)))
            .on("full", on(&me, |this, _: Value, _, cx| {
                if let Some(n) = this.selected.clone() {
                    this.fullscreen(&n, cx);
                }
            }))
            .on("run", on(&me, |this, _: Value, _, cx| {
                if let Some(n) = this.selected.clone() {
                    this.run(&n, cx);
                }
            }))
            .on("task", on(&me, |this, _: Value, _, cx| {
                if let Some(s) = this.selected_screen().cloned() {
                    this.make_task(s, cx);
                }
            }))
            .on("delete", on(&me, |this, _: Value, _, cx| {
                if let Some(n) = this.selected.clone() {
                    this.delete(n, cx);
                }
            }))
            .on("canvas", on(&me, |this, _: Value, _, cx| this.open_canvas(cx)))
            .on("open", on(&me, |this, p: Key, _, cx| {
                if screens::valid_name(&p.key) {
                    this.select(Some(p.key.clone()), cx);
                    this.focus(&p.key);
                }
            }))
            .on("batch_cancel", on(&me, |this, _: Value, _, cx| {
                if let Some(b) = this.batch.as_mut() {
                    b.cancel = true;
                }
                cx.notify();
            }))
            .on("batch_close", on(&me, |this, _: Value, _, cx| {
                this.batch = None;
                this.push(cx);
                cx.notify();
            }))
    }
}

/// The list of a `<select>` opened in a page the app draws itself (Linux):
/// under the field at `at` (points, in the page's area); a click outside
/// it closes it.
fn options_list(pane: std::rc::Rc<WebPane>, (at, items): webview::PageOptions, cx: &App) -> AnyElement {
    let p = pal(cx);
    let close = pane.clone();
    let catcher = div().id("screens-options-outside").absolute().inset_0().occlude().on_mouse_down(MouseButton::Left, move |_, _, cx| {
        close.pick_option(None);
        cx.stop_propagation();
    });
    let rows = items.into_iter().enumerate().map(|(i, webview::OptionItem { label, group, enabled, selected })| {
        let pick = pane.clone();
        let row = div().id(("screens-option", i)).px_2().py(px(3.)).text_sm().whitespace_nowrap();
        if group {
            row.text_color(p.fg3).font_weight(FontWeight::SEMIBOLD).child(label)
        } else if !enabled {
            row.text_color(p.fg3).child(label)
        } else {
            row.text_color(if selected { p.accent } else { p.fg })
                .when(selected, |r| r.bg(p.sel))
                .hover(|r| r.bg(p.hover))
                .cursor_pointer()
                .on_mouse_down(MouseButton::Left, move |_, _, cx| {
                    pick.pick_option(Some(i));
                    cx.stop_propagation();
                })
                .child(label)
        }
    });
    let list = div()
        .id("screens-options")
        .min_w(at.size.width.max(px(120.)))
        .max_h(px(320.))
        .overflow_y_scroll()
        .occlude()
        .py_1()
        .rounded_md()
        .border_1()
        .border_color(p.line)
        .bg(p.raised)
        .shadow_md()
        .children(rows);
    // Over everything (a panel beside the canvas would cut it), kept in the
    // window; placed under the select, from the page's corner.
    let below = point(at.origin.x, at.origin.y + at.size.height);
    let list = deferred(anchored().position_mode(AnchoredPositionMode::Local).position(below).snap_to_window_with_margin(px(8.)).child(list)).with_priority(2);
    div().absolute().inset_0().child(catcher).child(list).into_any_element()
}

/// A link a screen may open in the browser: a web address or a mail address.
fn web_link(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:")) && !url.chars().any(char::is_control)
}
