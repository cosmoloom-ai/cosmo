//! Performance notes for the UI scripts (`cargo test -p cosmo-app --bin
//! cosmo-desktop -- --ignored perf_ --nocapture --test-threads 1`, debug or
//! `--release`): app start, the Inbox drawer, the window's surfaces, a
//! sidebar with 50 sessions, a chat of 2 000 items, Settings, a file tree of
//! 10 000 files and 1 000 open/close cycles of every overlay, with frame
//! times, script renders and the process's memory. Only public selectors and
//! keys are used. Release builds record no selectors (GPUI keeps them in
//! debug builds only), so there the tests check the app's state instead.

use super::*;

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.
}

fn memory_mb() -> f64 {
    let mut s = cosmo_core::resources::Sampler::new();
    s.refresh();
    s.usage(std::process::id()).memory as f64 / 1_048_576.
}

/// The process's private (committed) memory in MB: what it holds whether
/// or not the system keeps it in RAM (the working set of [`memory_mb`]
/// shrinks when the system trims it). Windows only (`None` elsewhere).
fn private_mb() -> Option<f64> {
    if !cfg!(windows) {
        return None;
    }
    let out = std::process::Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", &format!("(Get-Process -Id {}).PrivateMemorySize64", std::process::id())])
        .output()
        .ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse::<f64>().ok().map(|b| b / 1_048_576.)
}

/// The bytes allocated on the process heap, in MB: what Rust and the C
/// code (the script engine) hold, without the allocator's slack or freed
/// pages kept for reuse. Windows only (`None` elsewhere).
fn heap_mb() -> Option<f64> {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct HeapSummary {
            cb: u32,
            allocated: usize,
            committed: usize,
            reserved: usize,
            max_reserve: usize,
        }
        unsafe extern "system" {
            fn GetProcessHeap() -> isize;
            fn HeapSummary(heap: isize, flags: u32, summary: *mut HeapSummary) -> i32;
        }
        let mut s = HeapSummary { cb: std::mem::size_of::<HeapSummary>() as u32, allocated: 0, committed: 0, reserved: 0, max_reserve: 0 };
        // SAFETY: a plain query of this process's own heap into `s`.
        let ok = unsafe { HeapSummary(GetProcessHeap(), 0, &mut s) } != 0;
        ok.then(|| s.allocated as f64 / 1_048_576.)
    }
    #[cfg(not(windows))]
    None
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

/// Average and 95th percentile of `t` (ms).
fn stats_of(mut t: Vec<f64>) -> (f64, f64) {
    let n = t.len().max(1);
    t.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (t.iter().sum::<f64>() / n as f64, t.get((n * 95 / 100).min(n - 1)).copied().unwrap_or_default())
}

/// What a run of frames cost: the draw alone (`draw`) and the whole cycle
/// (`full`: `before`, the app's own work it set off, then the draw), each
/// as (average, p95) ms, and how many script renders ran.
struct Phase {
    draw: (f64, f64),
    full: (f64, f64),
    renders: u64,
    /// Materializing script descriptions, ms per frame.
    materialize: f64,
    /// Named spans (`jsui::prof`) over the run, and what the script renders
    /// were for (`jsui::bridge::take_causes`).
    spans: String,
}

impl std::fmt::Display for Phase {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:.2}/p95 {:.2} (cycle {:.2}/p95 {:.2}, renders {}, materialize {:.2})", self.draw.0, self.draw.1, self.full.0, self.full.1, self.renders, self.materialize)
    }
}

/// [`frames`] with the whole cycle timed too and the script renders counted.
fn phase(ui: &mut Ui, n: usize, mut before: impl FnMut(&mut Ui, usize)) -> Phase {
    let (mut draw, mut full) = (vec![], vec![]);
    let r0 = renders(ui);
    let m0 = materialized(ui);
    let _ = crate::jsui::prof::take();
    ui.cx.update(|_, cx| crate::jsui::bridge::take_causes(cx));
    for i in 0..n {
        let cycle = Instant::now();
        before(ui, i);
        ui.cx.run_until_parked();
        let start = Instant::now();
        ui.cx.update(|window, cx| {
            window.refresh();
            window.draw(cx).clear(cx);
        });
        draw.push(ms(start.elapsed()));
        full.push(ms(cycle.elapsed()));
    }
    let causes = ui.cx.update(|_, cx| crate::jsui::bridge::take_causes(cx));
    let spans = format!("{} | renders for: {causes}", crate::jsui::prof::take());
    Phase { draw: stats_of(draw), full: stats_of(full), renders: renders(ui) - r0, materialize: (materialized(ui) - m0) / n.max(1) as f64, spans }
}

/// Time spent materializing script descriptions so far (ms).
fn materialized(ui: &mut Ui) -> f64 {
    ui.cx.update(|_, cx| cx.try_global::<crate::jsui::JsUi>().map(|u| ms(u.runtime.read_metrics().materialize_time())).unwrap_or_default())
}

/// Blocking work on the UI thread (processes, file and keychain reads of
/// 1 ms or more: `cosmo_core::perf`) over `n` more cycles of `before` and a
/// draw, by kind and call site. Traced apart from [`phase`]: recording
/// costs time of its own.
fn blocking(ui: &mut Ui, n: usize, before: impl FnMut(&mut Ui, usize)) -> String {
    blocking_reads(ui, n, false, before)
}

/// [`blocking`], with every file read counted (`every`: also those under 1 ms).
fn blocking_reads(ui: &mut Ui, n: usize, every: bool, mut before: impl FnMut(&mut Ui, usize)) -> String {
    cosmo_core::perf::every_read(every);
    cosmo_core::perf::force(true);
    let _ = cosmo_core::perf::take_hits();
    for i in 0..n {
        before(ui, i);
        ui.frame();
    }
    cosmo_core::perf::force(false);
    cosmo_core::perf::every_read(false);
    let mut by: std::collections::BTreeMap<String, (usize, f64)> = Default::default();
    for h in cosmo_core::perf::take_hits() {
        let e = by.entry(format!("{} {} @ {}", h.what, h.detail.chars().take(60).collect::<String>(), h.site)).or_default();
        e.0 += 1;
        e.1 += ms(h.took);
    }
    if by.is_empty() {
        return "none".into();
    }
    by.into_iter().map(|(k, (n, t))| format!("{n}x {t:.1} ms {k}")).collect::<Vec<_>>().join(" | ")
}

/// Close the app. A release build has no selectors to answer "Quit
/// Cosmo?" with: there its agents and terminals are stopped instead.
fn finish(mut ui: Ui) {
    if !cfg!(debug_assertions) {
        let st = ui.state();
        ui.cx.update(|_, cx| st.update(cx, |s, _| s.shutdown_completely()));
        cosmo_core::term::kill_all();
        let _ = ui.close();
        return;
    }
    assert!(ui.close());
}

/// Script renders so far (every surface).
fn renders(ui: &mut Ui) -> u64 {
    ui.cx.update(|_, cx| cx.try_global::<crate::jsui::JsUi>().map(|u| u.runtime.read_metrics().script_renders()).unwrap_or_default())
}

/// Whether `selector` is on screen; `None` in a release build (no selectors).
fn shown(ui: &mut Ui, selector: &str) -> Option<bool> {
    cfg!(debug_assertions).then(|| ui.bounds(selector).is_some())
}

/// Notify the app's state without changing it (what the 400 ms tick does
/// when an agent moved).
fn poke(ui: &mut Ui) {
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |_, cx| cx.notify()));
}

/// The script surfaces on screen now (not those waiting in the pool), by name.
fn live_surfaces(ui: &mut Ui) -> Vec<String> {
    ui.cx.update(|_, cx| {
        let inner = crate::jsui::bridge::inner(cx);
        let mut v: Vec<String> = inner.surfaces.borrow().values().filter(|s| !s.parked).map(|s| s.name.to_string()).collect();
        v.sort();
        v
    })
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
    assert_ne!(shown(&mut ui, &format!("id-{}", ids[1])), Some(false), "the drawer is open with its items");
    assert!(live_surfaces(&mut ui).iter().any(|s| s == "inbox"), "the drawer is open");

    let still = phase(&mut ui, 60, |_, _| {});
    let notify = phase(&mut ui, 60, |ui, _| poke(ui));
    let store = ws.store.clone();
    let first = ids[0].clone();
    let change = phase(&mut ui, 60, |ui, i| {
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
         inbox_frame_still_ms={still} inbox_frame_notify_ms={notify} \
         inbox_frame_change_ms={change} mem_before_mb={mem_before:.1} mem_after_mb={mem_after:.1}"
    );
    // JSUI-ONLY: the script layer's own numbers (not in a build without it).
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    eprintln!("PERF-BLOCKING notify: {}", blocking(&mut ui, 20, |ui, _| poke(ui)));
    eprintln!("PERF-READS 20 frames: {}", blocking_reads(&mut ui, 20, true, |_, _| {}));
    eprintln!("PERF-BLOCKING ticks: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    ui.keys("escape");
    finish(ui);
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
        let list: Vec<_> = inner.surfaces.borrow().values().filter(|s| !s.parked).map(|s| (s.name.to_string(), s.view.clone())).collect();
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

/// Start a task in the main checkout: through the launcher where its
/// selectors exist (debug), else as the launcher's Start does.
fn start_task(ui: &mut Ui, text: &str) {
    if cfg!(debug_assertions) {
        ui.new_task(text, false);
        return;
    }
    let st = ui.state();
    let text = text.to_string();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        let seat = s.config.default_seat("agent");
        s.start_run(cosmo_core::orchestrator::RunSpec { title: text.clone(), prompt: text, seat, placement: cosmo_core::tasks::Placement::Main, is_leader: true, ..Default::default() });
        cx.notify();
    }));
    ui.frame();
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
    let start_spans = crate::jsui::prof::take();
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
        let up = shown(&mut ui, if name == "inbox" { "in-close" } else { "scrim" }) != Some(false);
        ui.keys(if name == "inbox" { "ctrl-i" } else { "escape" });
        ui.frame();
        ui.frame();
        ui.keys(key);
        ui.frame();
        ui.keys(if name == "inbox" { "ctrl-i" } else { "escape" });
        ui.frame();
        overlay_mounts.push(format!("{name}{}:{open}+{}", if up { "" } else { "(not shown)" }, mounts(&mut ui) - before - open));
    }
    let (idle2_avg, idle2_p95) = frames(&mut ui, 60, |_, _| {});
    // A session with a card in its chat, its Changes panel and a toast:
    // the deepest descriptions the window holds.
    start_task(&mut ui, "Measure the depth [perm]");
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
    eprintln!("PERF-SPANS start: {start_spans}");
    // An agent runs (its terminal, its transcript followed): what the app's
    // ticks do on the thread that draws.
    eprintln!("PERF-BLOCKING ticks with an agent: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    finish(ui);
}

/// One chat entry of a long conversation (a prompt, a Markdown reply with
/// code, a tool call with output, a status line).
fn chat_item(k: usize) -> ChatItem {
    use cosmo_core::session::ToolStatus;
    match k % 4 {
        0 => ChatItem::UserMessage { text: format!("Step {k}: look at the parser and tell me what breaks when the input ends with a trailing comma.") },
        1 => ChatItem::AgentText {
            text: format!(
                "Looked at **step {k}**. The parser stops at the comma:\n\n```rust\nfn parse(s: &str) -> Vec<&str> {{\n    s.split(',').collect()\n}}\n```\n\n- the last field is empty\n- the caller does not trim it\n\nI will fix both and add a test."
            ),
        },
        2 => ChatItem::ToolCall { id: format!("t{k}"), name: "Bash".into(), input: format!("cargo test parser::case_{k}"), output: Some("running 1 test\ntest parser::case ... ok\n\ntest result: ok. 1 passed".into()), status: ToolStatus::Ok },
        _ => ChatItem::Status { text: format!("Checkpoint {k}") },
    }
}

/// Sessions saved in `root`'s store (they come back stopped when the
/// workspace opens, without a process): `n` of them, newest first, the
/// first with a chat of `items` entries. Their ids, newest first.
fn saved_sessions(root: &Path, n: usize, items: usize) -> Vec<String> {
    use cosmo_core::orchestrator::{RunRecord, RunSpec};
    let dir = cosmo_core::store::Store::new(root).runs_dir();
    std::fs::create_dir_all(&dir).unwrap();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64;
    let mut ids = vec![];
    for i in 0..n {
        let id = cosmo_core::model::new_id("r");
        let mut chat = cosmo_core::session::Chat::new();
        for k in 0..(if i == 0 { items } else { 6 }) {
            chat.push(chat_item(k));
        }
        let title = format!("Session {i}: fix the parser's trailing comma and add tests for it");
        let rec = RunRecord {
            id: id.clone(),
            spec: RunSpec { title: title.clone(), prompt: title, plain: true, is_leader: true, placement: cosmo_core::tasks::Placement::Main, ..Default::default() },
            state: if i % 3 == 0 { RunState::Done } else { RunState::Stopped },
            cwd: root.to_path_buf(),
            branch: Some("main".into()),
            started: now - 600 * i as i64 - 60,
            ended: Some(now - 600 * i as i64),
            reported: true,
            ever_ready: true,
            chat,
            ..Default::default()
        };
        cosmo_core::store::write_json(&dir.join(format!("{id}.run.json")), &rec).unwrap();
        ids.push(id);
    }
    ids
}

/// Show session `id` in the Agents place.
fn show_session(ui: &mut Ui, id: &str) {
    let st = ui.state();
    let id = id.to_string();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        s.selected_run = Some(id);
        s.place = crate::state::Place::Agents;
        cx.notify();
    }));
}

/// Scroll the wheel at a point of the window (`fx`, `fy`: fractions of its size).
fn wheel(ui: &mut Ui, fx: f32, fy: f32, dy: f32) {
    let size = ui.cx.update(|window, _| window.viewport_size());
    let position = gpui_kit::point(size.width * fx, size.height * fy);
    ui.cx.simulate_event(gpui_kit::MouseMoveEvent { position, pressed_button: None, modifiers: Modifiers::none() });
    ui.cx.simulate_event(gpui_kit::ScrollEvent { position, delta: gpui_kit::ScrollDelta::Pixels(gpui_kit::point(gpui_kit::px(0.), gpui_kit::px(dy))), modifiers: Modifiers::none(), touch_phase: gpui_kit::TouchPhase::Moved, source: Default::default() });
}

/// The sidebar with 50 sessions: start, frames with nothing new, after a
/// state notify, and with one session renamed each frame.
#[test]
#[ignore]
fn perf_sidebar_sessions() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let ids = saved_sessions(&root, 50, 6);
    let tools = temp("cosmo-ui-tools");
    let started = Instant::now();
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let start_ms = ms(started.elapsed());
    ui.frame();
    assert_eq!(ui.runs().len(), 50, "the saved sessions came back");
    // What the app looks up in the background after start (worktrees,
    // pull requests) lands first: a change it brings is a real one.
    ui.pump(1500);
    let mem = memory_mb();
    let on_screen = live_surfaces(&mut ui).join(",");
    let idle = phase(&mut ui, 60, |_, _| {});
    let notify = phase(&mut ui, 60, |ui, _| poke(ui));
    let target = ids[1].clone();
    let rename = phase(&mut ui, 60, |ui, i| {
        let st = ui.state();
        let id = target.clone();
        ui.cx.update(|_, cx| st.update(cx, |s, cx| {
            if let Some(o) = s.orch.as_mut() {
                let _ = o.rename(&id, &format!("Renamed session {i}"));
            }
            s.changed();
            cx.notify();
        }));
    });
    eprintln!(
        "PERF-SIDEBAR sessions=50 surfaces=[{on_screen}] app_start_ms={start_ms:.1} idle_ms={idle} notify_ms={notify} rename_ms={rename} mem_mb={mem:.1}/{:.1}",
        memory_mb()
    );
    eprintln!("PERF-SPANS idle: {}\nPERF-SPANS notify: {}\nPERF-SPANS rename: {}", idle.spans, notify.spans, rename.spans);
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    eprintln!("PERF-BLOCKING notify: {}", blocking(&mut ui, 20, |ui, _| poke(ui)));
    eprintln!("PERF-READS 20 frames: {}", blocking_reads(&mut ui, 20, true, |_, _| {}));
    eprintln!("PERF-BLOCKING ticks: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    finish(ui);
}

/// A chat of 2 000 items: opening it, frames with nothing new, after a
/// state notify, and while the wheel scrolls it.
#[test]
#[ignore]
fn perf_chat_long() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let ids = saved_sessions(&root, 10, 2000);
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.frame();
    let idle = phase(&mut ui, 30, |_, _| {});
    let mem_before = memory_mb();
    let t = Instant::now();
    show_session(&mut ui, &ids[0]);
    ui.frame();
    let open_ms = ms(t.elapsed());
    ui.frame();
    assert!(live_surfaces(&mut ui).iter().any(|s| s == "session"), "the session is on screen: {:?}", live_surfaces(&mut ui));
    assert_eq!(ui.chat(&ids[0]).len(), 2000);
    let still = phase(&mut ui, 60, |_, _| {});
    let notify = phase(&mut ui, 60, |ui, _| poke(ui));
    let scroll = phase(&mut ui, 60, |ui, _| wheel(ui, 0.55, 0.5, 240.));
    let back = phase(&mut ui, 60, |ui, _| wheel(ui, 0.55, 0.5, -240.));
    eprintln!(
        "PERF-CHAT items=2000 idle_ms={idle} open_ms={open_ms:.1} still_ms={still} notify_ms={notify} scroll_up_ms={scroll} scroll_down_ms={back} mem_mb={mem_before:.1}/{:.1}",
        memory_mb()
    );
    eprintln!("PERF-SPANS idle: {}\nPERF-SPANS still: {}\nPERF-SPANS notify: {}\nPERF-SPANS scroll: {}", idle.spans, still.spans, notify.spans, scroll.spans);
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    eprintln!("PERF-BLOCKING notify: {}", blocking(&mut ui, 20, |ui, _| poke(ui)));
    eprintln!("PERF-READS 20 frames: {}", blocking_reads(&mut ui, 20, true, |_, _| {}));
    eprintln!("PERF-BLOCKING ticks: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    finish(ui);
}

/// Settings open: the open, frames with nothing new and after a notify.
#[test]
#[ignore]
fn perf_settings() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.frame();
    let idle = phase(&mut ui, 30, |_, _| {});
    let mut opens = vec![];
    let _ = crate::jsui::prof::take();
    for _ in 0..5 {
        let t = Instant::now();
        ui.keys("ctrl-,");
        ui.frame();
        opens.push(ms(t.elapsed()));
        ui.keys("escape");
        ui.frame();
    }
    let open_spans = crate::jsui::prof::take();
    ui.keys("ctrl-,");
    ui.frame();
    ui.pump(1500);
    assert!(live_surfaces(&mut ui).iter().any(|s| s == "settings"), "Settings is open");
    let still = phase(&mut ui, 60, |_, _| {});
    let notify = phase(&mut ui, 60, |ui, _| poke(ui));
    eprintln!(
        "PERF-SETTINGS idle_ms={idle} open_ms=[{}] still_ms={still} notify_ms={notify} mem_mb={:.1}",
        opens.iter().map(|o| format!("{o:.1}")).collect::<Vec<_>>().join(","),
        memory_mb()
    );
    eprintln!("PERF-SPANS opens (5): {open_spans}\nPERF-SPANS still: {}\nPERF-SPANS notify: {}", still.spans, notify.spans);
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    eprintln!("PERF-BLOCKING notify: {}", blocking(&mut ui, 20, |ui, _| poke(ui)));
    eprintln!("PERF-READS 20 frames: {}", blocking_reads(&mut ui, 20, true, |_, _| {}));
    eprintln!("PERF-BLOCKING ticks: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    ui.keys("escape");
    finish(ui);
}

/// The code viewer's file tree with 10 000 files: opening the place,
/// frames with nothing new, after a notify, and while the wheel scrolls.
#[test]
#[ignore]
fn perf_file_tree() {
    use crate::state::{Place, ProjectView};
    let Some(_g) = setup() else { return };
    let root = repo();
    for i in 0..10_000 {
        std::fs::write(root.join(format!("f{i:05}.rs")), "// a file\n").unwrap();
    }
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "files"]);
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.frame();
    let idle = phase(&mut ui, 30, |_, _| {});
    let mem_before = memory_mb();
    let t = Instant::now();
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        s.place = Place::Project(ProjectView::Code);
        cx.notify();
    }));
    ui.frame();
    let open_ms = ms(t.elapsed());
    // The listing comes from a background job.
    let t = Instant::now();
    ui.wait("the tree", 30, |ui| ui.cx.update(|_, cx| crate::jsui::bridge::props_of(cx, "code").iter().any(|p| p["side"]["tree_sig"].as_u64().is_some_and(|s| s != 0))));
    ui.pump(400);
    ui.frame();
    let listed_ms = ms(t.elapsed());
    assert!(live_surfaces(&mut ui).iter().any(|s| s == "code"), "the code viewer is on screen");
    let still = phase(&mut ui, 60, |_, _| {});
    let notify = phase(&mut ui, 60, |ui, _| poke(ui));
    let scroll = phase(&mut ui, 60, |ui, _| wheel(ui, 0.3, 0.5, -240.));
    eprintln!(
        "PERF-TREE files=10000 idle_ms={idle} open_ms={open_ms:.1} listed_ms={listed_ms:.1} still_ms={still} notify_ms={notify} scroll_ms={scroll} mem_mb={mem_before:.1}/{:.1}",
        memory_mb()
    );
    eprintln!("PERF-SPANS still: {}\nPERF-SPANS notify: {}", still.spans, notify.spans);
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    eprintln!("PERF-BLOCKING notify: {}", blocking(&mut ui, 20, |ui, _| poke(ui)));
    eprintln!("PERF-READS 20 frames: {}", blocking_reads(&mut ui, 20, true, |_, _| {}));
    eprintln!("PERF-BLOCKING ticks: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    finish(ui);
}

/// One overlay of the open/close cycles: how it opens and closes.
enum Toggle {
    Keys(&'static str, &'static str),
    Action(fn() -> Box<dyn gpui_kit::Action>, &'static str),
    Crew,
}

/// Every overlay opened and closed `COSMO_PERF_CYCLES` times (1 000 by
/// default): the open (key to first frame) per overlay, the process's
/// memory after a warm-up and at the end, and the bytes in use on its heap
/// every 100 cycles (what grows for good shows there; private memory also
/// moves with the script engine's collections). The surfaces alive must be
/// the same after each cycle.
#[test]
#[ignore]
fn perf_overlay_cycles() {
    let Some(_g) = setup() else { return };
    let cycles: usize = std::env::var("COSMO_PERF_CYCLES").ok().and_then(|v| v.parse().ok()).unwrap_or(1000);
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.frame();
    let only = std::env::var("COSMO_PERF_ONLY").unwrap_or_default();
    let overlays: Vec<(&str, Toggle)> = vec![
        ("palette", Toggle::Keys("ctrl-k", "escape")),
        // macOS binds it without Shift (⌘J).
        ("jump", Toggle::Keys(if cfg!(target_os = "macos") { "cmd-j" } else { "ctrl-shift-j" }, "escape")),
        ("launcher", Toggle::Keys("ctrl-n", "escape")),
        ("session", Toggle::Keys("ctrl-shift-t", "escape")),
        ("worktree", Toggle::Keys("ctrl-shift-n", "escape")),
        ("settings", Toggle::Keys("ctrl-,", "escape")),
        ("keymap", Toggle::Keys("ctrl-/", "escape")),
        ("inbox", Toggle::Keys("ctrl-i", "ctrl-i")),
        ("bell", Toggle::Action(|| Box::new(crate::ToggleNotifications), "escape")),
        ("ports", Toggle::Action(|| Box::new(crate::ShowPorts), "escape")),
        ("board", Toggle::Action(|| Box::new(crate::overlays::board::ToggleWorkspaceBoard), "escape")),
        ("resources", Toggle::Action(|| Box::new(crate::overlays::resources::ShowResources), "escape")),
        ("crew", Toggle::Crew),
    ];
    let overlays: Vec<(&str, Toggle)> = overlays.into_iter().filter(|(n, _)| only.is_empty() || only.split(',').any(|o| o == *n)).collect();
    let app = ui.app.clone();
    let refocus = |ui: &mut Ui| {
        let app = app.clone();
        ui.cx.update(|window, cx| {
            let f = app.read(cx).focus_handle.clone();
            window.focus(&f, cx);
        });
    };
    // Time passes, and the frames it brings come: the test platform has no
    // frame loop, so what was asked for the next frame (an animation's
    // `request_animation_frame`) is delivered here as the app's platform
    // does, or it would pile up in the window for good.
    let pass = |ui: &mut Ui| {
        ui.cx.executor().advance_clock(Duration::from_millis(100));
        ui.cx.update(|window, cx| {
            window.simulate_next_frame(cx);
        });
    };
    let base = live_surfaces(&mut ui);
    let mut opens: Vec<Vec<f64>> = vec![vec![]; overlays.len()];
    let (mut mem_warm, mut private_warm) = (0., 0.);
    let mut heap = vec![];
    let all = Instant::now();
    for c in 0..cycles.max(11) {
        for (i, (name, how)) in overlays.iter().enumerate() {
            let t = Instant::now();
            match how {
                Toggle::Keys(open, _) => ui.keys(open),
                Toggle::Action(a, _) => {
                    let a = a();
                    ui.cx.update(|window, cx| window.dispatch_action(a, cx));
                    ui.cx.run_until_parked();
                }
                Toggle::Crew => {
                    let st = ui.state();
                    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
                        s.request(crate::state::UiRequest::Crew(None));
                        cx.notify();
                    }));
                    ui.cx.run_until_parked();
                }
            }
            ui.frame();
            opens[i].push(ms(t.elapsed()));
            // Time passes between a click and the next, as for a user: the
            // scripts' short timers (enter animations, focus) run out.
            pass(&mut ui);
            if c == 0 {
                assert!(live_surfaces(&mut ui).len() > base.len(), "{name} opened: {:?}", live_surfaces(&mut ui));
            }
            let close = match how {
                Toggle::Keys(_, k) | Toggle::Action(_, k) => k,
                Toggle::Crew => &"escape",
            };
            ui.keys(close);
            ui.frame();
            pass(&mut ui);
            if live_surfaces(&mut ui) != base {
                // Escape went to a field that kept it: close as the scrim does.
                refocus(&mut ui);
                ui.keys(close);
                ui.frame();
            }
            if live_surfaces(&mut ui) != base {
                let all = ui.cx.update(|_, cx| crate::jsui::bridge::describe(cx));
                let focused = ui.cx.update(|window, cx| format!("{:?}", window.focused(cx)));
                panic!("{name} not closed (cycle {c}): {:?}; surfaces: {all}; focus: {focused}", live_surfaces(&mut ui));
            }
        }
        if c == 10 {
            mem_warm = memory_mb();
            private_warm = private_mb().unwrap_or_default();
        }
        if c % 100 == 10 {
            heap.push(format!("{c}:{:.1}", heap_mb().unwrap_or_default()));
        }
    }
    let total_s = all.elapsed().as_secs_f64();
    let per: Vec<String> = overlays
        .iter()
        .zip(&opens)
        .map(|((name, _), t)| {
            let (avg, p95) = stats_of(t[1..].to_vec());
            format!("{name}:{avg:.2}/{p95:.2}")
        })
        .collect();
    let idle = phase(&mut ui, 60, |_, _| {});
    eprintln!(
        "PERF-CYCLES cycles={} overlays={} total_s={total_s:.1} open_ms(avg/p95)=[{}] mem_after_10_mb={mem_warm:.1} mem_end_mb={:.1} private_after_10_mb={private_warm:.1} private_end_mb={:.1} loads={} idle_after_ms={idle}",
        cycles.max(11),
        overlays.len(),
        per.join(" "),
        memory_mb(),
        private_mb().unwrap_or_default(),
        mounts(&mut ui)
    );
    heap.push(format!("end:{:.1}", heap_mb().unwrap_or_default()));
    eprintln!("PERF-HEAP heap_mb by cycle=[{}]", heap.join(" "));
    ui.cx.update(|_, cx| eprintln!("PERF-JS {}", crate::jsui::perf_line(cx)));
    eprintln!("PERF-BLOCKING notify: {}", blocking(&mut ui, 20, |ui, _| poke(ui)));
    eprintln!("PERF-READS 20 frames: {}", blocking_reads(&mut ui, 20, true, |_, _| {}));
    eprintln!("PERF-BLOCKING ticks: {}", blocking(&mut ui, 10, |ui, _| ui.pump(400)));
    finish(ui);
}

/// A theme change fades over a quarter second: every frame of it, with a
/// session and its Changes panel on screen (the most script surfaces a
/// window shows at once), and the window's frames once it settled.
#[test]
#[ignore]
fn perf_theme_fade() {
    let Some(_g) = setup() else { return };
    let root = repo();
    saved_sessions(&root, 10, 200);
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.frame();
    let on_screen = live_surfaces(&mut ui).join(",");
    let idle = phase(&mut ui, 30, |_, _| {});
    // The test platform draws the fade's frames itself while it runs the
    // app's work (each frame of it asks for the next): time the whole fade
    // and count its script renders; every surface on screen reads the
    // theme, so a fade frame is one render of each.
    let surfaces = on_screen.split(',').count() as f64;
    let mut fades = vec![];
    let mut per_frame = vec![];
    for _ in 0..4 {
        let r0 = renders(&mut ui);
        let _ = crate::jsui::prof::take();
        let start = Instant::now();
        ui.cx.update(|window, cx| window.dispatch_action(Box::new(crate::ToggleTheme), cx));
        ui.frame();
        let total = ms(start.elapsed());
        let n = renders(&mut ui) - r0;
        let frames = (n as f64 / surfaces).max(1.);
        per_frame.push(total / frames);
        fades.push(format!("{total:.0} ms, {n} renders, ~{frames:.0} frames"));
    }
    let spans = crate::jsui::prof::take();
    let (avg, worst) = (per_frame.iter().sum::<f64>() / per_frame.len() as f64, per_frame.iter().cloned().fold(0., f64::max));
    let settled = phase(&mut ui, 30, |_, _| {});
    eprintln!("PERF-FADE surfaces=[{on_screen}] idle_ms={idle} fade_ms_per_frame={avg:.2}/worst {worst:.2} fades=[{}] settled_ms={settled}", fades.join("; "));
    eprintln!("PERF-SPANS last fade: {spans}");
    finish(ui);
}
