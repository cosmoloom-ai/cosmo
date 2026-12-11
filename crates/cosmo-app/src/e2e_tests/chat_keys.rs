//! The chat's keys, headless: Ctrl+F opens find in the conversation and
//! finds the text typed into it; in the message box Enter sends, Shift+Enter
//! starts a new line and Ctrl+Enter steers (types the message into the
//! running turn instead of queueing it). Only the fake agent runs.

use super::*;
use serde_json::Value;

/// The find bar the session surface was last told to draw (`null`: none).
fn find_bar(ui: &mut Ui) -> Value {
    fn walk(v: &Value) -> Option<Value> {
        match v {
            Value::Object(o) => o.get("find").filter(|f| f.is_object()).cloned().or_else(|| o.values().find_map(walk)),
            Value::Array(a) => a.iter().find_map(walk),
            _ => None,
        }
    }
    ui.frame();
    let props = ui.cx.update(|_, cx| crate::jsui::bridge::props_of(cx, "session"));
    props.iter().find_map(walk).unwrap_or(Value::Null)
}

fn user_messages(ui: &mut Ui, run: &str) -> Vec<String> {
    ui.chat(run).into_iter().filter_map(|i| if let ChatItem::UserMessage { text } = i { Some(text) } else { None }).collect()
}

fn queued(ui: &mut Ui, run: &str) -> Vec<String> {
    ui.read(|s| s.orch.as_ref().and_then(|o| o.chat(run)).map(|c| c.queued).unwrap_or_default())
}

/// A chat session at its prompt, its chat on screen.
fn chat_session(ui: &mut Ui) -> String {
    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session at its prompt", 60, |ui| ui.runs().first().is_some_and(|r| !r.starting && r.state == RunState::Idle));
    ui.click("v-chat");
    ui.runs()[0].id.clone()
}

/// Ctrl+F in the chat opens the find bar with the keyboard in its field;
/// what is typed there is found in the conversation ("1 / 1"), Enter
/// steps, Escape closes the bar.
#[test]
fn ctrl_f_finds_in_the_chat() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let run = chat_session(&mut ui);

    ui.click_text("composer");
    ui.type_text("hello there");
    ui.keys("enter");
    ui.wait("the reply", 30, |ui| ui.chat(&run).iter().any(|i| matches!(i, ChatItem::AgentText { text } if text == "Fine, thanks")));

    assert!(find_bar(&mut ui).is_null(), "no find bar before Ctrl+F");
    // Cmd+F on macOS, where a text field takes Ctrl+F (forward a character).
    ui.keys(if cfg!(target_os = "macos") { "cmd-f" } else { "ctrl-f" });
    ui.pump(200);
    let bar = find_bar(&mut ui);
    assert!(bar.is_object(), "Ctrl+F opens the find bar");
    assert!(ui.bounds("find-bar").is_some(), "the find bar is on screen");
    assert_eq!(bar["label"], "", "nothing looked for yet");

    // The keyboard is in the find field: typing looks for the reply.
    ui.type_text("thanks");
    ui.pump(300);
    assert_eq!(find_bar(&mut ui)["label"], "1 / 1", "the reply is found: {}", find_bar(&mut ui));
    ui.type_text("x");
    ui.pump(300);
    assert_ne!(find_bar(&mut ui)["label"], "1 / 1", "a word that is not there is not found");
    ui.keys("backspace");
    ui.pump(300);
    assert_eq!(find_bar(&mut ui)["label"], "1 / 1");
    // "hello" is in the user's message and not in the reply.
    for _ in 0.."thanks".len() {
        ui.keys("backspace");
    }
    ui.type_text("hello");
    ui.pump(300);
    assert_eq!(find_bar(&mut ui)["label"], "1 / 1", "the user's own message is found too");

    ui.keys("escape");
    ui.pump(200);
    assert!(find_bar(&mut ui).is_null(), "Escape closes the find bar");
    assert!(ui.bounds("find-bar").is_none());
    assert!(ui.close());
}

/// The message box keys: Shift+Enter starts a new line (nothing is sent),
/// Enter sends the whole message; while the agent works, Enter queues the
/// next message and Ctrl+Enter steers it into the running turn at once.
#[test]
fn composer_enter_sends_shift_enter_breaks_ctrl_enter_steers() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let run = chat_session(&mut ui);
    let typed = root.join(format!(".cosmo/runs/{run}.typed.txt"));
    let typed_text = || std::fs::read_to_string(&typed).unwrap_or_default();

    ui.click_text("composer");
    ui.type_text("first line");
    ui.keys("shift-enter");
    ui.type_text("second line");
    ui.pump(500);
    assert!(user_messages(&mut ui, &run).is_empty(), "Shift+Enter sends nothing");
    assert!(typed_text().is_empty(), "the agent got nothing yet");

    ui.keys("enter");
    ui.wait("the message", 20, |ui| !user_messages(ui, &run).is_empty());
    assert_eq!(user_messages(&mut ui, &run), vec!["first line\nsecond line".to_string()], "Enter sends both lines as one message");
    ui.wait("the turn", 20, |ui| ui.runs()[0].state == RunState::Working);

    // The agent is working: Enter queues.
    ui.type_text("later please");
    ui.keys("enter");
    ui.pump(300);
    assert_eq!(queued(&mut ui, &run), vec!["later please".to_string()], "Enter while it works queues the message");
    assert!(!typed_text().contains("later please"), "a queued message is not typed into the agent");

    // Ctrl+Enter steers: sent into the running turn now, not queued.
    ui.type_text("change course");
    ui.keys("ctrl-enter");
    ui.pump(300);
    assert_eq!(queued(&mut ui, &run), vec!["later please".to_string()], "the steered message skipped the queue");
    assert!(user_messages(&mut ui, &run).iter().any(|m| m == "change course"), "it shows as sent at once");

    // The agent reads it before the queued one, which goes in when the
    // turn ends.
    ui.wait("both messages in the agent", 60, |_| typed_text().contains("later please"));
    let got = typed_text();
    let (steered, later) = (got.find("change course").expect("the steered message reached the agent"), got.find("later please").unwrap());
    assert!(steered < later, "the steered message went in first: {got}");
    assert!(ui.close());
}
