//! Mobile emulator pane (``): the screen of an
//! Android emulator or device (adb) or an iOS Simulator (macOS), refreshed
//! while the pane is open. A click on the screen taps there (Android); Back,
//! Home, Recent apps and Rotate send the hardware keys. The device can be
//! attached to the workspace, so the agents' `cosmo emulator` commands use
//! it. Nothing is installed: without adb the pane says so.

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::emulator::{self as emu, Device, Platform};
use gpui_kit::assets::IconName;
use gpui_kit::*;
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
        let poll = cx.spawn(async move |this, cx| {
            loop {
                if this.update(cx, |this, cx| this.capture(cx)).is_err() {
                    break;
                }
                cx.background_executor().timer(Duration::from_millis(1200)).await;
            }
        });
        let mut this = Self { state, focus: cx.focus_handle(), devices: None, adb: true, device: None, screen: None, error: None, busy: false, landscape: false, bounds: Rc::new(Cell::new(None)), _poll: poll };
        this.load(cx);
        this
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
                            this.screen = Some((Arc::new(Image::from_bytes(ImageFormat::Png, bytes)), w, h));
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

    fn screen_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some((image, w, h)) = self.screen.clone() else {
            let msg = match (&self.devices, &self.device) {
                (None, _) => t("emulator.loading"),
                (Some(_), None) if !self.adb => t("emulator.no_adb"),
                (Some(_), None) => t("emulator.no_devices"),
                _ => self.error.clone().unwrap_or_else(|| t("emulator.loading")),
            };
            return div().flex_1().child(empty(IconName::Smartphone, msg, "", cx)).into_any_element();
        };
        // The screen at its aspect ratio, at most 520 px tall.
        let height = 520f32;
        let width = height * w as f32 / h.max(1) as f32;
        let cell = self.bounds.clone();
        let ios = self.device.as_ref().is_some_and(|d| d.platform == Platform::Ios);
        div()
            .flex_1()
            .flex()
            .justify_center()
            .items_center()
            .child(
                div()
                    .id("emu-screen")
                    .relative()
                    .w(px(width))
                    .h(px(height))
                    .rounded(px(12.))
                    .overflow_hidden()
                    .border_1()
                    .border_color(p.line_strong)
                    .when(!ios, |d| d.cursor_pointer())
                    .child(img(image).size_full().object_fit(ObjectFit::Contain))
                    .child(canvas(move |b, _, _| cell.set(Some(b)), |_, _, _, _| {}).absolute().inset_0())
                    .when(!ios, |d| {
                        d.on_mouse_down(
                            MouseButton::Left,
                            cx.listener(|this, ev: &MouseDownEvent, _, cx| {
                                if let Some(b) = this.bounds.get() {
                                    let x = f32::from(ev.position.x - b.origin.x) / f32::from(b.size.width);
                                    let y = f32::from(ev.position.y - b.origin.y) / f32::from(b.size.height);
                                    if (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y) {
                                        this.send("tap", json!({ "x": x, "y": y }), cx);
                                    }
                                }
                            }),
                        )
                    }),
            )
            .into_any_element()
    }
}

impl Render for EmulatorPane {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let mut picker = segmented(cx);
        for (i, d) in self.devices.clone().unwrap_or_default().into_iter().enumerate() {
            let on = self.device.as_ref().is_some_and(|x| x.id == d.id);
            let label = format!("{} · {}", d.name, if d.platform == Platform::Ios { "iOS" } else { "Android" });
            picker = picker.child(seg(("emu-dev", i), label, on, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.device = Some(d.clone());
                this.screen = None;
                this.capture(cx);
                cx.notify();
            })));
        }
        let android = self.device.as_ref().is_some_and(|d| d.platform == Platform::Android);
        let controls = row()
            .gap(px(6.))
            .px(px(16.))
            .py(px(8.))
            .border_t_1()
            .border_color(p.sheet_line)
            .when(android, |r| {
                r.child(btn_icon("emu-back", IconName::ArrowLeft, t("emulator.back"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.send("key", json!({ "key": "back" }), cx))))
                    .child(btn_icon("emu-home", IconName::House, t("emulator.home"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.send("key", json!({ "key": "home" }), cx))))
                    .child(btn_icon("emu-recents", IconName::LayoutGrid, t("emulator.recents"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.send("key", json!({ "key": "app_switch" }), cx))))
                    .child(btn_icon("emu-rotate", IconName::RotateCw, t("emulator.rotate"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.landscape = !this.landscape;
                        let o = if this.landscape { "landscape_left" } else { "portrait" };
                        this.send("rotate", json!({ "orientation": o }), cx);
                    })))
            })
            .when(!android && self.device.is_some(), |r| r.child(muted(t("emulator.ios_view"), cx)))
            .child(div().flex_1())
            .children(self.error.clone().map(|e| div().text_size(px(12.)).text_color(p.st_err).truncate().max_w(px(260.)).child(e)))
            .when(self.device.is_some(), |r| r.child(btn("emu-attach", t("emulator.attach"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.attach(cx)))));
        modal(cx)
            .id("emulator")
            .w(px(560.))
            .h(px(720.))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.emit(EmulatorEvent::Close);
                }
            }))
            .child(modal_header(
                t("emulator.title"),
                Some(ico(IconName::Smartphone, 16., p.accent_text).into_any_element()),
                None,
                icon_button_sized("emu-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(EmulatorEvent::Close))),
                cx,
            ))
            .child(div().id("emu-devices").flex_none().px(px(16.)).py(px(8.)).overflow_x_scroll().child(picker))
            .child(self.screen_view(cx))
            .child(controls)
            .child(div().px(px(16.)).pb(px(8.)).child(muted(t("emulator.tap_hint"), cx)))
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
