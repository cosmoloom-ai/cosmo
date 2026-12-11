//! Scheduled automations in the running app: a due automation starts a
//! (fake) agent session with its prompt, a slot older than its grace is
//! recorded as missed, a failing precheck skips its run, an automation of a
//! workspace that is not open is unavailable, and Run now on the Agents
//! page's Automations tab starts a run without the precheck. Only the fake
//! agent script ever runs.

use super::*;
use crate::state::{HubTab, Place};
use cosmo_core::automations::{self, Draft, Precheck, RunStatus, Trigger, schedule};

fn draft(name: &str, root: &Path) -> Draft {
    Draft {
        name: name.into(),
        prompt: format!("{name} prompt"),
        agent: Some(AgentKind::CLAUDE_CODE),
        workspace: root.to_path_buf(),
        schedule: schedule::build_rrule(schedule::Preset::Hourly, 0, 0, 1),
        timezone: "UTC".into(),
        enabled: true,
        ..Default::default()
    }
}

fn status_of(id: &str) -> Vec<(RunStatus, Trigger, Option<String>)> {
    automations::load().runs_of(id).into_iter().map(|r| (r.status, r.trigger, r.session.clone())).collect()
}

#[test]
fn due_missed_prechecked_unavailable_and_run_now() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let wt_base = temp("cosmo-ui-wt");
    let elsewhere = temp("cosmo-ui-closed");
    let now = cosmo_core::model::now();
    let hour_ago = now - now.rem_euclid(3600);
    // Four automations, each made "a day ago" and due at the last full hour.
    let made = automations::update(|b| {
        b.automations.clear();
        b.runs.clear();
        let mut out = vec![];
        for (name, d) in [
            ("Due", draft("Due", &root)),
            ("Missed", Draft { missed_run_grace_minutes: Some(1), ..draft("Missed", &root) }),
            ("Prechecked", Draft { precheck: Some(Precheck { command: "exit 3".into(), timeout_secs: 30 }), ..draft("Prechecked", &root) }),
            ("Closed", draft("Closed", &elsewhere)),
        ] {
            let mut a = b.create(&d, now - 86_400).unwrap();
            // "Missed" was due three hours ago: beyond its one-minute grace.
            a.next_run_at = if name == "Missed" { hour_ago - 3 * 3600 } else { hour_ago };
            if let Some(m) = b.automations.iter_mut().find(|m| m.id == a.id) {
                m.next_run_at = a.next_run_at;
            }
            out.push(a);
        }
        out
    })
    .unwrap();
    let (due, missed, pre, closed) = (&made[0], &made[1], &made[2], &made[3]);
    // The Missed slot is three hours old only if now is within its first minutes of the hour;
    // otherwise its latest slot is the last full hour, still later than its minute plus the start tolerance.
    let late = now - hour_ago > 3 * 60;

    let mut ui = Ui::open(config(&fake_agent(&tools), &wt_base), &root);
    let args = |root: &Path, id: &str| std::fs::read_to_string(root.join(format!(".cosmo/runs/{id}.args.txt"))).unwrap_or_default();
    ui.wait("the due automation's session", 60, |ui| {
        status_of(&due.id).first().and_then(|r| r.2.clone()).is_some_and(|s| ui.runs().iter().any(|r| r.id == s) && !args(&root, &s).is_empty())
    });
    let (st, trigger, session) = status_of(&due.id)[0].clone();
    assert!(matches!(st, RunStatus::Dispatched | RunStatus::Completed), "{st:?}");
    assert_eq!(trigger, Trigger::Scheduled);
    let session = session.unwrap();
    assert!(carries(&args(&root, &session), "Due prompt"), "the prompt is the session's first message");
    let info = ui.runs().into_iter().find(|r| r.id == session).unwrap();
    assert_eq!(info.title, "Due");
    assert!(cosmo_core::git::same_path(&info.cwd, &root));

    ui.wait("the other slots to be recorded", 30, |_| !status_of(&pre.id).is_empty() && status_of(&pre.id)[0].0 != RunStatus::Pending && !status_of(&closed.id).is_empty());
    let book = automations::load();
    let pre_run = book.latest_run(&pre.id).unwrap();
    assert_eq!(pre_run.status, RunStatus::SkippedPrecheck);
    assert_eq!(pre_run.precheck.as_ref().and_then(|p| p.exit_code), Some(3));
    assert_eq!(book.latest_run(&closed.id).unwrap().status, RunStatus::SkippedUnavailable);
    if late {
        assert_eq!(book.latest_run(&missed.id).unwrap().status, RunStatus::SkippedMissed);
    }
    // Each moved on to its next slot.
    for a in &book.automations {
        assert!(a.next_run_at > now, "{} still due", a.name);
    }

    // The Automations tab: select Prechecked, Run now (no precheck this time).
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.place = Place::Hub(HubTab::Automations);
            cx.notify();
        })
    });
    ui.pump(300);
    ui.click(&format!("auto-row-{}", pre.id));
    ui.click("auto-run-now");
    ui.wait("the manual run", 60, |ui| {
        status_of(&pre.id).first().is_some_and(|r| r.1 == Trigger::Manual && r.2.as_ref().is_some_and(|s| ui.runs().iter().any(|x| &x.id == s)))
    });
    assert!(automations::load().latest_run(&pre.id).unwrap().precheck.is_none(), "Run now skips the precheck");

    // New automation: saving an empty editor says what is missing.
    ui.click("hub-new-automation");
    assert!(ui.bounds("auto-editor-save").is_some());
    let before = automations::load().automations.len();
    ui.click("auto-editor-save");
    assert!(ui.bounds("auto-editor-save").is_some(), "the editor stays open with the error");
    assert_eq!(automations::load().automations.len(), before);
    ui.click("auto-editor-cancel");
    assert!(ui.bounds("auto-editor-save").is_none());

    // Pausing from the detail switch.
    ui.click("auto-enabled");
    ui.wait("the automation to pause", 10, |_| automations::load().get(&pre.id).is_some_and(|a| !a.enabled));
    assert!(ui.close());
    let _ = automations::update(|b| {
        b.automations.clear();
        b.runs.clear();
    });
}
