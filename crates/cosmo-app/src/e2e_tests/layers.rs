//! The window's layers and what waits for them: onboarding keeps the
//! keyboard (the app's shortcuts open nothing under it) and Escape asks to
//! skip; the confirmation dialog takes the keyboard, Escape cancels and the
//! keyboard comes back; a hover label still waiting to show when a click
//! opened a dialog stays hidden; the feature tip waits while something is
//! over the page and "Got it" dismisses it; the welcome screen opens a
//! recent folder. No agents run.

use super::*;

fn open_app() -> Ui {
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root)
}

/// Onboarding and its "Skip onboarding?" confirmation: open, the main
/// action (Skip), close (Escape, twice).
#[test]
fn onboarding_keeps_the_keyboard_and_its_confirmation_answers_escape() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    ui.cx.dispatch_action(crate::ShowOnboarding);
    ui.wait("the onboarding", 15, |ui| ui.bounds("ob-next").is_some());

    // The app's shortcuts open nothing under it.
    for keys in ["ctrl-n", "ctrl-k", "ctrl-/", "ctrl-i"] {
        ui.keys(keys);
        ui.pump(100);
    }
    assert!(ui.bounds("la-start").is_none() && ui.bounds("palette").is_none() && ui.bounds("keymap").is_none() && ui.bounds("inbox-drawer").is_none(), "nothing opened under the onboarding");
    assert!(ui.bounds("ob-next").is_some(), "the onboarding stays");

    // Escape asks to skip; Escape again cancels and the onboarding has the
    // keyboard again (a third Escape asks again).
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("confirm-ok").is_some(), "Escape asks to skip");
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("confirm-ok").is_none(), "Escape cancels the question");
    assert!(ui.bounds("ob-next").is_some(), "and not the onboarding");
    ui.keys("escape");
    ui.pump(200);
    assert!(ui.bounds("confirm-ok").is_some(), "the keyboard came back to the onboarding");

    // Skip: it ends, the app's keys work again.
    ui.click("confirm-ok");
    ui.pump(200);
    assert!(ui.bounds("onboarding").is_none(), "skipped");
    assert_eq!(ui.read(|s| s.prefs.onboarding), crate::prefs::Onboarding::Done);
    ui.keys("ctrl-n");
    ui.pump(200);
    assert!(ui.bounds("la-start").is_some(), "the shortcuts work after it");
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}

/// A press on the settings gear before its label showed: Settings opens and
/// the label does not come up over it later.
#[test]
fn a_hover_label_waiting_when_a_click_opens_a_dialog_stays_hidden() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    let gear = ui.bounds("foot-settings").expect("the settings gear");
    ui.cx.simulate_mouse_move(gear.center(), None, Modifiers::none());
    ui.pump(100);
    ui.cx.simulate_click(gear.center(), Modifiers::none());
    ui.frame();
    ui.pump(1500);
    assert!(ui.bounds("jsui-tooltip").is_none(), "no label over the dialog the click opened");
    ui.keys("escape");
    ui.pump(200);
    // The label still shows for a pointer that just rests there.
    let collapse = ui.bounds("side-collapse").expect("the hide button");
    ui.cx.simulate_mouse_move(collapse.center(), None, Modifiers::none());
    ui.pump(1000);
    assert!(ui.bounds("jsui-tooltip").is_some(), "a resting pointer gets its label");
    assert!(ui.close());
}

/// The feature tip: shown over a calm page, waits while the palette is
/// open, "Got it" dismisses it for good (the next one comes).
#[test]
fn the_feature_tip_waits_for_a_clear_page_and_got_it_dismisses_it() {
    let Some(_g) = setup() else { return };
    crate::tips::show_in_tests();
    let mut ui = open_app();
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.prefs.tips_seen.clear();
            cx.notify();
        })
    });
    ui.frame();
    ui.wait("the tip", 10, |ui| ui.bounds("feature-tip").is_some());

    ui.keys("ctrl-k");
    ui.wait("the palette", 15, |ui| ui.bounds("palette").is_some());
    ui.frame();
    assert!(ui.bounds("feature-tip").is_none(), "the tip waits while the palette is open");
    ui.keys("escape");
    ui.pump(200);
    ui.frame();
    ui.wait("the tip back", 10, |ui| ui.bounds("feature-tip").is_some());

    let first = crate::tips::next(&[]).map(|t| t.id).unwrap();
    ui.click("tip-ok");
    ui.pump(200);
    assert!(ui.read(|s| s.prefs.tips_seen.iter().any(|x| x == first)), "Got it keeps the tip away");
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}

/// The welcome screen (no workspace open): its Open folder button and a
/// recent folder that opens.
#[test]
fn the_welcome_screen_opens_a_recent_folder() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut prefs = crate::prefs::UiPrefs::load();
    prefs.open_workspaces = Some(vec![]);
    prefs.active_workspace = None;
    prefs.save();
    let mut cfg = config(&fake_agent(&tools), &temp("cosmo-ui-wt"));
    cfg.recent = vec![root.clone()];
    let mut ui = Ui::restart(cfg);
    assert!(ui.read(|s| s.ws.is_none()), "no workspace open");
    assert!(ui.bounds("open-folder").is_some() && ui.bounds("recent-0").is_some(), "the welcome screen with a recent folder");
    ui.click("recent-0");
    ui.wait("the workspace", 15, |ui| ui.read(|s| s.ws.is_some()));
    assert!(cosmo_core::git::same_path(&ui.read(|s| s.ws.as_ref().unwrap().root.clone()), &root));
    assert!(ui.bounds("open-folder").is_none(), "the welcome screen went");
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}

/// Settings › General › Welcome tour "Show again" right after Ctrl+,: the
/// onboarding replaces Settings, its card on its scrim. Again after it was
/// skipped once (its script view then comes from the pool) and after a dev
/// reload meanwhile (the pooled view loads again): the card is drawn, never
/// an empty scrim.
#[test]
fn show_again_right_after_opening_settings_shows_the_onboarding() {
    let Some(_g) = setup() else { return };
    let mut ui = open_app();
    for round in 0..3 {
        if round == 2 {
            // A script saved meanwhile (dev): every surface loads again.
            ui.cx.update(|_, cx| cx.global_mut::<crate::jsui::JsUi>().generation += 1);
            ui.frame();
        }
        ui.keys("ctrl-,");
        ui.click("ob-reopen");
        ui.pump(300);
        assert!(ui.bounds("set-close").is_none(), "round {round}: Settings made way");
        assert!(ui.bounds("onboarding-scrim").is_some() && ui.bounds("ob-next").is_some(), "round {round}: the onboarding's card is on its scrim");
        ui.click("ob-skip");
        ui.click("confirm-ok");
        ui.pump(200);
        assert!(ui.bounds("onboarding-scrim").is_none() && ui.bounds("scrim").is_none(), "round {round}: nothing is left over the window");
    }
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}
