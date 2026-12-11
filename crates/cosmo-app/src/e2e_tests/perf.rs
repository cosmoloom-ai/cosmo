//! Performance notes for the UI scripts (`cargo test -p cosmo-app --bin
//! cosmo-desktop -- --ignored perf_ --nocapture`): app start, the Inbox
//! drawer's first frame, its frames with nothing new, with a state notify and
//! with a changed item, and the process's memory. Only public selectors and
//! keys are used, so the same test measures a build without UI scripts.

use super::*;

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.
}

fn memory_mb() -> f64 {
    let mut s = cosmo_core::resources::Sampler::new();
    s.refresh();
    s.usage(std::process::id()).memory as f64 / 1_048_576.
}

/// Draw `n` frames, `before` running ahead of each; average and 95th
/// percentile of the draw, in ms.
fn frames(ui: &mut Ui, n: usize, mut before: impl FnMut(&mut Ui, usize)) -> (f64, f64) {
    let mut t = vec![];
    for i in 0..n {
        before(ui, i);
        ui.cx.run_until_parked();
        let start = Instant::now();
        ui.cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
        t.push(ms(start.elapsed()));
    }
    t.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (t.iter().sum::<f64>() / n as f64, t[(n * 95 / 100).min(n - 1)])
}

#[test]
#[ignore]
fn perf_inbox_drawer() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let started = Instant::now();
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let start_ms = ms(started.elapsed());
    let ws = ui.read(|s| s.ws.clone()).expect("workspace");
    let mut ids = vec![];
    for i in 0..30 {
        let kind = [InboxKind::Question, InboxKind::Approval, InboxKind::Report][i % 3];
        let mut item = cosmo_core::inbox::InboxItem::new(kind, "Lead · Claude Code", format!("Item {i}: what should happen next with the build?"), "- Keep going\n- Stop here\nSome longer explanation of the situation the agent is in.".to_string());
        item.created = 1_700_000_000 + i as i64;
        ids.push(item.id.clone());
        cosmo_core::inbox::push(&ws.store, item).unwrap();
    }
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        s.reload_inboxes();
        cx.notify();
    }));
    ui.frame();
    let (idle_avg, _) = frames(&mut ui, 30, |_, _| {});
    let mem_before = memory_mb();

    let t = Instant::now();
    ui.keys("ctrl-i");
    ui.frame();
    let open_ms = ms(t.elapsed());
    assert!(ui.bounds(&format!("id-{}", ids[1])).is_some(), "the drawer is open with its items");

    let (still_avg, still_p95) = frames(&mut ui, 60, |_, _| {});
    let (notify_avg, notify_p95) = frames(&mut ui, 60, |ui, _| {
        let st = ui.state();
        ui.cx.update(|_, cx| st.update(cx, |_, cx| cx.notify()));
    });
    let store = ws.store.clone();
    let first = ids[0].clone();
    let (change_avg, change_p95) = frames(&mut ui, 60, |ui, i| {
        let _ = cosmo_core::inbox::update(&store, &first, |it| it.title = format!("Item 0, edit {i}"));
        let st = ui.state();
        ui.cx.update(|_, cx| st.update(cx, |s, cx| {
            s.reload_inboxes();
            cx.notify();
        }));
    });
    let mem_after = memory_mb();
    eprintln!(
        "PERF app_start_ms={start_ms:.1} idle_frame_ms={idle_avg:.2} inbox_open_ms={open_ms:.1} \
         inbox_frame_still_ms={still_avg:.2}/p95 {still_p95:.2} inbox_frame_notify_ms={notify_avg:.2}/p95 {notify_p95:.2} \
         inbox_frame_change_ms={change_avg:.2}/p95 {change_p95:.2} mem_before_mb={mem_before:.1} mem_after_mb={mem_after:.1}"
    );
    // JSUI-ONLY: the script layer's own numbers (not in a build without it).
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    ui.keys("escape");
    assert!(ui.close());
}

/// How many script surfaces a scripted view loaded so far.
fn mounts(ui: &mut Ui) -> usize {
    ui.cx.update(|_, cx| cx.try_global::<crate::jsui::JsUi>().map(|u| u.loads.len()).unwrap_or_default())
}

/// The surfaces on screen with the height of their description (the levels
/// nested script views share, `MAX_DESCRIPTION_DEPTH`).
fn heights(ui: &mut Ui) -> Vec<(String, usize)> {
    ui.cx.update(|_, cx| {
        let inner = crate::jsui::bridge::inner(cx);
        let list: Vec<_> = inner.surfaces.borrow().values().map(|s| (s.name.to_string(), s.view.clone())).collect();
        let mut out: Vec<(String, usize)> = list
            .into_iter()
            .filter_map(|(name, view)| {
                let view = view?.upgrade()?;
                let tree = view.read(cx).snapshot()?.debug_tree();
                let h = tree.lines().map(|l| (l.len() - l.trim_start().len()) / 2 + 1).max().unwrap_or(0);
                Some((name, h))
            })
            .collect();
        out.sort();
        out
    })
}

/// Surface loads at start, per place switch and per overlay opened and
/// closed; the idle frame; the description height of every surface seen
/// (`--ignored perf_root --nocapture`).
#[test]
#[ignore]
fn perf_root() {
    use crate::state::{GitView, HubTab, Place, ProjectView};
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let started = Instant::now();
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let start_ms = ms(started.elapsed());
    ui.frame();
    let start_mounts = mounts(&mut ui);
    let (idle_avg, idle_p95) = frames(&mut ui, 60, |_, _| {});
    let mut seen: std::collections::BTreeMap<String, usize> = Default::default();
    let note = |ui: &mut Ui, seen: &mut std::collections::BTreeMap<String, usize>| {
        for (n, h) in heights(ui) {
            let e = seen.entry(n).or_default();
            *e = (*e).max(h);
        }
    };
    note(&mut ui, &mut seen);
    let places = [Place::Hub(HubTab::Sessions), Place::Project(ProjectView::Plan), Place::Git(GitView::Changes), Place::Tabs, Place::Agents];
    let mut place_mounts = vec![];
    for round in 0..2 {
        for p in places {
            let before = mounts(&mut ui);
            let st = ui.state();
            ui.cx.update(|_, cx| st.update(cx, |s, cx| {
                s.place = p;
                cx.notify();
            }));
            ui.frame();
            ui.frame();
            note(&mut ui, &mut seen);
            if round == 1 {
                place_mounts.push(format!("{p:?}:{}", mounts(&mut ui) - before));
            }
        }
    }
    // Back to the app's focus (a place may have taken it).
    let app = ui.app.clone();
    ui.cx.update(|window, cx| {
        let f = app.read(cx).focus_handle.clone();
        window.focus(&f, cx);
    });
    let mut overlay_mounts = vec![];
    for (name, key) in [("palette", "ctrl-k"), ("launcher", "ctrl-n"), ("settings", "ctrl-,"), ("keymap", "ctrl-/"), ("inbox", "ctrl-i")] {
        let before = mounts(&mut ui);
        ui.keys(key);
        ui.frame();
        ui.frame();
        note(&mut ui, &mut seen);
        let open = mounts(&mut ui) - before;
        let shown = ui.bounds(if name == "inbox" { "in-close" } else { "scrim" }).is_some();
        ui.keys(if name == "inbox" { "ctrl-i" } else { "escape" });
        ui.frame();
        ui.frame();
        ui.keys(key);
        ui.frame();
        ui.keys(if name == "inbox" { "ctrl-i" } else { "escape" });
        ui.frame();
        overlay_mounts.push(format!("{name}{}:{open}+{}", if shown { "" } else { "(not shown)" }, mounts(&mut ui) - before - open));
    }
    let (idle2_avg, idle2_p95) = frames(&mut ui, 60, |_, _| {});
    // A session with a card in its chat, its Changes panel and a toast:
    // the deepest descriptions the window holds.
    ui.new_task("Measure the depth [perm]", false);
    ui.wait("the permission card", 60, |ui| {
        let id = ui.runs().first().map(|r| r.id.clone()).unwrap_or_default();
        ui.chat_ix(&id, |i| matches!(i, ChatItem::PermissionRequest { .. })).is_some()
    });
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        s.prefs.changes_open = true;
        s.toast(String::from("A notice over the page"), false);
        cx.notify();
    }));
    ui.frame();
    ui.frame();
    note(&mut ui, &mut seen);
    eprintln!(
        "PERF-ROOT app_start_ms={start_ms:.1} start_mounts={start_mounts} idle_frame_ms={idle_avg:.2}/p95 {idle_p95:.2} \
         idle_after_ms={idle2_avg:.2}/p95 {idle2_p95:.2} total_mounts={} places=[{}] overlays(open+reopen)=[{}] mem_mb={:.1}",
        mounts(&mut ui),
        place_mounts.join(" "),
        overlay_mounts.join(" "),
        memory_mb()
    );
    eprintln!("PERF-ROOT heights {:?}", seen);
    assert!(ui.close());
}
