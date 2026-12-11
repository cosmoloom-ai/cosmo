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
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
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
