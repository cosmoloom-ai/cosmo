//! The window as one script surface (`ui/surfaces/app.js`). `CosmoApp`
//! stays the controller: its state, actions, timers and the needs and
//! notices logic are Rust; its render hands the script the window's props
//! (the strip, the toasts, the status bar, the sidebar's slide, the welcome
//! screen, a feature tip) and one `do` callback, and the script lays the
//! window out: sidebar column, strip, sheet with the page, status bar,
//! Inbox drawer, bell panel, the overlay layer and the toasts.
//!
//! * The open overlay is a topic (`app.overlay`: which one, where its
//!   dialog sits, whether a click outside closes it, and a number per
//!   opening so its enter animation plays again); the script draws its
//!   scrim and animations, Rust keeps the overlay's controller.
//! * Rust views the script places are the `app_view` native: `{ part }`
//!   names the sidebar, the page (`place`), the overlay's controller, the
//!   bell panel, the Inbox drawer, the floating terminal, the confirm
//!   dialogs, an agent's sign-in, the What's new notes, onboarding and the
//!   pet.

use super::*;
use crate::jsui::bridge;
use serde::{Deserialize, Serialize};

/// The overlay on screen (`app.overlay` topic).
#[derive(Clone, Serialize)]
struct OverlaySnapshot {
    kind: &'static str,
    /// Space above the dialog in a tall window (the script lifts it in a
    /// short one).
    top: f32,
    /// A click on the scrim closes it (not Settings: a missed resize drag
    /// or a stray click must not throw away what is being set).
    closable: bool,
    /// Counts openings: each one plays the enter animation.
    n: u64,
}

impl Overlay {
    fn kind(&self) -> &'static str {
        match self {
            Overlay::Palette(_) => "palette",
            Overlay::Launcher(_) => "launcher",
            Overlay::Settings(_) => "settings",
            Overlay::Crew(_) => "crew",
            Overlay::Worktree(_) => "worktree",
            Overlay::Keymap(_) => "keymap",
            Overlay::Ports(_) => "ports",
            Overlay::Board(_) => "board",
            Overlay::Resources(_) => "resources",
            Overlay::Emulator(_) => "emulator",
        }
    }

    fn top(&self) -> f32 {
        match self {
            Overlay::Palette(_) | Overlay::Resources(_) => 96.,
            Overlay::Launcher(_) => 112.,
            Overlay::Settings(_) | Overlay::Crew(_) | Overlay::Keymap(_) | Overlay::Ports(_) => 120.,
            Overlay::Worktree(_) => 140.,
            Overlay::Board(_) | Overlay::Emulator(_) => 72.,
        }
    }

    /// Where the keyboard goes back inside the dialog (when the element
    /// that had it went away): the dialog's own focus point.
    fn focus_target(&self, cx: &App) -> Option<FocusHandle> {
        match self {
            Overlay::Palette(v) => Some(v.read(cx).input_focus(cx)),
            Overlay::Launcher(v) => Some(v.read(cx).focus_target(cx)),
            Overlay::Crew(v) => Some(v.read(cx).focus_target(cx)),
            Overlay::Worktree(v) => Some(v.read(cx).focus_target(cx)),
            Overlay::Board(v) => Some(v.read(cx).focus_target()),
            Overlay::Resources(v) => Some(v.read(cx).focus_target()),
            Overlay::Emulator(v) => Some(v.read(cx).focus_target()),
            Overlay::Settings(_) | Overlay::Keymap(_) | Overlay::Ports(_) => None,
        }
    }

    fn view(&self) -> AnyView {
        match self {
            Overlay::Palette(v) => v.clone().into(),
            Overlay::Launcher(v) => v.clone().into(),
            Overlay::Settings(v) => v.clone().into(),
            Overlay::Crew(v) => v.clone().into(),
            Overlay::Worktree(v) => v.clone().into(),
            Overlay::Keymap(v) => v.clone().into(),
            Overlay::Ports(v) => v.clone().into(),
            Overlay::Board(v) => v.clone().into(),
            Overlay::Resources(v) => v.clone().into(),
            Overlay::Emulator(v) => v.clone().into(),
        }
    }
}

/// The layers that close with an animation: what was open at the last
/// frame, and what is closing now (still drawn while it fades out, for
/// [`motion::QUICK`]: closing is quicker than opening). Each closing
/// carries its number, so the timer that ends it leaves a later one alone.
#[derive(Default)]
pub(super) struct Layers {
    inbox: bool,
    bell: Option<Entity<NoticePanel>>,
    overlay: Option<(AnyView, OverlaySnapshot)>,
    inbox_out: Option<u32>,
    bell_out: Option<(Entity<NoticePanel>, u32)>,
    overlay_out: Option<(AnyView, OverlaySnapshot, u32)>,
    n: u32,
}

/// The sidebar's column while it slides (`side.anim`).
#[derive(Serialize)]
struct SideAnim {
    /// The toggle that started it (its animation's key).
    toggle: u32,
    opening: bool,
    /// The sidebar's width, which the column runs to or from.
    width: f32,
}

#[derive(Serialize)]
struct Side {
    hidden: bool,
    anim: Option<SideAnim>,
}

#[derive(Serialize)]
struct Recent {
    name: String,
    path: String,
}

/// The welcome screen (no workspace open).
#[derive(Serialize)]
struct Welcome {
    recent: Vec<Recent>,
    /// The Open folder shortcut, as the user has it.
    keys: Option<String>,
}

/// One toast card (`ui/surfaces/toasts.js`).
#[derive(Serialize)]
struct NeedCard {
    /// Names the toast ([`need_key`]): a click sends it back
    /// (`toasts.open`), so a card that moved or went meanwhile is not
    /// mistaken for the one now in its place.
    key: String,
    title: String,
    sub: String,
    status: &'static str,
}

#[derive(Serialize)]
struct Notice {
    key: String,
    text: String,
    error: bool,
}

#[derive(Serialize)]
struct ToastsProps {
    position: &'static str,
    needs: Vec<NeedCard>,
    simple: Option<Notice>,
}

/// Everything the window's script draws from Rust state (compared every
/// frame; a change re-renders the script).
#[derive(Serialize)]
struct RootProps {
    has_ws: bool,
    /// The window's height (a dialog moves up in a short window).
    vh: f32,
    welcome: Option<Welcome>,
    /// The welcome screen's strip, or the strip over the sheet.
    wstrip: Option<crate::shell::StripView>,
    strip: Option<crate::shell::StripView>,
    side: Side,
    /// The page's enter animation per kind of place (`None`: none).
    place_motion: Option<&'static str>,
    toasts: ToastsProps,
    /// The status bar (`None`: hidden in Settings).
    status: Option<crate::status_bar::BarProps>,
    inbox_open: bool,
    bell_open: bool,
    /// Closing: drawn while they fade out.
    inbox_leaving: bool,
    bell_leaving: bool,
    overlay_leaving: Option<OverlaySnapshot>,
    /// What's new: the version whose notes show.
    whats_new: Option<String>,
    tip: Option<crate::tips::Props>,
}

/// A toast's key: what its card sends back when clicked.
fn need_key(n: &NeedToast) -> String {
    format!("{}-{}", n.item_id, n.run_id.as_deref().unwrap_or_default())
}

/// The toast a card's click names (none when it went meanwhile).
fn need_by_key<'a>(needs: &'a [NeedToast], key: &str) -> Option<&'a NeedToast> {
    needs.iter().find(|n| need_key(n) == key)
}

/// A click in the window's script (`do` callback).
#[derive(Deserialize)]
struct Op {
    op: String,
    #[serde(default)]
    index: usize,
    #[serde(default)]
    id: String,
}

impl CosmoApp {
    /// The `app.overlay` topic and the `app_view` native, once per app.
    pub(super) fn register_root(cx: &mut Context<Self>) {
        let me = cx.weak_entity();
        let read = me.clone();
        bridge::topic(cx, "app.overlay", move |cx| read.upgrade().and_then(|a| a.read(cx).overlay_snapshot()));
        let entity = cx.entity();
        bridge::watch(cx, "app.overlay", &entity);
        bridge::native(cx, "app_view", move |props, _, window, cx| {
            let part = props.get("part").and_then(|p| p.as_str()).unwrap_or_default().to_string();
            me.update(cx, |this, cx| this.part(&part, window, cx)).ok().flatten().unwrap_or_else(|| Empty.into_any_element())
        });
    }

    fn overlay_snapshot(&self) -> Option<OverlaySnapshot> {
        let o = self.overlay.as_ref()?;
        Some(OverlaySnapshot { kind: o.kind(), top: o.top(), closable: !matches!(o, Overlay::Settings(_)), n: self.overlay_n })
    }

    /// The element with the keyboard went away (a dialog, a panel, a field
    /// that closed without handing it back): the closest focusable element
    /// around it takes it, else the top layer (onboarding, the open
    /// dialog), else the app, so the keys keep working.
    pub(super) fn focus_lost(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let target = window
            .focus_lost_restore_target(cx)
            .or_else(|| self.onboarding.as_ref().map(|o| o.read(cx).focus_target()))
            .or_else(|| self.overlay.as_ref().and_then(|o| o.focus_target(cx)))
            .unwrap_or_else(|| self.focus_handle.clone());
        window.focus(&target, cx);
    }

    /// Open `o` (in place of the one open).
    pub(super) fn set_overlay(&mut self, o: Overlay, cx: &mut Context<Self>) {
        self.overlay = Some(o);
        self.overlay_n += 1;
        cx.notify();
    }

    /// The window's script with this frame's props.
    pub(super) fn root(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let props = crate::jsui::prof::time("app.root_props", || self.root_props(window, cx));
        let me = cx.entity().downgrade();
        crate::jsui::surface("app", "app").props(props).on("do", move |v, window, cx| match serde_json::from_value::<Op>(v) {
            Ok(op) => {
                let _ = me.update(cx, |this, cx| this.op(op, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("app: {e}")),
        })
    }

    /// Note what closed since the last frame: it fades out before it goes
    /// (not with reduced motion, nor in tests, which expect it gone at once).
    fn track_layers(&mut self, cx: &mut Context<Self>) {
        let mut closed = false;
        let animate = !cfg!(test) && !cx.reduce_motion();
        let l = &mut self.layers;
        if self.inbox {
            l.inbox_out = None;
        } else if l.inbox {
            l.n += 1;
            l.inbox_out = Some(l.n);
            closed = true;
        }
        l.inbox = self.inbox;
        match (&self.bell, l.bell.take()) {
            (Some(b), _) => {
                l.bell_out = None;
                l.bell = Some(b.clone());
            }
            (None, Some(old)) => {
                l.n += 1;
                l.bell_out = Some((old, l.n));
                closed = true;
            }
            (None, None) => {}
        }
        let now = self.overlay.as_ref().map(|o| o.view());
        match (now, self.overlay_snapshot(), self.layers.overlay.take()) {
            (Some(view), Some(snap), _) => {
                self.layers.overlay_out = None;
                self.layers.overlay = Some((view, snap));
            }
            (None, _, Some((view, snap))) => {
                self.layers.n += 1;
                self.layers.overlay_out = Some((view, snap, self.layers.n));
                closed = true;
            }
            _ => {}
        }
        if !closed {
            return;
        }
        if !animate {
            let l = &mut self.layers;
            (l.inbox_out, l.bell_out, l.overlay_out) = (None, None, None);
            return;
        }
        let n = self.layers.n;
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(motion::QUICK + 40)).await;
            let _ = this.update(cx, |this, cx| {
                let l = &mut this.layers;
                if l.inbox_out.is_some_and(|k| k <= n) {
                    l.inbox_out = None;
                }
                if l.bell_out.as_ref().is_some_and(|(_, k)| *k <= n) {
                    l.bell_out = None;
                }
                if l.overlay_out.as_ref().is_some_and(|(_, _, k)| *k <= n) {
                    l.overlay_out = None;
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn root_props(&mut self, window: &mut Window, cx: &mut Context<Self>) -> RootProps {
        self.track_layers(cx);
        let has_ws = self.has_ws(cx);
        let s = self.state.read(cx);
        let welcome = (!has_ws).then(|| Welcome {
            recent: s
                .config
                .recent
                .iter()
                .map(|p| Recent { name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), path: p.display().to_string() })
                .collect(),
            keys: crate::tips::keys_of("app.openFolder"),
        });
        let show_status = has_ws && s.prefs.status_bar;
        let place_motion = place_motion_key(s.place);
        let strip = has_ws.then(|| {
            crate::shell::strip_view(
                StripProps {
                    welcome: false,
                    crumbs: self.crumbs(cx),
                    side_hidden: self.sidebar_hidden,
                    side_toggles: self.side_toggles,
                    side_sliding: self.side_anim.is_some(),
                    unread: self.history.read(cx).unread(),
                    bell_open: self.bell.is_some(),
                    // Open items of every workspace, not only the one on screen.
                    inbox: self.state.read(cx).inbox_total(),
                    inbox_open: self.inbox,
                },
                window,
            )
        });
        let wstrip = (!has_ws).then(|| crate::shell::strip_view(StripProps { welcome: true, ..Default::default() }, window));
        let anim = self.side_anim.map(|toggle| SideAnim { toggle, opening: !self.sidebar_hidden, width: self.sidebar.read(cx).width(cx) });
        let status = show_status.then(|| self.status.update(cx, |b, cx| b.props(cx)));
        // The tip waits while anything is over the page (a dialog, the
        // Inbox drawer, the bell panel, a page's own layer such as Quick
        // Open, a menu) or a toast shows where it would, and on the pages
        // whose bottom is where one types (a session's message box, a
        // terminal's prompt): it would sit over them.
        let typing = {
            let s = self.state.read(cx);
            match s.place {
                Place::Agents => s.selected_run.is_some(),
                Place::Terminal | Place::Tabs => true,
                _ => false,
            }
        };
        let clear = !typing
            && !crate::ui::webview::covered_last_frame()
            && self.overlay.is_none() && self.onboarding.is_none() && self.whats_new.is_none() && !self.inbox && self.bell.is_none() && self.needs.is_empty() && self.state.read(cx).toast.is_none();
        let tip = crate::tips::props(&self.state, has_ws && clear, cx);
        RootProps {
            has_ws,
            vh: f32::from(window.viewport_size().height),
            welcome,
            wstrip,
            strip,
            side: Side { hidden: self.sidebar_hidden, anim },
            place_motion,
            toasts: self.toasts_props(cx),
            status,
            inbox_open: self.inbox,
            bell_open: self.bell.is_some(),
            inbox_leaving: self.layers.inbox_out.is_some(),
            bell_leaving: self.layers.bell_out.is_some(),
            overlay_leaving: self.layers.overlay_out.as_ref().map(|(_, s, _)| s.clone()),
            whats_new: self.whats_new.as_ref().map(|w| w.read(cx).version.clone()),
            tip,
        }
    }

    /// The toasts over the page: sessions that need the user or finished
    /// out of sight, and the one plain notice.
    fn toasts_props(&self, cx: &App) -> ToastsProps {
        let s = self.state.read(cx);
        let position = match s.prefs.notices.position {
            crate::prefs::ToastPosition::TopLeft => "top_left",
            crate::prefs::ToastPosition::TopRight => "top_right",
            crate::prefs::ToastPosition::BottomLeft => "bottom_left",
            crate::prefs::ToastPosition::BottomRight => "bottom_right",
        };
        let needs = self
            .needs
            .iter()
            .map(|n| NeedCard {
                key: need_key(n),
                title: n.title.clone(),
                sub: n.sub.clone(),
                status: if n.kind == ToastKind::Finished { "unseen" } else { "waiting" },
            })
            .collect();
        let simple = s.toast.clone().map(|(text, error)| Notice { key: format!("{error}-{text}"), text: text.to_string(), error });
        ToastsProps { position, needs, simple }
    }

    /// What the script asked for.
    fn op(&mut self, op: Op, window: &mut Window, cx: &mut Context<Self>) {
        match op.op.as_str() {
            "strip.show_side" => self.set_sidebar_hidden(false, cx),
            "strip.bell" => self.toggle_notifications(&ToggleNotifications, window, cx),
            "strip.inbox" => self.toggle_inbox(&ToggleInbox, window, cx),
            // Linux: the close button asks first while agents or terminals run.
            "strip.close" | "wstrip.close" => window.dispatch_action(Box::new(CloseWindow), cx),
            "toasts.open" => {
                if let Some(n) = need_by_key(&self.needs, &op.id) {
                    let (root, run, item) = (n.root.clone(), n.run_id.clone(), n.item_id.clone());
                    self.open_toast(root, run, item, cx);
                }
            }
            "status.awake" | "status.ports" | "status.resources" | "status.update" | "status.floating" => {
                use crate::status_bar::BarClick;
                let what = match op.op.as_str() {
                    "status.awake" => BarClick::Awake,
                    "status.ports" => BarClick::Ports,
                    "status.resources" => BarClick::Resources,
                    "status.floating" => BarClick::Floating,
                    _ => BarClick::Update,
                };
                self.status.update(cx, |b, cx| b.click(what, window, cx));
            }
            "tip.ok" => crate::tips::dismiss(&self.state, &op.id, cx),
            "close_overlay" => self.close_overlay(window, cx),
            "open_folder" => self.open_folder(&OpenFolder, window, cx),
            "open_recent" => {
                if let Some(path) = self.state.read(cx).config.recent.get(op.index).cloned() {
                    self.request_open(path, cx);
                }
            }
            "whats_new.close" => {
                if let Some(w) = self.whats_new.clone() {
                    w.update(cx, |w, cx| w.close(cx));
                }
            }
            "whats_new.page" => {
                if let Some(w) = &self.whats_new {
                    let page = w.read(cx).page();
                    cx.open_url(&page);
                }
            }
            other => cosmo_core::store::log_warn(&format!("app: unknown op `{other}`")),
        }
    }

    /// A Rust view or layer the script places (`app_view` native).
    fn part(&mut self, part: &str, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        match part {
            "sidebar" => Some(self.sidebar.clone().into_any_element()),
            "place" => self.has_ws(cx).then(|| self.place_view(window, cx).into_any_element()),
            "overlay" => self.overlay.as_ref().map(|o| o.view()).or_else(|| self.layers.overlay_out.as_ref().map(|(v, _, _)| v.clone())).map(|v| v.into_any_element()),
            "bell" => self.bell.clone().or_else(|| self.layers.bell_out.as_ref().map(|(b, _)| b.clone())).map(|b| b.into_any_element()),
            "inbox" => {
                let me = cx.entity().downgrade();
                (self.inbox || self.layers.inbox_out.is_some()).then(|| {
                    crate::jsui::surface("inbox", "inbox")
                        .on("close", move |_, window, cx| {
                            let _ = me.update(cx, |this, cx| {
                                this.inbox = false;
                                // The drawer (and its focused reply field) is gone: give
                                // the app the focus back, or no shortcut works until a click.
                                window.focus(&this.focus_handle, cx);
                                cx.notify();
                            });
                        })
                        .into_any_element()
                })
            }
            // Floating terminal (Ctrl+Alt+A), under the dialogs.
            "floating" => crate::ui::floating_terminal::render(window, cx),
            "dialogs" => Some(div().children(self.dialogs(window, cx)).into_any_element()),
            // An agent's sign-in, above every dialog (Settings opens it).
            "login" => crate::overlays::agent_login::render(window, cx),
            "whats_new" => {
                let w = self.whats_new.clone()?;
                Some(w.update(cx, |w, cx| w.body(cx)))
            }
            "onboarding" => self.onboarding.clone().map(|v| v.into_any_element()),
            // Pet companion (Settings › Appearance › Pet).
            "pet" => {
                // Not while a dialog, a menu, a layer, the Inbox or the bell panel is
                // over the window.
                let show = self.has_ws(cx) && self.overlay.is_none() && self.onboarding.is_none() && self.whats_new.is_none() && !self.inbox && self.bell.is_none() && !crate::ui::webview::covered_last_frame();
                crate::pet::overlay(&self.state, show, cx)
            }
            _ => None,
        }
    }

    /// The confirmations open over the window (each a full-window layer).
    fn dialogs(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        // Each pending confirmation, under an id of its own.
        let mut asks: Vec<(ElementId, AnyElement)> = vec![];
        if let Some(repo) = self.repo_offer.clone() {
            let name = repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| repo.display().to_string());
            let folder = self.state.read(cx).ws.as_ref().map(|w| w.name()).unwrap_or_default();
            asks.push((
                "ask-repo".into(),
                confirm_dialog(
                    Confirm {
                        title: t("wt.in_repo_title"),
                        body: tf("wt.in_repo_body", &[("folder", &folder), ("repo", &name)]),
                        action: tf("wt.open_repo", &[("repo", &name)]),
                        danger: false,
                    },
                    cx.listener(|this, _, _, cx| {
                        this.repo_offer = None;
                        cx.notify();
                    }),
                    cx.listener(move |this, _, _, cx| {
                        this.repo_offer = None;
                        this.request_open(repo.clone(), cx);
                    }),
                    window,
                    cx,
                )
                .into_any_element(),
            ));
        }
        if let Some(root) = self.close_ask.clone() {
            let busy = self.state.read(cx).busy(&root);
            let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| root.display().to_string());
            let body = match (busy.agents, busy.terminals) {
                (0, t) => tf("ws.close_body_terms", &[("name", &name), ("terminals", &t.to_string())]),
                (a, 0) => tf("ws.close_body_agents", &[("name", &name), ("agents", &a.to_string())]),
                (a, t) => tf("ws.close_body_both", &[("name", &name), ("agents", &a.to_string()), ("terminals", &t.to_string())]),
            };
            asks.push((
                format!("ask-close-{}", root.display()).into(),
                confirm_dialog(
                    Confirm { title: tf("ws.close_title", &[("name", &name)]), body, action: t("ws.close_stop"), danger: true },
                    cx.listener(|this, _, _, cx| {
                        this.close_ask = None;
                        cx.notify();
                    }),
                    cx.listener(move |this, _, _, cx| this.close_workspace(&root, cx)),
                    window,
                    cx,
                )
                .into_any_element(),
            ));
        }
        if let Some((root, id)) = self.remove_ask.clone() {
            let key = format!("ask-remove-{id}");
            asks.extend(self.remove_dialog(root, id, window, cx).map(|d| (key.into(), d)));
        }
        if let Some((root, code, n)) = self.trust_queue.first().cloned() {
            let key = format!("ask-trust-{}", root.display());
            asks.extend(self.trust_dialog(root, code, n, window, cx).map(|d| (key.into(), d)));
        }
        if let Some(quit) = self.quit_ask {
            asks.push(("ask-quit".into(), self.quit_dialog(quit, window, cx)));
        }
        if let Some(n) = self.stop_all_ask {
            asks.push(("ask-stop-all".into(), self.stop_all_dialog(n, window, cx)));
        }
        if self.quit_all_ask {
            asks.push(("ask-quit-all".into(), self.quit_all_dialog(window, cx)));
        }
        // One at a time: the last asked, which is the one drawn on top. Two
        // drawn together would share one script view (the same place among
        // the window's element ids), its props flipping between them every
        // frame. Under its own id, the next one comes as a fresh dialog,
        // which takes the keyboard.
        let mut out: Vec<AnyElement> = asks.pop().map(|(id, d)| div().id(id).child(d).into_any_element()).into_iter().collect();
        if let Some((path, text)) = self.crash.clone() {
            let me = cx.entity().downgrade();
            out.push(crate::crash::dialog(
                path,
                text,
                self.state.clone(),
                move |window, cx| {
                    let _ = me.update(cx, |this, cx| {
                        this.crash = None;
                        window.focus(&this.focus_handle, cx);
                        cx.notify();
                    });
                },
                window,
            ));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    // Not `super::*`: GPUI's `test` attribute would come with it.
    use super::{NeedToast, ToastKind, need_by_key, need_key};
    use std::path::PathBuf;
    use std::time::Instant;

    fn toast(item: &str, run: Option<&str>) -> NeedToast {
        NeedToast { root: PathBuf::from("/w"), kind: ToastKind::NeedsYou, item_id: item.into(), run_id: run.map(Into::into), title: String::new(), sub: String::new(), at: Instant::now() }
    }

    /// A toast's card names it by key: after the toast before it went, a
    /// click still opens the toast it showed, and one gone opens nothing.
    #[test]
    fn toasts_open_by_key_not_place() {
        let mut needs = vec![toast("", Some("run-a")), toast("item-b", Some("run-b")), toast("item-c", None)];
        let keys: Vec<String> = needs.iter().map(need_key).collect();
        assert_eq!(keys, ["-run-a", "item-b-run-b", "item-c-"]);
        needs.remove(0);
        assert_eq!(need_by_key(&needs, &keys[1]).map(|n| n.item_id.as_str()), Some("item-b"));
        assert_eq!(need_by_key(&needs, &keys[2]).map(|n| n.item_id.as_str()), Some("item-c"));
        assert!(need_by_key(&needs, &keys[0]).is_none(), "a toast gone opens nothing");
        assert!(need_by_key(&needs, "").is_none());
    }
}
