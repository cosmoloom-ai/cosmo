//! Mobile emulator pane (``): the screen of an
//! Android emulator or device (adb) or an iOS Simulator (macOS), refreshed
//! while the pane is open. A click on the screen taps there (Android); Back,
//! Home, Recent apps and Rotate send the hardware keys. The device can be
//! attached to the workspace, so the agents' `cosmo emulator` commands use
//! it. Nothing is installed: without adb the pane says so.

use crate::i18n::t;
use crate::state::AppState;
use crate::ui::blocking;
use cosmo_core::emulator::{self as emu, Device, Platform};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use serde::Serialize;
use serde_json::json;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

actions!(
    cosmo,
    [
        /// Mobile emulator pane.
        ShowEmulator
    ]
);

pub enum EmulatorEvent {
    Close,
}

impl EventEmitter<EmulatorEvent> for EmulatorPane {}

pub struct EmulatorPane {
    state: Entity<AppState>,
    focus: FocusHandle,
    /// `None` while looking.
    devices: Option<Vec<Device>>,
    adb: bool,
    device: Option<Device>,
    screen: Option<(Arc<Image>, u32, u32)>,
    error: Option<String>,
    busy: bool,
    landscape: bool,
    bounds: Rc<Cell<Option<Bounds<Pixels>>>>,
    _poll: Task<()>,
}

/// A PNG's size from its header.
pub fn png_size(b: &[u8]) -> Option<(u32, u32)> {
    if b.len() < 24 || !b.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    let w = u32::from_be_bytes(b[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(b[20..24].try_into().ok()?);
    Some((w, h))
}

impl EmulatorPane {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        register_screen(cx.entity().downgrade(), cx);
        let poll = cx.spawn(async move |this, cx| {
            loop {
                if this.update(cx, |this, cx| this.capture(cx)).is_err() {
                    break;
                }
                cx.background_executor().timer(Duration::from_millis(1200)).await;
            }
        });
        cx.on_release(|this, cx| this.set_screen(None, cx)).detach();
        let mut this = Self { state, focus: cx.focus_handle(), devices: None, adb: true, device: None, screen: None, error: None, busy: false, landscape: false, bounds: Rc::new(Cell::new(None)), _poll: poll };
        this.load(cx);
        this
    }

    /// Show another screenshot (or none). GPUI keeps every decoded picture
    /// until it is released, and a new one comes every 1.2 s: the one
    /// replaced is released at once.
    fn set_screen(&mut self, screen: Option<(Arc<Image>, u32, u32)>, cx: &mut App) {
        if let Some((image, _, _)) = &screen {
            image.claim_asset(cx);
        }
        if let Some((old, _, _)) = std::mem::replace(&mut self.screen, screen) {
            old.release_asset(cx);
        }
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }

    fn root(&self, cx: &App) -> String {
        self.state.read(cx).ws.as_ref().map(|w| w.root.display().to_string()).unwrap_or_default()
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        let root = self.root(cx);
        let job = blocking(cx, move || (emu::devices(), emu::adb().is_some(), emu::attached(&root)));
        cx.spawn(async move |this, cx| {
            if let Some((list, adb, mine)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    let running: Vec<&Device> = list.iter().filter(|d| d.state == "device" || d.state == "Booted").collect();
                    this.device = mine.filter(|m| list.iter().any(|d| d.id == m.id)).or_else(|| running.first().map(|d| (*d).clone()));
                    this.devices = Some(list);
                    this.adb = adb;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn capture(&mut self, cx: &mut Context<Self>) {
        let Some(d) = self.device.clone() else { return };
        if self.busy {
            return;
        }
        self.busy = true;
        let job = blocking(cx, move || emu::screenshot(&d).map_err(|e| e.message).and_then(|p| std::fs::read(p).map_err(|e| e.to_string())));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                match res {
                    Some(Ok(bytes)) => {
                        if let Some((w, h)) = png_size(&bytes) {
                            this.set_screen(Some((Arc::new(Image::from_bytes(ImageFormat::Png, bytes)), w, h)), cx);
                            this.error = None;
                        }
                    }
                    Some(Err(e)) => this.error = Some(e),
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn send(&mut self, command: &'static str, params: serde_json::Value, cx: &mut Context<Self>) {
        let Some(d) = self.device.clone() else { return };
        let mut p = params;
        p["device"] = json!(d.id);
        let job = blocking(cx, move || emu::execute(command, &p));
        cx.spawn(async move |this, cx| {
            if let Some(Err(e)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.error = Some(e.message);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn attach(&mut self, cx: &mut Context<Self>) {
        let (Some(d), root) = (self.device.clone(), self.root(cx)) else { return };
        let job = blocking(cx, move || emu::execute("attach", &json!({ "device": d.id, "worktree": root })));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                match res {
                    Some(Ok(_)) => this.state.update(cx, |s, cx| {
                        s.toast(t("emulator.attached"), false);
                        cx.notify();
                    }),
                    Some(Err(e)) => this.error = Some(e.message),
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn handle(&mut self, msg: Msg, cx: &mut Context<Self>) {
        match msg {
            Msg::Device { i } => {
                if let Some(d) = self.devices.as_ref().and_then(|l| l.get(i)).cloned() {
                    self.device = Some(d);
                    self.set_screen(None, cx);
                    self.capture(cx);
                }
            }
            Msg::Key { key } => {
                let key = match key.as_str() {
                    "back" => "back",
                    "home" => "home",
                    _ => "app_switch",
                };
                self.send("key", json!({ "key": key }), cx);
            }
            Msg::Rotate => {
                self.landscape = !self.landscape;
                let o = if self.landscape { "landscape_left" } else { "portrait" };
                self.send("rotate", json!({ "orientation": o }), cx);
            }
            Msg::Attach => self.attach(cx),
            Msg::Close => return cx.emit(EmulatorEvent::Close),
        }
        cx.notify();
    }

    fn props(&self) -> Props {
        let msg = match (&self.devices, &self.device) {
            (None, _) => t("emulator.loading"),
            (Some(_), None) if !self.adb => t("emulator.no_adb"),
            (Some(_), None) => t("emulator.no_devices"),
            _ => self.error.clone().unwrap_or_else(|| t("emulator.loading")),
        };
        Props {
            devices: self
                .devices
                .clone()
                .unwrap_or_default()
                .into_iter()
                .map(|d| DeviceProps { on: self.device.as_ref().is_some_and(|x| x.id == d.id), label: format!("{} \u{b7} {}", d.name, if d.platform == Platform::Ios { "iOS" } else { "Android" }) })
                .collect(),
            has_device: self.device.is_some(),
            android: self.device.as_ref().is_some_and(|d| d.platform == Platform::Android),
            error: self.error.clone(),
            screen: self.screen.as_ref().map(|(_, w, h)| (*w, *h)),
            msg,
            vh: 0.,
        }
    }
}

/// What the pane's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Device { i: usize },
    Key { key: String },
    Rotate,
    Attach,
    Close,
}

#[derive(Serialize)]
struct DeviceProps {
    label: String,
    on: bool,
}

#[derive(Serialize)]
struct Props {
    devices: Vec<DeviceProps>,
    has_device: bool,
    android: bool,
    error: Option<String>,
    /// The last screenshot's size, when there is one.
    screen: Option<(u32, u32)>,
    /// What shows instead of a screen.
    msg: String,
    /// The window's height (the screen fits a short window).
    vh: f32,
}

/// The device's screen (`emu_screen`): the last screenshot; a press on it
/// taps there (Android).
fn register_screen(me: WeakEntity<EmulatorPane>, cx: &mut App) {
    crate::jsui::bridge::native(cx, "emu_screen", move |_, _, _, cx| {
        let Some(this) = me.upgrade() else { return Empty.into_any_element() };
        let (screen, cell, ios) = {
            let p = this.read(cx);
            (p.screen.clone(), p.bounds.clone(), p.device.as_ref().is_some_and(|d| d.platform == Platform::Ios))
        };
        let Some((image, _, _)) = screen else { return Empty.into_any_element() };
        let me = me.clone();
        div()
            .id("emu-screen")
            .relative()
            .size_full()
            .when(!ios, |d| d.cursor_pointer())
            .child(img(image).size_full().object_fit(ObjectFit::Contain))
            .child(canvas(move |b, _, _| cell.set(Some(b)), |_, _, _, _| {}).absolute().inset_0())
            .when(!ios, |d| {
                d.on_mouse_down(MouseButton::Left, move |ev: &MouseDownEvent, _, cx| {
                    let _ = me.update(cx, |this, cx| {
                        if let Some(b) = this.bounds.get() {
                            let x = f32::from(ev.position.x - b.origin.x) / f32::from(b.size.width);
                            let y = f32::from(ev.position.y - b.origin.y) / f32::from(b.size.height);
                            if (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y) {
                                this.send("tap", json!({ "x": x, "y": y }), cx);
                            }
                        }
                    });
                })
            })
            .into_any_element()
    });
}

impl Render for EmulatorPane {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put_focus("emulator", &self.focus);
        let mut props = self.props();
        props.vh = f32::from(window.viewport_size().height).round();
        let me = cx.entity().downgrade();
        crate::jsui::surface("emulator", "emulator-surface").props(props).on("do", move |v, _, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("emulator: {e}")),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::png_size;

    #[test]
    fn png_sizes_come_from_the_header() {
        let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        b.extend(1080u32.to_be_bytes());
        b.extend(2400u32.to_be_bytes());
        assert_eq!(png_size(&b), Some((1080, 2400)));
        assert_eq!(png_size(b"nope"), None);
    }
}
