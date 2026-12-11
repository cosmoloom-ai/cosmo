use super::*;

#[test]
fn handles_round_trip() {
    for (text, h) in [("ws1", Handle::Workspace(1)), ("ws2.tab3", Handle::Tab(2, 3)), ("ws1.term12", Handle::Terminal(1, 12)), ("ws4.agent1", Handle::Agent(4, 1))] {
        assert_eq!(Handle::parse(text), Some(h));
        assert_eq!(h.to_string(), text);
    }
    for odd in ["w1", "ws", "ws1.pane2", "ws1.term", "term-abc", "/home/me/repo", "wsx.tab1"] {
        assert_eq!(Handle::parse(odd), None, "{odd}");
    }
    assert_eq!(Handle::Agent(7, 2).workspace(), 7);
}

#[test]
fn key_names() {
    let k = |s: &str| parse_key(s).unwrap_or_else(|| panic!("{s}"));
    assert_eq!(k("Enter").key, "enter");
    assert_eq!(k("RETURN").key, "enter");
    assert_eq!(k("esc").key, "escape");
    let c = k("C-c");
    assert_eq!((c.key.as_str(), c.ctrl, c.text.as_deref()), ("c", true, None));
    assert_eq!(k("control+j").key, "j");
    assert!(k("shift+tab").shift);
    let upper = k("A");
    assert!(upper.shift && upper.key == "a" && upper.text.as_deref() == Some("A"));
    assert_eq!(k("minus").text.as_deref(), Some("-"));
    assert_eq!(k("space").text.as_deref(), Some(" "));
    assert_eq!(k("+").text.as_deref(), Some("+"));
    let plus = k("ctrl++");
    assert!(plus.ctrl && plus.key == "+" && plus.text.is_none());
    assert_eq!(k("alt+x").text, None, "a chord types nothing itself");
    assert_eq!(k("F12").key, "f12");
    for odd in ["f25", "f0", "prefix+x", "hyper+a", "", "pagedownx", "ctrl+"] {
        assert!(parse_key(odd).is_none(), "{odd}");
    }
    assert_eq!(parse_keys(&["enter".into(), "nope".into()]).unwrap_err().code, "invalid_key");
    assert_eq!(parse_keys(&[]).unwrap_err().code, "invalid_params");
    assert_eq!(keys_param(&json!("enter")), ["enter"]);
    assert_eq!(keys_param(&json!(["a", 1, "b"])), ["a", "b"]);
}

#[test]
fn names_statuses_and_subscriptions() {
    assert!(valid_agent_name("reviewer") && valid_agent_name("a1_b-c") && valid_agent_name(&"a".repeat(32)));
    for odd in ["Reviewer", "1a", "", "a b", "é"] {
        assert!(!valid_agent_name(odd), "{odd}");
    }
    assert!(!valid_agent_name(&"a".repeat(33)));
    assert_eq!(until_states(&Value::Null).unwrap(), ["idle", "done", "blocked"]);
    assert_eq!(until_states(&json!("working")).unwrap(), ["working"]);
    assert!(until_states(&json!(["busy"])).is_err());
    assert!(until_states(&json!(5)).is_err());
    assert_eq!(rollup(["idle", "working", "done"]), "done");
    assert_eq!(rollup(["idle", "blocked", "working"]), "blocked");
    assert_eq!(rollup(["idle"]), "idle");
    assert_eq!(rollup([]), "unknown");
    assert!(check_subscriptions(&json!({"subscriptions": [{"event": "terminal.opened"}, {"event": "agent.status", "status": "idle"}]})).is_ok());
    assert!(check_subscriptions(&json!({"subscriptions": [{"event": "pane.created"}]})).is_err());
    assert!(check_subscriptions(&json!({"subscriptions": [{"event": "agent.status", "status": "busy"}]})).is_err());
    assert!(check_subscriptions(&json!({})).is_err());
}

#[cfg(feature = "terminal")]
#[test]
fn session_statuses() {
    use crate::orchestrator::RunState as S;
    assert_eq!(status(S::Waiting, false), "blocked");
    assert_eq!(status(S::Idle, true), "done");
    assert_eq!(status(S::Stopped, true), "done");
    assert_eq!(status(S::Idle, false), "idle");
    assert_eq!(status(S::WaitingOnAgent, false), "working");
    assert_eq!(status(S::Queued, false), "unknown");
}

#[test]
fn waits_and_reads() {
    let m = Matcher::from_params(&json!({"regex": "passed|failed"})).unwrap();
    assert_eq!(m.find("building\n3 passed\n"), Some("3 passed"));
    let m = Matcher::from_params(&json!({"text": "ready"})).unwrap();
    assert_eq!(m.find("not yet\nall ready now"), Some("all ready now"));
    assert!(Matcher::from_params(&json!({"regex": "("})).is_err());
    assert!(Matcher::from_params(&json!({})).is_err());
    assert!(Matcher::from_params(&json!({"text": "a", "regex": "b"})).is_err());
    assert_eq!(last_lines("a\nb\nc", Some(2)), ReadText { text: "b\nc".into(), truncated: true });
    assert!(!last_lines("a", Some(5)).truncated);
    assert_eq!(ReadSource::parse(Some("recent_unwrapped")).unwrap(), ReadSource::RecentUnwrapped);
    assert_eq!(ReadSource::parse(None).unwrap(), ReadSource::Recent);
    assert!(ReadSource::parse(Some("all")).is_err());
}

#[test]
fn notes_are_display_only_with_ttl_and_numbers() {
    let now = Instant::now();
    let mut n = Notes::default();
    assert!(n.is_empty() && n.as_json().is_none());
    assert!(n.annotate(&json!({"source": "user:x", "title": " Refactor\tauth ", "tokens": {"model": "opus", "n": "1"}, "status_text": {"working": "busy"}}), true, now).unwrap());
    let j = n.as_json().unwrap();
    assert_eq!(j["title"], "Refactor auth");
    assert_eq!(j["tokens"]["model"], "opus");
    assert_eq!(j["status_text"]["working"], "busy");
    // Without label rights only tokens change; null removes one.
    n.annotate(&json!({"source": "user:x", "tokens": {"n": null}, "title": "other"}), false, now).unwrap();
    let j = n.as_json().unwrap();
    assert_eq!(j["title"], "Refactor auth");
    assert!(j["tokens"].get("n").is_none());
    assert!(n.annotate(&json!({"source": "user:x", "clear": ["title"]}), true, now).unwrap());
    assert!(n.as_json().unwrap().get("title").is_none());
    // Numbered calls: older ones change nothing.
    assert!(n.annotate(&json!({"source": "s", "seq": 5, "tokens": {"a": "1"}}), true, now).unwrap());
    assert!(!n.annotate(&json!({"source": "s", "seq": 5, "tokens": {"a": "2"}}), true, now).unwrap());
    // Expiry.
    n.annotate(&json!({"source": "s", "seq": 6, "tokens": {"t": "x"}, "ttl_ms": 10}), true, now).unwrap();
    assert!(n.expire(now + Duration::from_millis(20)));
    assert!(!n.expire(now + Duration::from_millis(30)));
    let j = n.as_json().unwrap();
    assert!(j["tokens"].get("t").is_none() && j["tokens"]["a"] == "1");
    for odd in [json!({"source": "bad source"}), json!({"source": "s", "ttl_ms": 0}), json!({"source": "s", "status_text": {"busy": "x"}}), json!({"source": "s", "tokens": {"bad name": "x"}})] {
        assert_eq!(n.annotate(&odd, true, now).unwrap_err().code, "invalid_params", "{odd}");
    }
    assert_eq!(clean_text(&format!("a\u{7}b {}", "x".repeat(100))).chars().count(), 80);
}

#[test]
fn trees_round_trip_and_geometry() {
    let mut p = Pane::terminal("a");
    p.split("a", Axis::Row, "b");
    p.split("b", Axis::Row, "c");
    p.split("c", Axis::Column, "d");
    let tree = export_tree(&p, &|id| json!({ "handle": id }));
    assert_eq!(tree["split"], "row");
    assert_eq!(tree["parts"].as_array().unwrap().len(), 3, "Cosmo's splits have any number of parts");
    assert_eq!(tree["parts"][0]["terminal"]["handle"], "a");
    assert_eq!(tree["parts"][2]["split"], "column");
    let plan = Plan::parse(&tree).unwrap();
    assert_eq!(plan.terminals().len(), 4);
    let built = plan.build(&mut ["a", "b", "c", "d"].iter().map(|s| s.to_string())).unwrap();
    assert_eq!(built.terminals(), ["a", "b", "c", "d"]);
    let unit = Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };
    for ((a, ra), (b, rb)) in p.rects(unit).iter().zip(&built.rects(unit)) {
        assert_eq!(a, b);
        assert!((ra.x - rb.x).abs() < 0.01 && (ra.w - rb.w).abs() < 0.01 && (ra.h - rb.h).abs() < 0.01, "{a}: {ra:?} vs {rb:?}");
    }
    let (cells, dividers) = geometry(&p, 120, 40, &|id| format!("ws1.{id}"));
    assert_eq!(cells.len(), 4);
    assert_eq!(cells[0]["terminal"], "ws1.a");
    assert_eq!(dividers.len(), 3, "two in the row, one in the column");
    assert!(dividers.iter().any(|d| d["axis"] == "column" && d["split"] == json!([2])));
    let planned = Plan::parse(&json!({"split": "column", "parts": [{"terminal": {"name": "editor", "command": ["vim"]}}, {"weight": 2, "terminal": {}}]})).unwrap();
    assert_eq!(planned.terminals()[0].name.as_deref(), Some("editor"));
    assert_eq!(planned.terminals()[0].command.as_deref(), Some(&["vim".to_string()][..]));
    assert!(Plan::parse(&json!({"split": "row", "parts": [{"terminal": {}}]})).is_err(), "one part");
    assert!(Plan::parse(&json!({"split": "row", "parts": [{"terminal": {}}, {"weight": -1, "terminal": {}}]})).is_err());
    assert!(Plan::parse(&json!({"box": true})).is_err());
    assert_eq!(command_line(&["sh".into(), "-c".into(), "just test".into(), String::new()]), "sh -c \"just test\" \"\"");
    assert!(dir("left").is_ok() && dir("north").is_err() && split_axis("down").is_ok() && split_axis("left").is_err());
}

#[cfg(feature = "terminal")]
#[test]
fn keys_encode_in_the_terminal_modes() {
    let mut vt = crate::vt::Vt::new(80, 24);
    let enc = |vt: &mut crate::vt::Vt, s: &str| encode_keys(vt, &parse_keys(&[s.to_string()]).unwrap());
    assert_eq!(enc(&mut vt, "enter"), b"\r");
    assert_eq!(enc(&mut vt, "esc"), b"\x1b");
    assert_eq!(enc(&mut vt, "C-c"), [3u8]);
    assert_eq!(enc(&mut vt, "up"), b"\x1b[A");
    assert_eq!(enc(&mut vt, "shift+tab"), b"\x1b[Z");
    assert_eq!(enc(&mut vt, "A"), b"A");
    vt.write(b"\x1b[?1h");
    assert_eq!(enc(&mut vt, "up"), b"\x1bOA", "application cursor mode");
}

#[cfg(feature = "terminal")]
#[test]
fn reads_cover_screen_history_and_wraps() {
    let mut vt = crate::vt::Vt::new(20, 5);
    for i in 0..12 {
        vt.write(format!("line {i}\r\n").as_bytes());
    }
    vt.write(b"0123456789abcdefghijKLMNO");
    let visible = read(&vt, ReadSource::Visible, None, false);
    assert!(visible.text.contains("line 11") && !visible.text.contains("line 2\n"), "{}", visible.text);
    let recent = read(&vt, ReadSource::Recent, Some(4), false);
    assert_eq!(recent.text.lines().count(), 4, "{}", recent.text);
    assert!(recent.truncated && recent.text.ends_with("KLMNO"));
    let joined = read(&vt, ReadSource::RecentUnwrapped, Some(2), false);
    assert!(joined.text.contains("0123456789abcdefghijKLMNO"), "{}", joined.text);
    assert!(read(&vt, ReadSource::Recent, None, false).text.contains("line 0"));
    vt.write(b"\r\n\x1b[31mred\x1b[0m");
    assert!(read(&vt, ReadSource::Recent, Some(1), true).text.contains("\x1b["));
    assert_eq!(read(&vt, ReadSource::Visible, Some(1), false).text, "red");
}
