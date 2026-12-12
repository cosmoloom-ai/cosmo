//! The Screens page's quick jobs, done by the default agent in one shot: a
//! "Generate" makes one screen per picked device, one after another, with
//! progress per device (as Diagrams' Generate makes one diagram per kind;
//! a failure is noted on its row and the next one starts), and a change
//! rewrites the selected screen. One quick job at a time: they all write
//! the screens' index.

use super::{ScreensPage, device_icon};
use crate::pages::ask::{self, BatchSnap, ItemState};
use crate::pages::{report, ws};
use crate::ui::*;
use cosmo_core::screens::{self, Device, Screen};
use cosmo_core::{pipeline, providers};
use gpui_kit::*;

/// The devices of one "Generate", made one after another in order.
pub(crate) struct Batch {
    /// What the user asked for.
    pub request: String,
    pub items: Vec<(Device, ItemState)>,
    /// Cancel the rest: the one being made finishes, the queued ones do not start.
    pub cancel: bool,
    pub running: bool,
}

/// A title for a screen not made yet: the request's start, cut at a word.
fn short_title(request: &str) -> String {
    let line = request.lines().find(|l| !l.trim().is_empty()).unwrap_or_default().trim();
    if line.chars().count() <= 60 {
        return line.to_string();
    }
    let cut: String = line.chars().take(60).collect();
    let cut = cut.rsplit_once(' ').map(|(a, _)| a).filter(|a| a.chars().count() >= 20).unwrap_or(&cut);
    format!("{}…", cut.trim_end_matches([',', '.', ';', ':']))
}

/// A screen designed off the UI thread that strays from the Manifest's
/// platform is kept and reported (`platform_warnings`).
static PLATFORM_WARNINGS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn check_platform(store: &cosmo_core::store::Store, title: &str, html: &str, device: Device) {
    use cosmo_core::manifest::platform;
    if let Some(w) = platform::check_html(html, device, &platform::platforms(store))
        && let Ok(mut all) = PLATFORM_WARNINGS.lock()
    {
        all.push(format!("{title}: {w}"));
    }
}

impl ScreensPage {
    /// Intent, requirements, the Manifest's platform and rules.
    fn context(&self, cx: &App) -> String {
        ws(&self.state, cx).map(|w| pipeline::design_context(&w.store)).unwrap_or_default()
    }

    /// Notices for screens that strayed from the Manifest's platform since
    /// the last call (a later notice replaces an earlier one, so they go last).
    fn platform_warnings(&self, cx: &mut Context<Self>) {
        let found: Vec<String> = PLATFORM_WARNINGS.lock().map(|mut w| std::mem::take(&mut *w)).unwrap_or_default();
        if found.is_empty() {
            return;
        }
        self.state.update(cx, |s, cx| {
            s.toast(found.join("\n"), true);
            cx.notify();
        });
    }

    /// A quick job is running: say so (the request stays in the field).
    fn quick_busy(&self, cx: &mut Context<Self>) -> bool {
        let busy = self.batch.as_ref().is_some_and(|b| b.running) || self.revising.is_some();
        if busy {
            report::<()>(&self.state, Err(anyhow::anyhow!(t("screens.wait"))), None, cx);
        }
        busy
    }

    /// "Generate": a new screen for each picked device. False when it did
    /// not start.
    pub(super) fn create_quick(&mut self, request: String, cx: &mut Context<Self>) -> bool {
        if self.quick_busy(cx) || ws(&self.state, cx).is_none() {
            return false;
        }
        self.batch = Some(Batch { request, items: self.devices.iter().map(|d| (*d, ItemState::Queued)).collect(), cancel: false, running: true });
        self.push(cx);
        cx.notify();
        cx.spawn(async move |this, cx| {
            loop {
                let Ok(Some((ix, job))) = this.update(cx, |this, cx| this.next_item(cx)) else { break };
                let res = match job {
                    Some(job) => job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted"))),
                    None => Err(anyhow::anyhow!("no workspace")),
                };
                if this.update(cx, |this, cx| this.finish_item(ix, res, cx)).is_err() {
                    return;
                }
            }
            let _ = this.update(cx, |this, cx| this.finish_batch(cx));
        })
        .detach();
        true
    }

    /// Start the next queued device (none when cancelled or all made).
    #[allow(clippy::type_complexity)]
    fn next_item(&mut self, cx: &mut Context<Self>) -> Option<(usize, Option<Task<Option<anyhow::Result<Screen>>>>)> {
        let b = self.batch.as_mut()?;
        if b.cancel {
            for it in b.items.iter_mut().filter(|it| it.1 == ItemState::Queued) {
                it.1 = ItemState::Cancelled;
            }
            return None;
        }
        let ix = b.items.iter().position(|it| it.1 == ItemState::Queued)?;
        b.items[ix].1 = ItemState::Generating;
        let (device, request, several) = (b.items[ix].0, b.request.clone(), b.items.len() > 1);
        self.push(cx);
        cx.notify();
        Some((ix, self.generate_one(device, &request, several, cx)))
    }

    /// One screen for `device`, designed and saved off the UI thread. Its
    /// title is the page's `<title>`; with several devices its name says
    /// which one it is for; it never replaces another screen.
    fn generate_one(&self, device: Device, request: &str, several: bool, cx: &mut Context<Self>) -> Option<Task<Option<anyhow::Result<Screen>>>> {
        let w = ws(&self.state, cx)?;
        let settings = self.state.read(cx).config.oneshot_provider();
        let prompt = screens::prompt(request, device, &self.context(cx), None, &self.screens);
        let fallback = short_title(request);
        let request = request.to_string();
        Some(blocking(cx, move || {
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let html = screens::extract_html(&reply)?;
            let title = screens::html_title(&html).unwrap_or(fallback);
            let base = screens::name_for(&title);
            let base = if several { format!("{base}-{}", device.id()) } else { base };
            let name = screens::unique_name(&w.store, &base);
            check_platform(&w.store, &title, &html, device);
            screens::save(&w.store, Screen { name, title, prompt: request, device, ..Default::default() }, &html)
        }))
    }

    fn finish_item(&mut self, ix: usize, res: anyhow::Result<Screen>, cx: &mut Context<Self>) {
        let state = match res {
            Ok(s) => ItemState::Done(s.name),
            Err(e) => ItemState::Failed(format!("{e}")),
        };
        if let Some(it) = self.batch.as_mut().and_then(|b| b.items.get_mut(ix)) {
            it.1 = state;
        }
        // The new screen joins the canvas (and its dashed frame goes).
        self.reload(cx);
    }

    fn finish_batch(&mut self, cx: &mut Context<Self>) {
        let Some(b) = self.batch.as_mut() else { return };
        b.running = false;
        let total = b.items.len();
        let made: Vec<String> = b.items.iter().filter_map(|it| if let ItemState::Done(k) = &it.1 { Some(k.clone()) } else { None }).collect();
        // One device: the screen is selected, or its error shows; no list stays.
        if total == 1 {
            let item = b.items[0].1.clone();
            self.batch = None;
            match item {
                ItemState::Done(name) => {
                    report(&self.state, Ok(()), Some(t("screens.ready")), cx);
                    self.reload(cx);
                    self.select(Some(name.clone()), cx);
                    self.focus(&name);
                }
                ItemState::Failed(e) => {
                    report::<()>(&self.state, Err(anyhow::anyhow!(e)), None, cx);
                }
                _ => {}
            }
            self.platform_warnings(cx);
            self.push(cx);
            cx.notify();
            return;
        }
        let msg = if made.len() == total { tf("screens.batch_done", &[("n", &total.to_string())]) } else { tf("screens.batch_some", &[("n", &made.len().to_string()), ("total", &total.to_string())]) };
        self.state.update(cx, |s, cx| {
            s.toast(msg, made.is_empty());
            cx.notify();
        });
        self.platform_warnings(cx);
        self.push(cx);
        if let Some(first) = made.first() {
            self.focus(first);
        }
        cx.notify();
    }

    /// A quick change to `s`: its page is designed again from the request,
    /// under the same name. False when it did not start.
    pub(super) fn revise_quick(&mut self, s: Screen, request: String, cx: &mut Context<Self>) -> bool {
        if self.quick_busy(cx) {
            return false;
        }
        let Some(w) = ws(&self.state, cx) else { return false };
        let settings = self.state.read(cx).config.oneshot_provider();
        let context = self.context(cx);
        let others: Vec<Screen> = self.screens.iter().filter(|o| o.name != s.name).cloned().collect();
        self.revising = Some(s.name.clone());
        self.push(cx);
        cx.notify();
        let job = blocking(cx, move || {
            let current = std::fs::read_to_string(screens::html_path(&w.store, &s.name))?;
            let prompt = screens::prompt(&request, s.device, &context, Some(&current), &others);
            let reply = providers::complete(&settings, "default", &prompt, &w.root)?;
            let html = screens::extract_html(&reply)?;
            check_platform(&w.store, &s.title, &html, s.device);
            screens::save(&w.store, s, &html)
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.revising = None;
                report(&this.state, res, Some(t("screens.revised")), cx);
                this.platform_warnings(cx);
                this.reload(cx);
            });
        })
        .detach();
        true
    }

    /// The screens being designed, as dashed frames on the canvas.
    pub(super) fn pending(&self) -> Vec<serde_json::Value> {
        let Some(b) = self.batch.as_ref() else { return vec![] };
        let title = short_title(&b.request);
        b.items
            .iter()
            .enumerate()
            .filter(|(_, it)| matches!(it.1, ItemState::Queued | ItemState::Generating))
            .map(|(i, (d, _))| {
                let (w, h) = d.size();
                serde_json::json!({ "key": format!("new-{i}"), "title": title, "device": d.id(), "deviceLabel": t(d.key()), "w": w, "h": h })
            })
            .collect()
    }

    /// Progress of a "Generate": one row per device.
    pub(super) fn batch_snap(&self) -> Option<BatchSnap> {
        let b = self.batch.as_ref()?;
        let title = short_title(&b.request);
        let rows = b.items.iter().map(|(d, st)| (device_icon(*d), t(d.key()), Some(title.clone()), st)).collect();
        Some(ask::batch_snap(if b.running { t("screens.batch_title") } else { t("nav.screens") }, b.running, b.cancel, rows))
    }
}

#[cfg(test)]
mod tests {
    use super::short_title;

    #[test]
    fn a_long_request_makes_a_short_title() {
        assert_eq!(short_title("Sign in"), "Sign in");
        let t = short_title("A dashboard that lists every order of the day with its status, the customer and the total, with filters");
        assert!(t.ends_with('…') && t.chars().count() <= 61, "{t}");
        assert_eq!(short_title("\n  Cart \nmore"), "Cart");
    }
}
