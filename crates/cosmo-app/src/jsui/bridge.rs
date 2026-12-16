//! The Rust <-> script bridge: what a UI script may read, what it may ask
//! for, and how it hears about changes. One per app (a GPUI global).
//!
//! * **Topics** are read-only state snapshots, produced by Rust (typed through
//!   serde) and read by scripts with `state(topic)`. A snapshot is built once
//!   per change and shared by every surface; a topic is re-built only when a
//!   watched entity notifies (or [`changed`] is called) and a surface reads
//!   it, and surfaces re-render only when the new snapshot differs.
//! * **Actions** are named commands a script runs (`act(name, payload)`):
//!   they run in Rust, after the script's event handler returns, with the
//!   surface's window. **Queries** answer at once (`query(name, payload)`),
//!   with the app only.
//! * **Surface props and handlers** come from the Rust code that places a
//!   surface ([`super::JsSurface`]): props are that call site's data, handlers
//!   its callbacks (`emit(event, payload)` in the script).
//! * **Events**: a surface may `watch(topic)`; each change then reaches the
//!   script's handler as a task (where it may create retained state, such as
//!   a text field per item, which `render` may not).
//! * **Natives** are Rust elements a script places (`Native.new(id, {kind})`):
//!   heavy views (terminal, editor, diff) and small pieces drawn better in
//!   Rust (agent logos, clamped text).

use super::values::{to_host, to_json};
use futures::StreamExt as _;
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use gpui_kit::*;
use gpui_shell::{HostArguments, HostError, HostModule, HostValue, ScriptView};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

/// A callback a script reaches: payload, the surface's window, the app.
pub type Handler = Rc<dyn Fn(Value, &mut Window, &mut App)>;
type Producer = Rc<dyn Fn(&App) -> Value>;
type QueryFn = Rc<dyn Fn(Value, &mut App) -> Value>;
/// Builds a native element from the props a script gave it and the script
/// elements it was given as children (a native may wrap script content:
/// a drag source, a drop target, a context-menu area).
pub type NativeFn = Rc<dyn Fn(&HostValue, Vec<AnyElement>, &mut Window, &mut App) -> AnyElement>;

struct Topic {
    produce: Producer,
    /// The last snapshot, in both forms (`None`: stale, build on next read).
    cached: Option<(Value, HostValue)>,
    _watch: Vec<Subscription>,
}

pub(crate) struct SurfaceEntry {
    pub name: &'static str,
    pub view: Option<WeakEntity<ScriptView>>,
    pub window: AnyWindowHandle,
    pub props: Value,
    props_host: HostValue,
    pub handlers: HashMap<String, Handler>,
    /// Topics this surface's last render read (a change re-renders it).
    deps: HashSet<&'static str>,
    /// Topics this surface watches (a change is sent as an event).
    watched: HashSet<&'static str>,
    /// What the script hears (`next_event`): a watched topic's name, or an
    /// object a native posted (a text field's `change`, `enter`, ...).
    events: UnboundedSender<HostValue>,
    receiver: Arc<futures::lock::Mutex<UnboundedReceiver<HostValue>>>,
    /// Taken from the pool for a new surface ([`renew`]): the script starts
    /// afresh and draws nothing until it has.
    renewing: bool,
    /// Render when next drawn, whatever the props (a renewed surface).
    stale: bool,
    /// Off screen, waiting in the pool ([`park`]).
    pub parked: bool,
}

/// Counters for the perf notes (`stats()`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub snapshots_built: u64,
    pub snapshots_unchanged: u64,
    pub refreshes: u64,
    pub actions: u64,
    pub state_reads: u64,
}

#[derive(Default)]
pub(crate) struct Inner {
    topics: RefCell<HashMap<&'static str, Topic>>,
    actions: RefCell<HashMap<&'static str, Handler>>,
    queries: RefCell<HashMap<&'static str, QueryFn>>,
    natives: RefCell<HashMap<&'static str, NativeFn>>,
    pub(crate) surfaces: RefCell<HashMap<u64, SurfaceEntry>>,
    /// The surface whose script is being created (`surface_id()`).
    pub(crate) mounting: Cell<Option<u64>>,
    next_sid: Cell<u64>,
    theme_rev: Cell<u64>,
    stats: Cell<Stats>,
    /// Why scripts rendered, per cause (`topic:<name>`, `props:<surface>`):
    /// the perf notes say what a render was for.
    #[cfg(test)]
    causes: RefCell<std::collections::BTreeMap<String, u64>>,
}

struct BridgeGlobal(Rc<Inner>);
impl Global for BridgeGlobal {}

pub(crate) fn inner(cx: &mut App) -> Rc<Inner> {
    if !cx.has_global::<BridgeGlobal>() {
        cx.set_global(BridgeGlobal(Rc::default()));
        install_builtin_topics(cx);
    }
    cx.global::<BridgeGlobal>().0.clone()
}

fn try_inner(cx: &App) -> Option<Rc<Inner>> {
    cx.try_global::<BridgeGlobal>().map(|g| g.0.clone())
}

fn stat(inner: &Inner, f: impl FnOnce(&mut Stats)) {
    let mut s = inner.stats.get();
    f(&mut s);
    inner.stats.set(s);
}

/// What the bridge did so far (snapshots built, re-renders, actions).
#[cfg(test)] // Read by the UI tests and perf notes.
pub fn stats(cx: &App) -> Stats {
    try_inner(cx).map(|i| i.stats.get()).unwrap_or_default()
}

/// Count a script render asked for by `cause` (tests only).
#[cfg(test)]
fn cause(inner: &Inner, cause: impl FnOnce() -> String) {
    *inner.causes.borrow_mut().entry(cause()).or_default() += 1;
}
#[cfg(not(test))]
#[inline]
fn cause(_: &Inner, _: impl FnOnce() -> String) {}

/// The script renders asked for so far, by cause (`topic:<name>` per surface
/// refreshed, `props:<surface>` per changed props), and forget them.
#[cfg(test)]
pub fn take_causes(cx: &App) -> String {
    try_inner(cx).map(|i| std::mem::take(&mut *i.causes.borrow_mut()).into_iter().map(|(k, n)| format!("{k}={n}")).collect::<Vec<_>>().join(" ")).unwrap_or_default()
}

/// Every surface as `name#sid` with its pool state (tests' messages).
#[cfg(test)]
pub fn describe(cx: &App) -> String {
    let Some(i) = try_inner(cx) else { return String::new() };
    let mut v: Vec<String> = i.surfaces.borrow().iter().map(|(sid, s)| format!("{}#{sid}{}{}{}", s.name, if s.parked { " parked" } else { "" }, if s.renewing { " renewing" } else { "" }, if s.stale { " stale" } else { "" })).collect();
    v.sort();
    v.join(", ")
}

/// The props each surface named `name` was last given (the UI tests read
/// what a surface was told to draw: a find bar's "1 / 2").
#[cfg(test)]
pub fn props_of(cx: &App, name: &str) -> Vec<Value> {
    try_inner(cx).map(|i| i.surfaces.borrow().values().filter(|s| s.name == name && !s.parked).map(|s| s.props.clone()).collect()).unwrap_or_default()
}

// ---------------------------------------------------------------- Rust API

/// Publish a topic: `produce` builds its snapshot from the app. Replaces a
/// topic of the same name. Say when it changes with [`watch`] or [`changed`].
///
/// The surfaces that read it hear of the new producer once the caller is
/// done: topics are published from constructors whose producer reads the
/// entity being built (a place's view), which cannot be read until it is.
pub fn topic<T: Serialize + 'static>(cx: &mut App, name: &'static str, produce: impl Fn(&App) -> T + 'static) {
    let inner = inner(cx);
    let produce: Producer = Rc::new(move |cx| serde_json::to_value(produce(cx)).unwrap_or(Value::Null));
    inner.topics.borrow_mut().insert(name, Topic { produce, cached: None, _watch: vec![] });
    cx.defer(move |cx| changed(cx, name));
}

/// The topic changes whenever `entity` notifies.
pub fn watch<E: 'static>(cx: &mut App, name: &'static str, entity: &Entity<E>) {
    let inner = inner(cx);
    let sub = cx.observe(entity, move |_, cx| changed(cx, name));
    if let Some(t) = inner.topics.borrow_mut().get_mut(name) {
        t._watch.push(sub);
    }
}

/// The data behind a topic may have changed: rebuild it (if a surface uses
/// it) and re-render the surfaces that read it when it differs.
pub fn changed(cx: &mut App, name: &'static str) {
    let Some(inner) = try_inner(cx) else { return };
    let used = inner.surfaces.borrow().values().any(|s| s.deps.contains(name) || s.watched.contains(name));
    if !used {
        if let Some(t) = inner.topics.borrow_mut().get_mut(name) {
            t.cached = None;
        }
        return;
    }
    let Some(produce) = inner.topics.borrow().get(name).map(|t| t.produce.clone()) else { return };
    let _s = super::prof::span(name);
    let fresh = produce(cx);
    {
        let mut topics = inner.topics.borrow_mut();
        let Some(t) = topics.get_mut(name) else { return };
        if t.cached.as_ref().is_some_and(|(v, _)| *v == fresh) {
            stat(&inner, |s| s.snapshots_unchanged += 1);
            return;
        }
        let host = to_host(&fresh);
        t.cached = Some((fresh, host));
    }
    stat(&inner, |s| s.snapshots_built += 1);
    let mut views = vec![];
    for s in inner.surfaces.borrow().values() {
        if s.deps.contains(name) {
            views.extend(s.view.as_ref().and_then(|v| v.upgrade()));
            cause(&inner, || format!("topic:{name}>{}", s.name));
        }
        if s.watched.contains(name) {
            let _ = s.events.unbounded_send(HostValue::Str(name.to_string()));
        }
    }
    for v in views {
        stat(&inner, |s| s.refreshes += 1);
        v.update(cx, |v, cx| v.refresh(cx));
    }
}

/// A named action scripts run with `act(name, payload)`. The payload is
/// deserialized into `P` (a bad payload is logged, not run).
pub fn action<P: DeserializeOwned + 'static>(cx: &mut App, name: &'static str, f: impl Fn(P, &mut Window, &mut App) + 'static) {
    let inner = inner(cx);
    inner.actions.borrow_mut().insert(name, typed(name, f));
}

/// A named query scripts call with `query(name, payload)`; the answer comes
/// back at once (no window: read, or change state that needs none).
pub fn query<P: DeserializeOwned + 'static, R: Serialize + 'static>(cx: &mut App, name: &'static str, f: impl Fn(P, &mut App) -> R + 'static) {
    let inner = inner(cx);
    inner.queries.borrow_mut().insert(
        name,
        Rc::new(move |payload, cx| match serde_json::from_value::<P>(payload) {
            Ok(p) => serde_json::to_value(f(p, cx)).unwrap_or(Value::Null),
            Err(e) => {
                cosmo_core::store::log_warn(&format!("ui script: query `{name}`: {e}"));
                Value::Null
            }
        }),
    );
}

/// A native element scripts place with `Native.new(id, { kind: name, ... })`.
pub fn native(cx: &mut App, name: &'static str, f: impl Fn(&HostValue, Vec<AnyElement>, &mut Window, &mut App) -> AnyElement + 'static) {
    inner(cx).natives.borrow_mut().insert(name, Rc::new(f));
}

/// A typed handler from a closure over a deserializable payload.
pub fn typed<P: DeserializeOwned + 'static>(name: &str, f: impl Fn(P, &mut Window, &mut App) + 'static) -> Handler {
    let name = name.to_string();
    Rc::new(move |payload, window, cx| match serde_json::from_value::<P>(payload) {
        Ok(p) => f(p, window, cx),
        Err(e) => cosmo_core::store::log_warn(&format!("ui script: `{name}`: {e}")),
    })
}

// ------------------------------------------------------------ surfaces

pub(crate) fn new_surface(cx: &mut App, name: &'static str, window: AnyWindowHandle) -> u64 {
    let inner = inner(cx);
    let sid = inner.next_sid.get() + 1;
    inner.next_sid.set(sid);
    let (events, rx) = unbounded();
    inner.surfaces.borrow_mut().insert(
        sid,
        SurfaceEntry {
            name,
            view: None,
            window,
            props: Value::Null,
            props_host: HostValue::Null,
            handlers: HashMap::new(),
            deps: HashSet::new(),
            watched: HashSet::new(),
            events,
            receiver: Arc::new(futures::lock::Mutex::new(rx)),
            renewing: false,
            stale: false,
            parked: false,
        },
    );
    sid
}

/// Surface `sid` went off screen and waits in the pool: it reads and hears
/// nothing until it is taken again, keeps no callbacks, and its script lets
/// go of what it holds.
pub(crate) fn park(cx: &mut App, sid: u64) {
    if let Some(s) = inner(cx).surfaces.borrow_mut().get_mut(&sid) {
        s.parked = true;
        s.handlers.clear();
        s.deps.clear();
        s.watched.clear();
        // The script lets go of its timers and retained state (`Surface.park`).
        let _ = s.events.unbounded_send(HostValue::Object(vec![("kind".into(), HostValue::Str("park".into()))]));
    }
}

/// Surface `sid` is taken from the pool for a new surface: its script makes
/// a fresh instance (`Surface.renew`, from the event sent here) and draws
/// nothing until then.
pub(crate) fn renew(cx: &mut App, sid: u64) {
    if let Some(s) = inner(cx).surfaces.borrow_mut().get_mut(&sid) {
        s.parked = false;
        s.renewing = true;
        s.stale = true;
        let _ = s.events.unbounded_send(HostValue::Object(vec![("kind".into(), HostValue::Str("renew".into()))]));
    }
}

/// What a surface's script hears on, kept aside while its script loads
/// again ([`fresh_events`]).
pub(crate) struct Events {
    events: UnboundedSender<HostValue>,
    receiver: Arc<futures::lock::Mutex<UnboundedReceiver<HostValue>>>,
    renewing: bool,
}

/// Surface `sid` loads its script again (a dev reload): the new script view
/// starts afresh, so it needs no renew, and it hears its events on a
/// channel of its own. The view it replaces still waits for events on the
/// old channel (a view taken from the pool waits for its `renew`); its
/// channel closes, so it stops listening instead of taking the new view's
/// events: it took the renew, and the new view drew nothing. Returns the
/// old channel, for [`restore_events`] when the load fails.
pub(crate) fn fresh_events(cx: &mut App, sid: u64) -> Option<Events> {
    let inner = inner(cx);
    let mut surfaces = inner.surfaces.borrow_mut();
    let s = surfaces.get_mut(&sid)?;
    let (events, rx) = unbounded();
    let old = Events {
        events: std::mem::replace(&mut s.events, events),
        receiver: std::mem::replace(&mut s.receiver, Arc::new(futures::lock::Mutex::new(rx))),
        renewing: std::mem::take(&mut s.renewing),
    };
    s.stale = true;
    Some(old)
}

/// The load after [`fresh_events`] failed: the view that worked keeps
/// listening where it did.
pub(crate) fn restore_events(cx: &mut App, sid: u64, old: Events) {
    if let Some(s) = inner(cx).surfaces.borrow_mut().get_mut(&sid) {
        s.events = old.events;
        s.receiver = old.receiver;
        s.renewing = old.renewing;
    }
}

/// Send `event` to surface `sid`'s script (natives use it: a text field
/// says it changed). The script's `Surface` hands it to the native's handler.
pub(crate) fn post(cx: &mut App, sid: u64, event: HostValue) {
    if let Some(s) = inner(cx).surfaces.borrow().get(&sid) {
        let _ = s.events.unbounded_send(event);
    }
}

pub(crate) fn drop_surface(cx: &mut App, sid: u64) {
    if let Some(inner) = try_inner(cx) {
        inner.surfaces.borrow_mut().remove(&sid);
    }
}

/// The call site's props and handlers for this frame. Returns whether the
/// script must render: its props changed, or it was renewed.
pub(crate) fn set_props(inner: &Inner, sid: u64, props: Value, handlers: Vec<(String, Handler)>) -> bool {
    let mut surfaces = inner.surfaces.borrow_mut();
    let Some(s) = surfaces.get_mut(&sid) else { return false };
    let stale = std::mem::take(&mut s.stale);
    if stale {
        cause(inner, || format!("renewed:{}", s.name));
    }
    s.handlers.clear();
    s.handlers.extend(handlers);
    if s.props == props {
        return stale;
    }
    cause(inner, || format!("props:{}", s.name));
    s.props_host = to_host(&props);
    s.props = props;
    true
}

/// The theme changed since this was last asked (`theme::revision`):
/// re-render what reads it.
pub(crate) fn sync_theme(cx: &mut App) {
    let rev = crate::theme::revision();
    let inner = inner(cx);
    if inner.theme_rev.replace(rev) != rev {
        changed(cx, "theme");
    }
}

// --------------------------------------------------------- built-ins

/// The theme every surface reads: Cosmo's palette by name, its shadows and
/// fonts. Colour overrides and named themes are already in the palette.
#[derive(Serialize)]
struct ThemeSnapshot {
    dark: bool,
    colors: serde_json::Map<String, Value>,
    shadows: serde_json::Map<String, Value>,
    fonts: serde_json::Map<String, Value>,
    reduce_motion: bool,
}

fn install_builtin_topics(cx: &mut App) {
    let inner = cx.global::<BridgeGlobal>().0.clone();
    let produce: Producer = Rc::new(|cx| serde_json::to_value(theme_snapshot(cx)).unwrap_or(Value::Null));
    inner.topics.borrow_mut().insert("theme", Topic { produce, cached: None, _watch: vec![] });
}

fn theme_snapshot(cx: &App) -> ThemeSnapshot {
    let p = crate::theme::pal(cx);
    let colors = crate::theme::named_colors(&p).into_iter().map(|(k, c)| (k.to_string(), Value::String(super::values::hex(c)))).collect();
    let shadow = |list: Vec<BoxShadow>| -> Value {
        Value::Array(
            list.into_iter()
                .map(|s| serde_json::json!({ "x": f32::from(s.offset.x), "y": f32::from(s.offset.y), "blur": f32::from(s.blur_radius), "spread": f32::from(s.spread_radius), "color": super::values::hex(s.color), "inset": s.inset }))
                .collect(),
        )
    };
    let mut shadows = serde_json::Map::new();
    for (k, v) in [("sheet", p.sheet_shadow()), ("lift", p.lift_shadow()), ("card", p.card_shadow()), ("pop", p.pop_shadow()), ("modal", p.modal_shadow()), ("composer", p.composer_shadow()), ("focus", p.focus_ring())] {
        shadows.insert(k.to_string(), shadow(v));
    }
    let mut fonts = serde_json::Map::new();
    fonts.insert("ui".into(), Value::String(crate::fonts::UI.into()));
    fonts.insert("mono".into(), Value::String(crate::fonts::MONO.into()));
    ThemeSnapshot { dark: p.dark, colors, shadows, fonts, reduce_motion: cx.reduce_motion() }
}

// ------------------------------------------------------ script module

fn with_app<R>(f: impl FnOnce(&mut App) -> Result<R, HostError>) -> Result<R, HostError> {
    gpui_shell::with_current_app(f).unwrap_or_else(|| Err(HostError::new("no app (called outside a script call)")))
}

fn sid_arg(args: &HostArguments) -> Result<u64, HostError> {
    Ok(args.integer(0)?.max(0) as u64)
}

fn payload(args: &HostArguments, ix: usize) -> Value {
    args.get(ix).map(to_json).unwrap_or(Value::Null)
}

/// Run `f` with the surface's window once the script's handler has returned
/// (the window is busy while it runs).
fn later(cx: &mut App, window: AnyWindowHandle, f: impl FnOnce(&mut Window, &mut App) + 'static) {
    cx.defer(move |cx| {
        let _ = window.update(cx, |_, window, cx| f(window, cx));
    });
}

const DECLARATIONS: &str = r#"
export function surface_id(): number;
export function props(sid: number): any;
export function state(sid: number, topic: string): any;
export function act(sid: number, name: string, payload?: any): void;
export function emit(sid: number, event: string, payload?: any): boolean;
export function query(sid: number, name: string, payload?: any): any;
export function watch(sid: number, topic: string): void;
export function renewing(sid: number): boolean;
export function renewed(sid: number): void;
export function begin_render(sid: number): void;
export function next_event(sid: number): Promise<string | Record<string, any> | null>;
export function t(key: string, vars?: Record<string, string | number>): string;
export function log(sid: number, message: string): void;
export const Probe: { new: (id: string, props?: Record<string, any>) => import("gpui-kit").NativeElement };
export const Native: { new: (id: string, props: { kind: string } & Record<string, any>) => import("gpui-kit").NativeElement };
"#;

/// The `cosmo` module scripts import. Call before any script loads.
pub(crate) fn host_module() -> HostModule {
    HostModule::new("cosmo")
        .declarations(DECLARATIONS)
        .function("surface_id", |_| with_app(|cx| Ok(HostValue::from(inner(cx).mounting.get().unwrap_or(0)))))
        .function("props", |args| {
            let sid = sid_arg(args)?;
            with_app(|cx| Ok(inner(cx).surfaces.borrow().get(&sid).map(|s| s.props_host.clone()).unwrap_or(HostValue::Null)))
        })
        .function("state", |args| {
            let sid = sid_arg(args)?;
            let name = args.string(1)?.to_string();
            with_app(|cx| read_topic(cx, sid, &name))
        })
        .function("renewing", |args| {
            let sid = sid_arg(args)?;
            with_app(|cx| Ok(HostValue::Bool(inner(cx).surfaces.borrow().get(&sid).is_some_and(|s| s.renewing))))
        })
        .function("renewed", |args| {
            let sid = sid_arg(args)?;
            with_app(|cx| {
                if let Some(s) = inner(cx).surfaces.borrow_mut().get_mut(&sid) {
                    s.renewing = false;
                }
                Ok(HostValue::Null)
            })
        })
        // A render starts: the surface depends on the topics it reads from
        // now on, not on those an earlier render read (`read_topic`).
        .function("begin_render", |args| {
            let sid = sid_arg(args)?;
            with_app(|cx| {
                if let Some(s) = inner(cx).surfaces.borrow_mut().get_mut(&sid) {
                    s.deps.clear();
                }
                Ok(HostValue::Null)
            })
        })
        .function("watch", |args| {
            let sid = sid_arg(args)?;
            let name = args.string(1)?.to_string();
            with_app(|cx| {
                let inner = inner(cx);
                let key = topic_key(&inner, &name)?;
                if let Some(s) = inner.surfaces.borrow_mut().get_mut(&sid) {
                    s.watched.insert(key);
                }
                Ok(HostValue::Null)
            })
        })
        .async_function("next_event", |args| {
            let sid = sid_arg(args)?;
            let rx = with_app(|cx| inner(cx).surfaces.borrow().get(&sid).map(|s| s.receiver.clone()).ok_or_else(|| HostError::new("no such surface")))?;
            Ok(async move {
                let mut rx = rx.lock().await;
                Ok(rx.next().await.unwrap_or(HostValue::Null))
            })
        })
        .function("act", |args| {
            let sid = sid_arg(args)?;
            let name = args.string(1)?.to_string();
            let p = payload(args, 2);
            with_app(|cx| {
                let inner = inner(cx);
                let (window, surface) = inner.surfaces.borrow().get(&sid).map(|s| (s.window, s.name)).ok_or_else(|| HostError::new("no such surface"))?;
                let handler = inner.actions.borrow().get(name.as_str()).cloned().ok_or_else(|| HostError::new(format!("{surface}: no action `{name}`")))?;
                stat(&inner, |s| s.actions += 1);
                later(cx, window, move |w, cx| handler(p, w, cx));
                Ok(HostValue::Null)
            })
        })
        .function("emit", |args| {
            let sid = sid_arg(args)?;
            let event = args.string(1)?.to_string();
            let p = payload(args, 2);
            with_app(|cx| {
                let inner = inner(cx);
                let found = inner.surfaces.borrow().get(&sid).and_then(|s| s.handlers.get(&event).cloned().map(|h| (h, s.window)));
                let Some((handler, window)) = found else { return Ok(HostValue::Bool(false)) };
                stat(&inner, |s| s.actions += 1);
                later(cx, window, move |w, cx| handler(p, w, cx));
                Ok(HostValue::Bool(true))
            })
        })
        .function("query", |args| {
            let name = args.string(1)?.to_string();
            let p = payload(args, 2);
            with_app(|cx| {
                let f = inner(cx).queries.borrow().get(name.as_str()).cloned().ok_or_else(|| HostError::new(format!("no query `{name}`")))?;
                Ok(to_host(&f(p, cx)))
            })
        })
        .function("t", |args| {
            let key = args.string(0)?;
            let vars: Vec<(String, String)> = match args.get(1) {
                Some(HostValue::Object(o)) => o
                    .iter()
                    .map(|(k, v)| {
                        let v = match v {
                            HostValue::Str(s) => s.clone(),
                            HostValue::Number(n) if n.fract() == 0.0 => format!("{}", *n as i64),
                            HostValue::Number(n) => n.to_string(),
                            other => format!("{other:?}"),
                        };
                        (k.clone(), v)
                    })
                    .collect(),
                _ => vec![],
            };
            let vars: Vec<(&str, &str)> = vars.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
            Ok(HostValue::Str(crate::i18n::tf(key, &vars)))
        })
        .function("log", |args| {
            let msg = args.string(1)?;
            cosmo_core::store::log_warn(&format!("ui script: {msg}"));
            Ok(HostValue::Null)
        })
        .component("Probe", |args, _, _| probe(args.id()))
        .component("Native", |mut args, window, cx| {
            let kind = args.props().get("kind").and_then(|k| k.as_str()).unwrap_or_default().to_string();
            let f = inner(cx).natives.borrow().get(kind.as_str()).cloned();
            let children = args.take_children();
            match f {
                Some(f) => f(args.props(), children, window, cx),
                None => div().text_color(crate::theme::pal(cx).st_err).child(format!("no native `{kind}`")).into_any_element(),
            }
        })
}

fn topic_key(inner: &Inner, name: &str) -> Result<&'static str, HostError> {
    inner.topics.borrow().keys().find(|k| **k == name).copied().ok_or_else(|| HostError::new(format!("no topic `{name}`")))
}

fn read_topic(cx: &mut App, sid: u64, name: &str) -> Result<HostValue, HostError> {
    let inner = inner(cx);
    let key = topic_key(&inner, name)?;
    stat(&inner, |s| s.state_reads += 1);
    if let Some(s) = inner.surfaces.borrow_mut().get_mut(&sid) {
        s.deps.insert(key);
    }
    if let Some((_, host)) = inner.topics.borrow().get(key).and_then(|t| t.cached.as_ref()) {
        return Ok(host.clone());
    }
    let produce = inner.topics.borrow().get(key).map(|t| t.produce.clone()).ok_or_else(|| HostError::new("topic gone"))?;
    let fresh = produce(cx);
    let host = to_host(&fresh);
    stat(&inner, |s| s.snapshots_built += 1);
    if let Some(t) = inner.topics.borrow_mut().get_mut(key) {
        t.cached = Some((fresh, host.clone()));
    }
    Ok(host)
}

/// The debug selector of a script element (the UI tests find elements by
/// it). It covers its parent; nothing in release builds.
fn probe(id: &str) -> AnyElement {
    #[cfg(debug_assertions)]
    {
        let id = id.to_string();
        div().absolute().inset_0().debug_selector(move || id).into_any_element()
    }
    #[cfg(not(debug_assertions))]
    {
        let _ = id;
        Empty.into_any_element()
    }
}

#[cfg(test)]
mod tests {
    use super::{inner, new_surface, topic};
    use gpui_kit::{AppContext as _, Context, IntoElement, Render, TestAppContext, Window, div};

    struct Place {
        n: u32,
    }

    struct Blank;

    impl Render for Blank {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div()
        }
    }

    /// A view publishes its topic from its constructor, reading itself, while
    /// a surface on screen reads that topic (a place built again for another
    /// workspace): the snapshot is built once the view exists, not while it
    /// is being built (which panicked).
    #[test]
    fn a_topic_published_by_a_view_being_built_waits_for_it() {
        let mut cx = TestAppContext::single();
        let window = cx.add_window(|_, _| Blank);
        let place = cx.update(|cx| {
            let sid = new_surface(cx, "test", window.into());
            if let Some(s) = inner(cx).surfaces.borrow_mut().get_mut(&sid) {
                s.deps.insert("place");
            }
            cx.new(|cx: &mut Context<Place>| {
                let me = cx.weak_entity();
                topic(cx, "place", move |cx| me.upgrade().map(|p| p.read(cx).n));
                Place { n: 7 }
            })
        });
        let built = cx.update(|cx| inner(cx).topics.borrow().get("place").and_then(|t| t.cached.as_ref().map(|(v, _)| v.clone())));
        assert_eq!(built, Some(serde_json::json!(7)));
        drop(place);
    }
}
