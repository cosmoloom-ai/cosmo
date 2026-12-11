//! Look and layout: the composer follows the chat's text size, long toast
//! text stays inside the toast, menus open under their trigger, and a new
//! crew gets its own badge (changed from the crew editor).

use super::*;

fn set_prefs(ui: &mut Ui, f: impl FnOnce(&mut crate::prefs::UiPrefs)) {
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            f(&mut s.prefs);
            cx.notify();
        })
    });
    ui.pump(200);
}

#[test]
fn composer_follows_the_chat_text_size() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);
    set_prefs(&mut ui, |p| p.chat.text_size = 13.);

    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session at its prompt", 60, |ui| ui.runs().first().is_some_and(|r| !r.starting && r.state == RunState::Idle));
    ui.click("v-chat");
    let small = ui.bounds("composer").expect("the composer");
    set_prefs(&mut ui, |p| p.chat.text_size = 20.);
    let large = ui.bounds("composer").expect("the composer");
    // One line of draft at 20 px is taller than at 13 px (the field, its
    // placeholder and its line height follow the chat's text size).
    assert!(large.size.height >= small.size.height + gpui_kit::px(6.), "composer {:?} at 13 px, {:?} at 20 px", small.size, large.size);
    set_prefs(&mut ui, |p| p.chat.text_size = 13.);
    assert!(ui.close());
}

#[test]
fn long_toast_text_stays_inside_the_toast() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let long = format!("error: process didn't exit successfully: {} (exit code: 101) {}", "C:\\Users\\someone\\Development\\a-very-long-folder-name-without-any-spaces\\target\\debug\\build\\ring-7f1d2c3b4a5e6f70\\build-script-build", "and more words ".repeat(40));
    let st = ui.state();
    ui.cx.update(|_, cx| st.update(cx, |s, cx| {
        s.toast(long.clone(), true);
        cx.notify();
    }));
    let toast = ui.bounds("toast").expect("the toast");
    let text = ui.bounds("toast-text").expect("its text");
    assert!(toast.size.width <= gpui_kit::px(421.), "the toast keeps its width: {:?}", toast.size);
    assert!(text.right() <= toast.right() && text.bottom() <= toast.bottom() + gpui_kit::px(1.), "the text {text:?} stays inside the toast {toast:?}");
    // Wrapped (several lines), but cut short: five lines at most.
    assert!(text.size.height > gpui_kit::px(30.) && text.size.height <= gpui_kit::px(5. * 19. + 1.), "{:?}", text.size);
    assert!(ui.close());
}

#[test]
fn menus_open_under_their_trigger_and_crews_get_their_own_badge() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = cosmo_core::store::Store::new(&root);
    let seat = cosmo_core::crew::Seat::default();
    cosmo_core::crew::upsert(&store, cosmo_core::crew::Crew { id: "c-first".into(), name: "First".into(), leader: seat, ..Default::default() }).unwrap();
    let first = cosmo_core::crew::load(&store)[0].badge();

    ui.click("nav-agents");
    ui.click("hub-t-crews");
    ui.click("hub-new-crew");
    ui.wait("the crew editor", 15, |ui| ui.bounds("crew-badge").is_some());
    // Templates: the menu opens under its button, not over it.
    ui.click("crew-tpl");
    let trigger = ui.bounds("crew-tpl").unwrap();
    let menu = ui.bounds("menu").expect("the templates menu");
    assert!(menu.top() >= trigger.bottom(), "menu {menu:?} under its trigger {trigger:?}");
    // A second click on the trigger closes it (not shut and opened again).
    ui.click("crew-tpl");
    assert!(ui.bounds("menu").is_none(), "a second click on its trigger closes the menu");

    // The badge picker: another icon, then save.
    ui.click("crew-badge");
    let trigger = ui.bounds("crew-badge").unwrap();
    let menu = ui.bounds("menu").expect("the badge menu");
    assert!(menu.top() >= trigger.bottom(), "menu {menu:?} under its trigger {trigger:?}");
    let pick = (first.icon as usize + 3) % CREW_ICONS_LEN;
    ui.click(&format!("crew-badge-icon-{pick}"));
    ui.click("crew-save");
    ui.wait("the crew saved", 15, |_| cosmo_core::crew::load(&store).len() == 2);
    let second = cosmo_core::crew::load(&store)[1].badge();
    assert_eq!(second.icon as usize, pick, "the icon picked in the editor was saved");
    assert_ne!(second.tone, first.tone, "a new crew does not get the previous crew's colour");
    assert!(ui.close());
}

const CREW_ICONS_LEN: usize = crate::ui::CREW_ICONS.len();
