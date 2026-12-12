//! The script layer itself: a broken script never takes the app down, a
//! dev folder reloads (a broken save keeps the view that worked), topics
//! re-render only the surfaces that read them and only on a real change.

use super::bundle::{self, Source};
use super::{JsUi, bridge, surface};
use gpui_kit::{AppContext as _, Context, Entity, IntoElement, ParentElement as _, Render, Styled as _, TestAppContext, VisualTestContext, Window, div, px};
use std::path::{Path, PathBuf};

struct Counter {
    n: u32,
}

/// A window drawing the named surfaces side by side.
struct Host {
    names: Vec<&'static str>,
}

impl Render for Host {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // As the app's root does every frame.
        crate::ui::webview::begin_frame(false, window, cx);
        div().size_full().flex().children(self.names.iter().map(|n| div().size(px(200.)).relative().child(surface(n, *n))))
    }
}

/// A scripts folder: the built-in library plus `surfaces`.
fn scripts(surfaces: &[(&str, &str)]) -> PathBuf {
    let dir = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-jsui-dev"));
    for (rel, text) in bundle::embedded().iter().filter(|(r, _)| r.starts_with("lib/")) {
        write(&dir, rel, text);
    }
    for (name, text) in surfaces {
        write(&dir, &format!("surfaces/{name}.js"), text);
    }
    dir
}

fn write(dir: &Path, rel: &str, text: &str) {
    let p = dir.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
}

const OK: &str = r#"
import { Surface } from "../lib/surface.js";
import { hit } from "../lib/kit.js";
export default class Ok extends Surface {
  render() {
    const c = this.state("count");
    return hit(`ok-${c.n}`).size(50).bg(this.theme().colors.accent);
  }
}
"#;

fn open(dir: &Path, names: Vec<&'static str>) -> (VisualTestContext, Entity<Counter>) {
    open_in(dir, names, cosmo_core::config::ThemePref::Light)
}

fn open_in(dir: &Path, names: Vec<&'static str>, theme: cosmo_core::config::ThemePref) -> (VisualTestContext, Entity<Counter>) {
    let mut cx = TestAppContext::single();
    let counter = cx.update(|cx| {
        gpui_kit::init(cx);
        super::init(cx);
        crate::theme::apply(theme, None, cx);
        JsUi::start(cx, Source::Dev(dir.to_path_buf()), false).unwrap();
        let counter = cx.new(|_| Counter { n: 0 });
        let c = counter.clone();
        bridge::topic(cx, "count", move |cx| serde_json::json!({ "n": c.read(cx).n }));
        bridge::watch(cx, "count", &counter);
        counter
    });
    let window = cx.add_window(move |window, cx| {
        let view = cx.new(|_| Host { names });
        gpui_kit::base::Root::new(view, window, cx)
    });
    let mut v = VisualTestContext::from_window(window.into(), &cx);
    frame(&mut v);
    (v, counter)
}

fn frame(v: &mut VisualTestContext) {
    v.run_until_parked();
    v.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
    v.run_until_parked();
}

fn has(v: &mut VisualTestContext, sel: &'static str) -> bool {
    frame(v);
    v.debug_bounds(sel).is_some()
}

#[test]
fn broken_scripts_never_crash_and_say_why() {
    let dir = scripts(&[
        ("ok", OK),
        ("throws", "import { Surface } from \"../lib/surface.js\";\nexport default class T extends Surface { render() { throw new Error(\"boom\"); } }\n"),
        ("syntax", "export default class {{{\n"),
    ]);
    let (mut v, _) = open(&dir, vec!["ok", "throws", "syntax", "missing"]);
    assert!(has(&mut v, "ok-0"), "a good surface draws next to broken ones");
    assert!(has(&mut v, "jsui-error"), "a script that does not load says so");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn topics_rerender_only_on_a_real_change() {
    let dir = scripts(&[("ok", OK)]);
    let (mut v, counter) = open(&dir, vec!["ok"]);
    assert!(has(&mut v, "ok-0"));
    let before = v.update(|_, cx| bridge::stats(cx));
    // A notify that changes nothing re-renders nothing.
    v.update(|_, cx| counter.update(cx, |_, cx| cx.notify()));
    frame(&mut v);
    let same = v.update(|_, cx| bridge::stats(cx));
    assert_eq!(same.refreshes, before.refreshes, "no re-render without a change");
    assert_eq!(same.snapshots_unchanged, before.snapshots_unchanged + 1);
    // A change re-renders the surface that reads the topic.
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 1;
            cx.notify();
        })
    });
    assert!(has(&mut v, "ok-1"), "the new value is on screen");
    let after = v.update(|_, cx| bridge::stats(cx));
    assert_eq!(after.refreshes, before.refreshes + 1);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_dev_folder_reloads_and_a_broken_save_keeps_the_last_good_view() {
    let dir = scripts(&[("ok", OK)]);
    let (mut v, _) = open(&dir, vec!["ok"]);
    assert!(has(&mut v, "ok-0"));
    let bump = |v: &mut VisualTestContext| v.update(|_, cx| cx.global_mut::<JsUi>().generation += 1);

    write(&dir, "surfaces/ok.js", &OK.replace("`ok-${c.n}`", "\"edited\""));
    bump(&mut v);
    assert!(has(&mut v, "edited"), "the saved script is on screen");

    write(&dir, "surfaces/ok.js", "export default class {{{\n");
    bump(&mut v);
    assert!(has(&mut v, "edited"), "the last good view stays");
    assert!(has(&mut v, "jsui-error"), "with the error over it");
    let _ = std::fs::remove_dir_all(dir);
}

/// What the test surfaces report through `test.log`.
fn log_action(v: &mut VisualTestContext) -> std::rc::Rc<std::cell::RefCell<Vec<String>>> {
    let log = std::rc::Rc::new(std::cell::RefCell::new(Vec::<String>::new()));
    let l = log.clone();
    v.update(|_, cx| bridge::action(cx, "test.log", move |p: serde_json::Value, _, _| l.borrow_mut().push(p["text"].as_str().unwrap_or_default().to_string())));
    log
}

const TIPS: &str = r#"
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { hit, iconButton } from "../lib/kit.js";
export default class Tips extends Surface {
  render() {
    const p = this.theme().colors;
    return div()
      .size_full()
      .flex()
      .flex_col()
      .child(hit("tipped").size(50).on_hover((on) => this.act("test.log", { text: on ? "in" : "out" })).tooltip("Hello"))
      .child(iconButton("tip-btn", "bell", "Bell", 28, 14, p));
  }
}
"#;

/// A script's `tooltip(text)` shows in Cosmo's window (which has not the
/// runtime's window root), also on an element with its own `on_hover` (GPUI
/// takes one hover listener per element: the two together used to stop the
/// app).
#[test]
fn tooltips_show_and_live_with_on_hover() {
    let dir = scripts(&[("tips", TIPS)]);
    let (mut v, _) = open(&dir, vec!["tips"]);
    assert!(has(&mut v, "tipped"), "the surface draws");
    assert!(!has(&mut v, "jsui-error"));
    assert!(!has(&mut v, "jsui-tooltip"));
    let at = v.debug_bounds("tipped").unwrap().center();
    v.simulate_mouse_move(at, None, gpui_kit::Modifiers::none());
    v.executor().advance_clock(std::time::Duration::from_millis(800));
    assert!(has(&mut v, "jsui-tooltip"), "the tooltip is up");
    assert!(!has(&mut v, "jsui-error"));
    let _ = std::fs::remove_dir_all(dir);
}

const FIELD: &str = r#"
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { field } from "../lib/kit.js";
export default class F extends Surface {
  render() {
    const c = this.state("count");
    const log = (kind) => (v) => this.act("test.log", { text: `${kind}:${v}` });
    return div().size_full().child(
      field(this, "name", { id: "name-field", value: "abc", rev: c.n, autofocus: true, focus: c.n, placeholder: "Name", onChange: log("change"), onEnter: log("enter"), onEscape: log("escape") }),
    );
  }
}
"#;

/// The `field` native: it takes the keyboard when it appears, reports
/// what is typed, Enter and Escape to the script, and the script sets its
/// text again by moving `rev`.
#[test]
fn a_field_takes_the_keyboard_and_reports_to_the_script() {
    let dir = scripts(&[("field", FIELD)]);
    let (mut v, counter) = open(&dir, vec!["field"]);
    let log = log_action(&mut v);
    assert!(has(&mut v, "name-field"), "the field draws with its selector");
    assert!(!has(&mut v, "jsui-error"));
    v.simulate_input("X");
    v.run_until_parked();
    assert_eq!(log.borrow().last().map(String::as_str), Some("change:abcX"), "typing reaches the script: {:?}", log.borrow());
    frame(&mut v);
    v.simulate_keystrokes("enter");
    v.run_until_parked();
    assert_eq!(log.borrow().last().map(String::as_str), Some("enter:abcX"));
    assert_eq!(log.borrow().iter().filter(|l| l.starts_with("enter")).count(), 1, "one Enter, one event");
    frame(&mut v);
    v.simulate_keystrokes("escape");
    v.run_until_parked();
    assert_eq!(log.borrow().last().map(String::as_str), Some("escape:abcX"));
    // A new `rev` sets the text again (and `focus` keeps the keyboard there).
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 1;
            cx.notify();
        })
    });
    frame(&mut v);
    frame(&mut v);
    v.simulate_input("Y");
    v.run_until_parked();
    assert_eq!(log.borrow().last().map(String::as_str), Some("change:abcY"), "{:?}", log.borrow());
    let _ = std::fs::remove_dir_all(dir);
}

const LABEL: &str = r#"
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { field } from "../lib/kit.js";
export default class L extends Surface {
  render() {
    const c = this.state("count");
    return div().size_full().child(field(this, "label", { id: "label-field", placeholder: c.n ? "Ara" : "Search" }));
  }
}
"#;

/// A field's placeholder is the script's text of the moment: when the
/// language changes (here: the topic the text comes from), the field that
/// is already on screen shows the new one.
#[test]
fn a_field_placeholder_follows_the_script() {
    let dir = scripts(&[("label", LABEL)]);
    let (mut v, counter) = open(&dir, vec!["label"]);
    assert!(has(&mut v, "label-field"));
    assert_eq!(v.update(|_, cx| super::field::tests::placeholder("label", cx)).as_deref(), Some("Search"));
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 1;
            cx.notify();
        })
    });
    frame(&mut v);
    frame(&mut v);
    assert_eq!(v.update(|_, cx| super::field::tests::placeholder("label", cx)).as_deref(), Some("Ara"), "the new language's placeholder");
    let _ = std::fs::remove_dir_all(dir);
}

const SCRIM: &str = r#"
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { fade, hit } from "../lib/kit.js";
export default class S extends Surface {
  render(cx) {
    const p = this.theme().colors;
    return div().size_full().relative().child(fade(this, cx, hit("scrim").absolute().inset_0().bg(p.scrim), "scrim-in", 120));
  }
}
"#;

/// The dark theme's scrim (black at 52 %, `#00000085`) is painted: a
/// pure black with an alpha is a colour, not "no colour".
#[test]
fn a_dark_scrim_is_painted() {
    let dir = scripts(&[("scrim", SCRIM)]);
    let (mut v, _) = open_in(&dir, vec!["scrim"], cosmo_core::config::ThemePref::Dark);
    assert!(has(&mut v, "scrim"));
    v.executor().advance_clock(std::time::Duration::from_millis(400));
    frame(&mut v);
    let colour = v.update(|_, cx| crate::theme::pal(cx).scrim);
    assert_eq!(super::values::hex(colour), "#00000085", "the dark scrim is black at 52 %");
    let quads = v.update(|window, _| window.painted_quads());
    let scrim = quads.iter().filter_map(|q| q.background.as_solid()).find(|c| c.l == 0. && (c.a - colour.a).abs() < 0.01);
    assert!(scrim.is_some(), "the scrim is in the frame: {:?}", quads.iter().map(|q| q.background).collect::<Vec<_>>());
    let _ = std::fs::remove_dir_all(dir);
}

const MENU_TIP: &str = r#"
import { div } from "gpui-kit";
import { Surface } from "../lib/surface.js";
import { float, hit } from "../lib/kit.js";
export default class M extends Surface {
  render() {
    const c = this.state("count");
    const p = this.theme().colors;
    return div()
      .size_full()
      .child(hit("tab").size(40).tooltip("A tab"))
      .when(c.n > 0, (d) => d.child(float("ctx", hit("ctx-menu").w(80).h(60).bg(p.raised), { x: 100, y: 100 })));
  }
}
"#;

/// While a menu is open, the hover label of something outside it waits
/// (a tab's label must not cover the tab's own context menu); with the
/// menu closed it shows.
#[test]
fn hover_labels_wait_while_a_menu_is_open() {
    let dir = scripts(&[("menu_tip", MENU_TIP)]);
    let (mut v, counter) = open(&dir, vec!["menu_tip"]);
    assert!(has(&mut v, "tab"));
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 1;
            cx.notify();
        })
    });
    assert!(has(&mut v, "ctx-menu"), "the menu is open");
    let at = v.debug_bounds("tab").unwrap().center();
    v.simulate_mouse_move(at, None, gpui_kit::Modifiers::none());
    v.executor().advance_clock(std::time::Duration::from_millis(800));
    assert!(!has(&mut v, "jsui-tooltip"), "no label over the open menu");
    // Closed: the label shows.
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 0;
            cx.notify();
        })
    });
    assert!(!has(&mut v, "ctx-menu"));
    v.simulate_mouse_move(gpui_kit::point(px(300.), px(300.)), None, gpui_kit::Modifiers::none());
    frame(&mut v);
    v.simulate_mouse_move(at, None, gpui_kit::Modifiers::none());
    v.executor().advance_clock(std::time::Duration::from_millis(800));
    assert!(has(&mut v, "jsui-tooltip"), "the label shows once the menu is closed");
    let _ = std::fs::remove_dir_all(dir);
}

const AGAIN: &str = r#"
import { Surface } from "../lib/surface.js";
import { hit } from "../lib/kit.js";
let made = 0;
let disposed = 0;
export default class Again extends Surface {
  setup() {
    made += 1;
    this.clicks = 0;
  }
  dispose() {
    disposed += 1;
  }
  render() {
    const c = this.state("count");
    return hit(`again-${made}-${disposed}-${this.clicks}-${c.n}`).size(50).on_click((_e, cx) => {
      this.clicks += 1;
      cx.notify();
    });
  }
}
"#;

/// A surface that shows and hides (`on`), as a dialog does.
struct Toggle {
    on: std::rc::Rc<std::cell::Cell<bool>>,
}

impl Render for Toggle {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size_full().children(self.on.get().then(|| div().size(px(200.)).relative().child(surface("again", "again"))))
    }
}

/// A surface placed again after a while off screen loads no script: its
/// script view waits in the pool and a fresh instance of the script takes
/// over (state as new, the old one disposed), reading topics and hearing
/// clicks as before.
#[test]
fn a_surface_placed_again_reuses_its_script_view_afresh() {
    let dir = scripts(&[("again", AGAIN)]);
    let mut cx = TestAppContext::single();
    let counter = cx.update(|cx| {
        gpui_kit::init(cx);
        super::init(cx);
        crate::theme::apply(cosmo_core::config::ThemePref::Light, None, cx);
        JsUi::start(cx, Source::Dev(dir.to_path_buf()), false).unwrap();
        let counter = cx.new(|_| Counter { n: 0 });
        let c = counter.clone();
        bridge::topic(cx, "count", move |cx| serde_json::json!({ "n": c.read(cx).n }));
        bridge::watch(cx, "count", &counter);
        counter
    });
    let on = std::rc::Rc::new(std::cell::Cell::new(true));
    let o = on.clone();
    let window = cx.add_window(move |window, cx| {
        let view = cx.new(|_| Toggle { on: o });
        gpui_kit::base::Root::new(view, window, cx)
    });
    let mut v = VisualTestContext::from_window(window.into(), &cx);
    let loads = |v: &mut VisualTestContext| v.update(|_, cx| cx.global::<JsUi>().loads.len());
    assert!(has(&mut v, "again-1-0-0-0"), "the first instance");
    let at = v.debug_bounds("again-1-0-0-0").unwrap().center();
    v.simulate_click(at, gpui_kit::Modifiers::none());
    assert!(has(&mut v, "again-1-0-1-0"), "its own state");
    on.set(false);
    frame(&mut v);
    // Off screen it hears nothing.
    let refreshes = v.update(|_, cx| bridge::stats(cx).refreshes);
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 1;
            cx.notify();
        })
    });
    frame(&mut v);
    assert_eq!(v.update(|_, cx| bridge::stats(cx).refreshes), refreshes, "a parked surface does not render");
    on.set(true);
    assert!(has(&mut v, "again-2-1-0-1"), "a fresh instance, the old one disposed, the topic as it is now");
    assert_eq!(loads(&mut v), 1, "placed again without a load");
    let at = v.debug_bounds("again-2-1-0-1").unwrap().center();
    v.simulate_click(at, gpui_kit::Modifiers::none());
    assert!(has(&mut v, "again-2-1-1-1"), "the fresh instance hears its clicks");
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 2;
            cx.notify();
        })
    });
    assert!(has(&mut v, "again-2-1-1-2"), "and follows its topics");
    assert!(!has(&mut v, "jsui-error"));
    let _ = std::fs::remove_dir_all(dir);
}

const OUTER: &str = r#"
import { div } from "gpui-kit";
import { Native } from "cosmo";
import { Surface } from "../lib/surface.js";
export default class Outer extends Surface {
  render() {
    return div().size_full().child(Native.new("inner-host", { kind: "test_inner" }));
  }
}
"#;

/// An inner surface (`v<N>` names the save) that hears a watched topic.
fn inner(version: u32) -> String {
    format!(
        r#"
import {{ Surface }} from "../lib/surface.js";
import {{ hit }} from "../lib/kit.js";
export default class Inner extends Surface {{
  setup(cx) {{
    this.seen = 0;
    this.watch("count", (cx) => {{
      this.seen = this.state("count").n;
      cx.notify();
    }}, cx);
  }}
  render() {{
    return hit(`inner-v{version}-${{this.seen}}`).size(50);
  }}
}}
"#
    )
}

/// A Rust view drawing the `inner` surface, as the app's sidebar and page
/// views do inside the window's script.
struct InnerHost;

impl Render for InnerHost {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div().size(px(100.)).relative().child(surface("inner", "inner"))
    }
}

/// Dev reload of surfaces drawn inside another surface (the window's
/// script around the sidebar and the page): every save shows the saved
/// script, the inner surface never goes blank (a reload of the outer one
/// gives the inner one a new place in the tree, and its old script view
/// waits in the pool), and the reloaded script hears its events.
#[test]
fn a_dev_reload_keeps_surfaces_inside_surfaces_drawn() {
    let dir = scripts(&[("outer", OUTER), ("inner", &inner(1))]);
    let (mut v, counter) = open(&dir, vec!["outer"]);
    let host = v.update(|_, cx| cx.new(|_| InnerHost));
    v.update(|_, cx| bridge::native(cx, "test_inner", move |_, _, _, _| host.clone().into_any_element()));
    let bump = |v: &mut VisualTestContext| v.update(|_, cx| cx.global_mut::<JsUi>().generation += 1);
    assert!(has(&mut v, "inner-v1-0"), "the inner surface draws");
    for version in 2..=4 {
        // A save of the inner script, then one of the outer script.
        write(&dir, "surfaces/inner.js", &inner(version));
        bump(&mut v);
        frame(&mut v);
        assert!(has(&mut v, Box::leak(format!("inner-v{version}-0").into_boxed_str())), "save {version}: the saved inner script draws ({})", v.update(|_, cx| bridge::describe(cx)));
        write(&dir, "surfaces/outer.js", &format!("{OUTER}\n// save {version}\n"));
        bump(&mut v);
        frame(&mut v);
        assert!(has(&mut v, Box::leak(format!("inner-v{version}-0").into_boxed_str())), "save {version} of the outer script: the inner one still draws ({})", v.update(|_, cx| bridge::describe(cx)));
    }
    // The reloaded script hears what it watches.
    v.update(|_, cx| {
        counter.update(cx, |c, cx| {
            c.n = 7;
            cx.notify();
        })
    });
    frame(&mut v);
    assert!(has(&mut v, "inner-v4-7"), "the reloaded script hears its topic");
    assert!(!has(&mut v, "jsui-error"));
    let _ = std::fs::remove_dir_all(dir);
}
