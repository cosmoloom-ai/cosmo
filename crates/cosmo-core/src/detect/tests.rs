use super::places::{Place, is_rule};
use super::*;

fn screen(lines: &[&str]) -> String {
    lines.join("\n")
}

fn verdict(agent_id: &str, text: &str, title: &str) -> Option<State> {
    // The built-in rules: another test swaps local files in and out meanwhile.
    let set = built_in(catalogue_label(agent_id).unwrap_or(agent_id)).unwrap_or_else(|| panic!("no rules for {agent_id}"));
    set.read(Screen { text, title, progress: "" }).map(|v| v.state)
}

fn cut(text: &str, p: Place) -> &str {
    p.cut(&Screen { text, ..Default::default() })
}

#[test]
fn every_built_in_set_compiles_and_the_catalogue_maps_to_it() {
    for (label, _) in BUILT_IN {
        let set = built_in(label).unwrap_or_else(|| panic!("{label}"));
        assert!(set.revision.is_some(), "{label} has a revision");
    }
    for kind in crate::providers::AgentKind::all() {
        if let Some(label) = catalogue_label(kind.id()) {
            assert!(built_in(label).is_some(), "{} → {label}", kind.id());
        }
    }
    assert_eq!(for_agent("antigravity").map(|s| s.agent.as_str()), Some("agy"));
    assert_eq!(for_agent("qwen_code").map(|s| s.agent.as_str()), Some("qwen"));
    assert_eq!(for_agent("opencode2").map(|s| s.agent.as_str()), Some("opencode"));
    assert_eq!(built_in("claude-code").map(|s| s.agent.as_str()), Some("claude"), "other names");
    assert!(for_agent("aider").is_none());
}

/// Antigravity: "esc to cancel" under the prompt box is work; its
/// permission list is a question; at rest nothing decides.
#[test]
fn antigravity_footer_dialog_and_rest() {
    let working = screen(&["> fix the failing test", "", "⠙ Reading crates/cosmo-core/src/term.rs", "", "────────────────────────────────────────", "> ", "────────────────────────────────────────", "  esc to cancel"]);
    assert_eq!(verdict("antigravity", &working, ""), Some(State::Working));
    assert!(!crate::term::screen_asks(&working.lines().map(str::to_string).collect::<Vec<_>>()));
    let asking = screen(&[
        "  Run command",
        "  cargo test -p cosmo-core",
        "",
        "  ❯ Allow once",
        "    Allow for this conversation",
        "    Deny",
        "",
        "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
        "  esc to cancel",
    ]);
    assert_eq!(verdict("antigravity", &asking, ""), Some(State::Blocked));
    let rest = screen(&["  Done: the test passes now.", "", "──────────", "> ", "──────────", "  ? for shortcuts"]);
    assert_eq!(verdict("antigravity", &rest, ""), None);
}

#[test]
fn claude_dialogs_and_title() {
    let bash = screen(&[
        " Bash command",
        "",
        "   rm -rf build",
        "   Remove the build folder",
        "",
        " Do you want to proceed?",
        " ❯ 1. Yes",
        "   2. No, and tell Claude what to do differently (esc)",
    ]);
    assert_eq!(verdict("claude_code", &bash, ""), Some(State::Blocked));
    let trust = screen(&[" Do you trust the files in this folder?", " ❯ 1. Yes, proceed", "   2. No, exit", "", " Enter to confirm · Esc to cancel"]);
    assert_eq!(verdict("claude_code", &trust, ""), Some(State::Blocked));
    assert_eq!(verdict("claude_code", "", "⠂ Claude Code"), Some(State::Working));
    assert_eq!(verdict("claude_code", "", "◑ Claude Code"), Some(State::Working));
    assert_eq!(verdict("claude_code", "", "✳ Claude Code"), Some(State::Idle));
    let turn = screen(&["> refactor", "", "✻ Thinking… (12s · ↓ 300 tokens)", "", "────────", "❯ ", "────────", "  ⏵⏵ accept edits on · esc to interrupt"]);
    assert_eq!(verdict("claude_code", &turn, ""), Some(State::Working));
    let rest = screen(&["● Done.", "", "────────", "❯ ", "────────", "  ? for shortcuts"]);
    assert_eq!(verdict("claude_code", &rest, ""), Some(State::Idle));
    let viewer = screen(&["…", "  Showing detailed transcript · ctrl+o to toggle"]);
    let v = built_in("claude").unwrap().read(Screen { text: &viewer, ..Default::default() }).unwrap();
    assert!(v.hold && v.rule == "transcript-viewer");
    // Output of an unrelated program decides nothing.
    assert_eq!(verdict("claude_code", "FAKE AGENT r-1\ngot hello", ""), None);
}

#[test]
fn gemini_cancel_hint_is_work_and_apply_is_a_question() {
    assert_eq!(verdict("gemini", "⠼ Thinking about it (esc to cancel, 3s)", ""), Some(State::Working));
    let apply = screen(&["│ Apply this change?", "│ ● 1. Yes, allow once", "│   2. No"]);
    assert_eq!(verdict("gemini", &apply, ""), Some(State::Blocked));
}

#[test]
fn a_few_more_agents() {
    assert_eq!(verdict("codex", "", "⠹ codex"), Some(State::Working));
    assert_eq!(verdict("codex", "", "Action Required"), Some(State::Blocked));
    assert_eq!(verdict("codex", "• Working (12s • esc to interrupt)\n\n› ", ""), Some(State::Working));
    assert_eq!(verdict("hermes", "", "⏳ hermes"), Some(State::Working));
    assert_eq!(verdict("hermes", "", "✓ hermes"), Some(State::Idle));
    assert_eq!(verdict("maki", "hi\n ⠋ [BUILD] model", ""), Some(State::Working));
    assert_eq!(verdict("maki", "hi\n [BUILD] model", ""), Some(State::Idle));
    assert_eq!(verdict("pi", "\n⠋ Working\n", ""), Some(State::Working));
    assert_eq!(verdict("opencode", "△ Permission required\n esc dismiss", ""), Some(State::Blocked));
    assert_eq!(verdict("droid", "Run it?\n> Yes, allow\n  No, cancel", ""), Some(State::Blocked));
}

#[test]
fn ranks_negation_places_and_hold() {
    let set = compile(
        r#"
agent = "test"

[[rule]]
id = "low"
state = "idle"
rank = 1
when = 'has "match"'

[[rule]]
id = "high"
state = "working"
rank = 10
when = '''has "MATCH" and (~ /w[io]n/ or has "fallback") and not has "blocked"'''

[[rule]]
id = "bottom"
state = "blocked"
rank = 20
in = "tail(1)"
when = 'line /^exact line$/'

[[rule]]
id = "picker"
state = "hold"
rank = 30
when = 'has "select model"'

[[rule]]
id = "tie"
state = "blocked"
rank = 1
when = 'has "match"'
"#,
    )
    .unwrap();
    let d = |s: &str| set.read(Screen { text: s, ..Default::default() }).map(|v| (v.rule, v.state));
    assert_eq!(d("match win"), Some(("high", State::Working)));
    assert_eq!(d("match win blocked"), Some(("low", State::Idle)), "a tie goes to the earlier rule");
    assert_eq!(d("exact line\nmatch"), Some(("low", State::Idle)));
    assert_eq!(d("match\nexact line\n\n"), Some(("bottom", State::Blocked)));
    assert_eq!(d("nothing"), None);
    let picker = set.read(Screen { text: "Select model", ..Default::default() }).unwrap();
    assert!(picker.hold && picker.state == State::Unknown);
}

#[test]
fn bad_rule_files_are_refused() {
    let one = |extra: &str, when: &str| format!("agent = \"x\"\n{extra}\n[[rule]]\nid = \"r\"\nstate = \"idle\"\nwhen = '{when}'\n");
    assert!(compile(&one("", r#"has "a""#)).is_ok());
    assert!(compile("agent = \"x\"\n").is_err(), "no rules");
    assert!(compile(&one("", r#"nowhere has "a""#)).is_err(), "unknown place");
    assert!(compile(&one("", "~ /(/")).is_err(), "bad regex");
    assert!(compile(&one("", r#"not has "a""#)).is_err(), "only a negation");
    assert!(compile(&one("", r#"has "a" and"#)).is_err(), "dangling and");
    assert!(compile(&one("", r#"has "a"#)).is_err(), "unclosed text");
    assert!(compile(&one("", r#"tail has "a""#)).is_err(), "tail needs a count");
    assert!(compile(&one("", r#"tail(0) has "a""#)).is_err());
    assert!(compile(&one("surprise = 1", r#"has "a""#)).is_err(), "unknown key");
    assert!(compile(&one("needs_engine = 99", r#"has "a""#)).is_err(), "newer engine");
    assert!(compile("agent = \"x\"\n[[rule]]\nid = \"r\"\nstate = \"hold\"\nshows = true\nwhen = 'has \"a\"'\n").is_err(), "hold cannot show");
    assert!(compile("agent = \"x\"\n[[rule]]\nid = \"r\"\nstate = \"asleep\"\nwhen = 'has \"a\"'\n").is_err());
    let long = format!("has \"{}\"", "a".repeat(600));
    assert!(compile(&one("", &long)).is_err(), "too long");
}

#[test]
fn places_cut_the_screen() {
    let s = "reply\nabove\n────\n❯ typed\n────\nfooter";
    assert_eq!(cut(s, Place::Box), "❯ typed\n");
    assert_eq!(cut(s, Place::AboveBox), "reply\nabove\n");
    assert_eq!(cut(s, Place::LastAboveBox), "above");
    assert_eq!(cut(s, Place::Footer), "footer");
    assert_eq!(cut("a\nb\n\nc", Place::Tail(2)), "b\n\nc");
    assert_eq!(cut("a\nb\nc", Place::Rows(2)), "b\nc");
    assert_eq!(cut("\na\nb\nc", Place::Head(2)), "\na\nb\n");
    assert_eq!(cut("x\n› typed\nafter", Place::AfterPrompt), "after");
    assert_eq!(cut("x\n› typed\nafter", Place::BeforePrompt), "x\n");
    assert_eq!(cut("no box here", Place::Box), "");
    assert_eq!(cut("no box here", Place::Footer), "no box here");
    assert!(is_rule("  ──────  ") && is_rule("─── label ") && !is_rule("─ x") && !is_rule("text"));
    assert_eq!(cut("", Place::Tail(3)), "");
    assert_eq!(cut("a\n\n", Place::Tail(5)), "a\n\n");
}

/// Local files replace a built-in set; a broken file or one written for
/// another agent is ignored with a warning; a reload picks up changes.
#[test]
fn local_files_replace_built_ins_and_reload() {
    let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-screen-rules"));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("maki.toml");
    std::fs::write(&file, "agent = \"maki\"\nrevision = \"local-1\"\n\n[[rule]]\nid = \"mine\"\nstate = \"blocked\"\nrank = 10\nwhen = 'has \"halt and catch fire\"'\n").unwrap();
    std::fs::write(dir.join("muse.toml"), "agent = \"codex\"\n\n[[rule]]\nid = \"x\"\nstate = \"idle\"\nwhen = 'has \"x\"'\n").unwrap();
    std::fs::write(dir.join("kiro.toml"), "this is not toml [").unwrap();
    let all = set_override_dir(&dir);
    let get = |id: &str| all.iter().find(|a| a.agent == id).unwrap().clone();
    assert_eq!(get("maki").origin, Origin::File(file.clone()));
    assert_eq!(get("maki").rules.revision.as_deref(), Some("local-1"));
    assert!(get("muse").warning.as_deref().is_some_and(|w| w.contains("written for codex")), "{:?}", get("muse").warning);
    assert_eq!(get("muse").origin, Origin::BuiltIn);
    assert!(get("kiro").warning.as_deref().is_some_and(|w| w.contains("does not compile")));
    assert_eq!(get("claude").origin, Origin::BuiltIn);

    let input = Screen { text: "boot\nhalt and catch fire\n", ..Default::default() };
    let shipped = built_in("maki").unwrap();
    assert_eq!(latest(shipped).read(input).map(|v| v.state), Some(State::Blocked));
    assert_eq!(for_label("maki").unwrap().revision.as_deref(), Some("local-1"));

    let e = explain("maki", input);
    assert_eq!(e["verdict"], "blocked");
    assert_eq!(e["rules"]["origin"], file.display().to_string());
    assert_eq!(e["winner"]["id"], "mine");
    assert_eq!(e["checked"][0]["seen"][0]["place"], "screen");
    let text = explain_text(&e, true);
    assert!(text.contains("winner: mine  rank 10 → blocked"), "{text}");
    assert!(text.contains("+ mine"), "{text}");

    std::fs::remove_file(&file).unwrap();
    reload();
    assert_eq!(active("maki").unwrap().origin, Origin::BuiltIn);
    assert!(latest(shipped).read(input).is_none_or(|v| v.state != State::Blocked));
    set_override_dir(&std::env::temp_dir().join("cosmo-test-no-screen-rules"));
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn explain_without_a_match_or_without_rules() {
    let e = explain("claude", Screen::default());
    assert_eq!(e["agent"], "claude");
    assert_eq!(e["rules"]["origin"], "built-in");
    assert!(e["winner"].is_null());
    assert_eq!(e["verdict"], "idle");
    assert_eq!(e["fallback"], NO_RULE_MATCHED);
    assert!(explain_text(&e, false).contains("winner: none"));
    let none = explain("aider", Screen::default());
    assert_eq!(none["verdict"], "unknown");
    assert!(none["warning"].as_str().unwrap().contains("no screen rules"));
}
