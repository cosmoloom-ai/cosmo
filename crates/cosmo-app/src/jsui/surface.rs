//! [`JsSurface`]: a script-drawn piece of UI placed anywhere in the Rust
//! tree. Each one is a script view (`ui/surfaces/<name>.js`) that lives
//! while the element is drawn, with the props and callbacks its call site
//! gives it every frame; then it waits in a pool for the next surface of the
//! same script (a script loads once per surface on screen at a time).

use super::bridge::{self, Handler};
use super::bundle::{self, Source};
use gpui_kit::*;
use gpui_shell::{ScriptView, ShellRuntime};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// The script runtime of the app (one per app, made on first use).
pub struct JsUi {
    pub runtime: Rc<ShellRuntime>,
    pub source: Source,
    /// Bumped when a dev folder's scripts change: surfaces load again.
    pub generation: u64,
    /// The last failed dev reload (shown over the surfaces).
    pub reload_error: Option<String>,
    /// Load and mount times so far (perf notes).
    pub loads: Vec<Duration>,
    /// How long making the runtime took (perf notes, in the UI tests).
    #[cfg(test)]
    pub start_time: Duration,
}

impl Global for JsUi {}

impl JsUi {
    pub fn ensure(cx: &mut App) -> anyhow::Result<()> {
        if cx.has_global::<JsUi>() {
            return Ok(());
        }
        Self::start(cx, Source::from_env(), true)
    }

    /// The runtime on `source`; a dev folder is watched when `watch`.
    pub(crate) fn start(cx: &mut App, source: Source, watch: bool) -> anyhow::Result<()> {
        #[cfg(test)]
        let started = Instant::now();
        gpui_shell::export_module(bridge::host_module()).map_err(|e| anyhow::anyhow!("{}", e.message()))?;
        let components = gpui_shell::components::components().map_err(|e| anyhow::anyhow!("{e:?}"))?;
        let runtime = ShellRuntime::new_with_components(cx, components)?;
        cosmo_core::perf::phase("ui: runtime made");
        // Declarations for editors, only into a source folder.
        runtime.set_editor_files(source.is_dev());
        if let Source::Dev(dir) = &source
            && watch
        {
            super::reload::start(dir.clone(), cx);
        }
        cx.set_global(JsUi {
            runtime,
            source,
            generation: 0,
            reload_error: None,
            loads: vec![],
            #[cfg(test)]
            start_time: started.elapsed(),
        });
        Ok(())
    }
}

/// Create the script view of surface `name` for surface id `sid`.
fn mount(name: &'static str, sid: u64, window: &mut Window, cx: &mut App) -> anyhow::Result<Entity<ScriptView>> {
    JsUi::ensure(cx)?;
    let started = Instant::now();
    let (runtime, source) = {
        let ui = cx.global::<JsUi>();
        (ui.runtime.clone(), ui.source.clone())
    };
    let loaded = {
        let entry = format!("surfaces/{name}.js");
        let staged = super::prof::time("load.stage", || bundle::stage(&source, &entry))?;
        let _s = super::prof::span("load.eval");
        runtime.load_application(&staged.dir, &entry)?
    };
    let inner = bridge::inner(cx);
    inner.mounting.set(Some(sid));
    let view = super::prof::time("load.mount", || runtime.mount_application(&loaded, window, cx));
    inner.mounting.set(None);
    let view = view?;
    cosmo_core::perf::phase(&format!("ui: {name} loaded"));
    cx.global_mut::<JsUi>().loads.push(started.elapsed());
    Ok(view)
}

/// One placed surface: its id in the bridge and its script view.
struct Slot {
    name: &'static str,
    sid: u64,
    view: Option<Entity<ScriptView>>,
    error: Option<String>,
    generation: u64,
}

impl Slot {
    fn new(name: &'static str, window: &mut Window, cx: &mut Context<Self>) -> Slot {
        let sid = bridge::new_surface(cx, name, window.window_handle());
        cx.on_release(move |_, cx| bridge::drop_surface(cx, sid)).detach();
        let mut slot = Slot { name, sid, view: None, error: None, generation: generation(cx) };
        slot.load(window, cx);
        slot
    }

    fn load(&mut self, window: &mut Window, cx: &mut App) {
        // Loaded again (dev): the new script view hears on a channel of
        // its own and needs no renew (`bridge::fresh_events`).
        let old = if self.view.is_some() { bridge::fresh_events(cx, self.sid) } else { None };
        match mount(self.name, self.sid, window, cx) {
            Ok(view) => {
                if let Some(e) = bridge::inner(cx).surfaces.borrow_mut().get_mut(&self.sid) {
                    e.view = Some(view.downgrade());
                }
                self.view = Some(view);
                self.error = None;
            }
            Err(e) => {
                if let Some(old) = old {
                    bridge::restore_events(cx, self.sid, old);
                }
                let msg = format!("{e:#}");
                cosmo_core::store::log_warn(&format!("ui script `{}`: {msg}", self.name));
                // A failed reload keeps the view that worked.
                self.error = Some(msg);
            }
        }
    }
}

fn generation(cx: &App) -> u64 {
    cx.try_global::<JsUi>().map(|u| u.generation).unwrap_or_default()
}

/// Slots whose surface went off screen, by window and script, for the next
/// surface of that script to take. Every load of a script is a new module
/// generation, which the script engine keeps for good, so a surface that
/// comes again (a dialog opened again, a place switched back to) takes a
/// slot from here: no load, and only as many slots as were ever on screen
/// at once.
#[derive(Default)]
struct Pool(HashMap<(AnyWindowHandle, &'static str), Vec<Entity<Slot>>>);
impl Global for Pool {}

/// A placed surface's hold on its slot, alive while the element is drawn
/// under its id (keyed state). It takes a pooled slot when there is one
/// (the script then starts afresh, as if loaded: `Surface.renew`) and gives
/// it back when the element goes.
struct Claim {
    slot: Entity<Slot>,
}

impl Claim {
    fn new(name: &'static str, window: &mut Window, cx: &mut Context<Self>) -> Claim {
        let here = window.window_handle();
        let open = cx.windows();
        let pool = cx.default_global::<Pool>();
        pool.0.retain(|(w, _), _| open.contains(w));
        let pooled = pool.0.get_mut(&(here, name)).and_then(|l| l.pop());
        let slot = match pooled {
            Some(slot) => {
                let sid = slot.read(cx).sid;
                bridge::renew(cx, sid);
                slot
            }
            None => cx.new(|cx| Slot::new(name, window, cx)),
        };
        cx.on_release(move |claim: &mut Claim, cx| {
            let slot = claim.slot.clone();
            let (sid, ok) = {
                let s = slot.read(cx);
                (s.sid, s.view.is_some() && s.error.is_none())
            };
            // A script that failed loads again next time.
            if ok {
                bridge::park(cx, sid);
                cx.default_global::<Pool>().0.entry((here, name)).or_default().push(slot);
            }
        })
        .detach();
        Claim { slot }
    }
}

/// A script-drawn surface. `name` picks `ui/surfaces/<name>.js`; `id`
/// keeps it (and its script view) while it is drawn under that id. When it
/// goes, its script view waits in a pool for the next surface of the same
/// script, which starts it afresh without loading it again.
#[derive(IntoElement)]
pub struct JsSurface {
    name: &'static str,
    id: ElementId,
    props: Value,
    handlers: Vec<(String, Handler)>,
}

/// Place surface `name` here (see [`JsSurface`]).
pub fn surface(name: &'static str, id: impl Into<ElementId>) -> JsSurface {
    JsSurface { name, id: id.into(), props: Value::Null, handlers: vec![] }
}

impl JsSurface {
    /// The call site's data, read by the script with `props()`.
    pub fn props(mut self, props: impl Serialize) -> Self {
        let _s = super::prof::span("surface.to_value");
        self.props = serde_json::to_value(props).unwrap_or(Value::Null);
        self
    }

    /// [`Self::props`] for props that are JSON already: taken as they are.
    /// `props` would copy them through serde, and a session's chat is a
    /// large value made on every draw.
    pub fn props_value(mut self, props: Value) -> Self {
        self.props = props;
        self
    }

    /// A callback the script runs with `emit(event, payload)`.
    pub fn on(mut self, event: &str, f: impl Fn(Value, &mut Window, &mut App) + 'static) -> Self {
        self.handlers.push((event.to_string(), Rc::new(f)));
        self
    }
}

impl RenderOnce for JsSurface {
    fn render(self, window: &mut Window, cx: &mut App) -> impl IntoElement {
        let name = self.name;
        let claim = window.use_keyed_state(self.id.clone(), cx, move |window, cx| Claim::new(name, window, cx));
        let slot = claim.read(cx).slot.clone();
        bridge::sync_theme(cx);
        // Scripts changed on disk (dev): load again; a broken save keeps the
        // view that worked and says why.
        let gen_now = generation(cx);
        if slot.read(cx).generation != gen_now {
            slot.update(cx, |s, cx| {
                s.generation = gen_now;
                s.load(window, cx);
            });
            let err = slot.read(cx).error.clone();
            cx.global_mut::<JsUi>().reload_error = err;
        }
        let (sid, view, error) = {
            let s = slot.read(cx);
            (s.sid, s.view.clone(), s.error.clone())
        };
        let inner = bridge::inner(cx);
        let _s = super::prof::span("surface.set_props");
        if bridge::set_props(&inner, sid, self.props, self.handlers)
            && let Some(v) = &view
        {
            v.update(cx, |v, _| v.invalidate());
        }
        match (view, error) {
            (Some(v), None) => v.into_any_element(),
            (Some(v), Some(e)) => div().relative().size_full().child(v).child(error_box(&e, cx).absolute().bottom_2().left_2()).into_any_element(),
            (None, e) => error_box(&e.unwrap_or_default(), cx).into_any_element(),
        }
    }
}

/// What a broken script says (never a crash).
fn error_box(msg: &str, cx: &App) -> Div {
    let p = crate::theme::pal(cx);
    div()
        .debug_selector(|| "jsui-error".into())
        .max_w(px(520.))
        .p(px(10.))
        .rounded(px(8.))
        .bg(p.st_err_soft)
        .text_color(p.st_err)
        .text_size(px(12.))
        .whitespace_normal()
        .child(format!("UI script error: {msg}"))
}
