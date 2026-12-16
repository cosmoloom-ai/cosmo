//! End-to-end: a fake agent asks the user a question through the `cosmo`
//! CLI, waits, gets the answer from the Inbox, and reports back. The fake
//! agents run in a real PTY, like every agent run.

mod common;

use cosmo_core::config::AppConfig;
use cosmo_core::crew::Seat;
use cosmo_core::inbox::{self, InboxKind, InboxState};
use cosmo_core::orchestrator::{Orchestrator, RunSpec, RunState};
use cosmo_core::session::{ChatItem, PermissionState};
use cosmo_core::providers::AgentKind;
use cosmo_core::tasks::Placement;
use cosmo_core::workspace::Workspace;
use std::time::{Duration, Instant};

/// Point the app's settings and log, Claude's and Codex's folders at a temp
/// folder (once per test process), so no test touches the user's files.
fn isolate() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        common::redirect_temp();
        let home = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-e2e-home"));
        std::fs::create_dir_all(&home).unwrap();
        // SAFETY: set once, before this process starts any agent.
        unsafe {
            std::env::set_var("COSMO_CONFIG_DIR", home.join("config"));
            std::env::set_var("COSMO_HOME_DIR", home.join("home"));
            std::env::set_var("CLAUDE_CONFIG_DIR", home.join("claude"));
            std::env::set_var("CODEX_HOME", home.join("codex"));
        }
    });
}

/// The folder holding the built `cosmo` CLI: the nearest ancestor of the
/// test binary that contains it (cargo's layout differs between versions).
fn target_dir() -> std::path::PathBuf {
    let name = if cfg!(windows) { "cosmo.exe" } else { "cosmo" };
    let exe = std::env::current_exe().unwrap();
    exe.ancestors().find(|d| d.join(name).is_file()).unwrap_or(exe.parent().unwrap()).to_path_buf()
}

#[test]
fn agent_asks_user_and_reports() {
    isolate();
    let bin = target_dir();
    let cli = bin.join(if cfg!(windows) { "cosmo.exe" } else { "cosmo" });
    if !cli.exists() {
        eprintln!("skipping: build cosmo-cli first (cargo build -p cosmo-cli)");
        return;
    }
    // SAFETY: single-threaded test setup before any process is spawned.
    unsafe { std::env::set_var("COSMO_CLI_DIR", &bin) };

    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-e2e"));
    std::fs::create_dir_all(&root).unwrap();
    let (script, body) = if cfg!(windows) {
        ("agent.cmd", "@echo off\r\ncosmo ask --wait \"Pick A or B?\"\r\ncosmo done \"picked\"\r\n")
    } else {
        ("agent.sh", "#!/bin/sh\ncosmo ask --wait \"Pick A or B?\"\ncosmo done \"picked\"\n")
    };
    let script_path = root.join(script);
    std::fs::write(&script_path, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script_path.display().to_string();
    let mut orch = Orchestrator::new(ws.clone(), config);
    let run = orch.start(RunSpec {
        title: "e2e".into(),
        prompt: "test".into(),
        seat: Seat::default(),
        crew_id: None,
        task_id: None,
        placement: Placement::Main,
        cwd: None,
        parent: None,
        is_leader: true,
        plain: false,
    });

    let deadline = Instant::now() + Duration::from_secs(60);
    let mut answered = false;
    loop {
        orch.tick();
        let items = inbox::load(&ws.store);
        if !answered
            && let Some(q) = items.iter().find(|i| i.kind == InboxKind::Question && i.state == InboxState::Open) {
                assert_eq!(q.run_id.as_deref(), Some(run.as_str()));
                assert_eq!(orch.runs()[0].state, RunState::Waiting);
                orch.answer(&q.id, "A").unwrap();
                answered = true;
            }
        let state = orch.runs()[0].state;
        if answered && state == RunState::Done {
            let log = orch.log(&run).join("\n");
            assert!(log.contains("<cosmo from=\"user\" kind=\"reply\">"), "agent saw the reply:\n{log}");
            let items = inbox::load(&ws.store);
            assert!(items.iter().any(|i| i.kind == InboxKind::Report && i.body.contains("picked")), "report reached the inbox");
            // The question was a card in the chat too, settled with the answer.
            let chat = orch.chat(&run).expect("chat");
            assert!(
                chat.entries.iter().any(|e| matches!(&e.item, ChatItem::Ask { state: PermissionState::Answered, reply: Some(r), .. } if r == "A")),
                "{:?}",
                chat.entries
            );
            break;
        }
        assert!(state != RunState::Failed, "run failed:\n{}", orch.log(&run).join("\n"));
        assert!(Instant::now() < deadline, "timed out:\n{}", orch.log(&run).join("\n"));
        std::thread::sleep(Duration::from_millis(200));
    }
    common::remove(root);
}

#[test]
fn leader_spawns_helper_and_receives_report() {
    isolate();
    let bin = target_dir();
    if !bin.join(if cfg!(windows) { "cosmo.exe" } else { "cosmo" }).exists() {
        eprintln!("skipping: build cosmo-cli first (cargo build -p cosmo-cli)");
        return;
    }
    // SAFETY: test setup before spawning processes.
    unsafe { std::env::set_var("COSMO_CLI_DIR", &bin) };
    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-e2e2"));
    std::fs::create_dir_all(&root).unwrap();
    let (script, body) = if cfg!(windows) {
        (
            "agent.cmd",
            "@echo off\r\nif defined COSMO_PARENT (\r\n  cosmo done \"helped\"\r\n  exit /b 0\r\n)\r\ncosmo spawn claude \"help me\"\r\ncosmo wait --timeout 40\r\ncosmo done \"leader done\"\r\n",
        )
    } else {
        (
            "agent.sh",
            "#!/bin/sh\nif [ -n \"$COSMO_PARENT\" ]; then cosmo done helped; exit 0; fi\ncosmo spawn claude \"help me\"\ncosmo wait --timeout 40\ncosmo done \"leader done\"\n",
        )
    };
    let script_path = root.join(script);
    std::fs::write(&script_path, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script_path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script_path.display().to_string();
    let mut orch = Orchestrator::new(ws.clone(), config);
    let lead = orch.start(RunSpec {
        title: "lead".into(),
        prompt: "split the work".into(),
        seat: Seat::default(),
        crew_id: None,
        task_id: None,
        placement: Placement::Main,
        cwd: None,
        parent: None,
        is_leader: true,
        plain: false,
    });
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        orch.tick();
        let runs = orch.runs();
        let leader = runs.iter().find(|r| r.id == lead).unwrap();
        if leader.state == RunState::Done {
            let helper = runs.iter().find(|r| r.parent.as_deref() == Some(lead.as_str())).expect("helper was spawned");
            assert_eq!(helper.state, RunState::Done);
            let log = orch.log(&lead).join("\n");
            assert!(log.contains("kind=\"done\"") && log.contains("helped"), "leader received the helper report:\n{log}");
            let items = inbox::load(&ws.store);
            assert!(items.iter().any(|i| i.body.contains("leader done")), "leader report reached the inbox");
            assert!(!items.iter().any(|i| i.body.contains("helped")), "helper report went to the leader, not the inbox");
            break;
        }
        assert!(leader.state != RunState::Failed, "leader failed:\n{}", orch.log(&lead).join("\n"));
        assert!(Instant::now() < deadline, "timed out:\n{}", orch.log(&lead).join("\n"));
        std::thread::sleep(Duration::from_millis(200));
    }
    common::remove(root);
}

#[test]
fn worktree_lifecycle() {
    use cosmo_core::git;
    isolate();
    if !git::available() {
        return;
    }
    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-wt"));
    std::fs::create_dir_all(&root).unwrap();
    // Trusted: Cosmo reads its git by itself (status, diffs below).
    cosmo_core::config::workspace_trust::set_trusted(&root, true).unwrap();
    let run = |args: &[&str]| cosmo_core::process::run("git", args, &root).unwrap();
    run(&["init", "-q", "-b", "main"]);
    run(&["config", "user.email", "t@example.com"]);
    run(&["config", "user.name", "T"]);
    std::fs::write(root.join("a.txt"), "one\n").unwrap();
    run(&["add", "-A"]);
    run(&["commit", "-qm", "init"]);

    let wt = root.join(".cosmo/worktrees/t-1");
    assert!(git::create_worktree(&root, &wt, "cosmo/t-1", Some("main")).unwrap());
    assert!(!git::create_worktree(&root, &wt, "cosmo/t-1", Some("main")).unwrap(), "second call reuses it");

    std::fs::write(wt.join("a.txt"), "one\ntwo\n").unwrap();
    std::fs::write(wt.join("b.txt"), "new\n").unwrap();
    let st = git::worktree_status(&wt, "main");
    assert_eq!((st.ahead, st.dirty), (0, 2));

    let mb = git::merge_base(&wt, "main");
    let changes = git::changes_since(&wt, mb.as_deref()).unwrap();
    assert!(changes.iter().any(|c| c.path == "a.txt") && changes.iter().any(|c| c.path == "b.txt"));
    let a = changes.iter().find(|c| c.path == "a.txt").unwrap();
    assert!(git::diff_since(&wt, mb.as_deref(), a).unwrap().iter().any(|l| l.text == "two"));

    assert_eq!(git::diff_stat(&wt, mb.as_deref().unwrap()), (1, 0), "tracked change counted");

    // Uncommitted work blocks a normal delete; force removes it. The branch
    // has no commits of its own, so it is deleted too.
    assert!(git::delete_worktree(&root, &wt, "cosmo/t-1", false).is_err());
    assert_eq!(git::delete_worktree(&root, &wt, "cosmo/t-1", true).unwrap(), git::Deleted { branch_kept: false });
    assert!(!wt.exists());

    // A branch with unmerged commits is kept.
    let wt2 = root.join(".cosmo/worktrees/t-2");
    std::fs::write(root.join(".env"), "SECRET=1\n").unwrap();
    git::create_worktree(&root, &wt2, "cosmo/t-2", Some("main")).unwrap();
    let cfg = git::WorktreeConfig { include: vec![".env".into()], ..Default::default() };
    assert!(git::prepare_worktree(&root, &wt2, &cfg, |_| {}));
    assert!(wt2.join(".env").exists(), "include copied");
    std::fs::remove_file(wt2.join(".env")).unwrap();
    std::fs::write(wt2.join("c.txt"), "c\n").unwrap();
    cosmo_core::process::run("git", &["add", "-A"], &wt2).unwrap();
    cosmo_core::process::run("git", &["commit", "-qm", "work"], &wt2).unwrap();
    assert_eq!(git::delete_worktree(&root, &wt2, "cosmo/t-2", false).unwrap(), git::Deleted { branch_kept: true });
    common::remove(&root);
}

/// A fake agent script in a new temp workspace; `None` when the CLI is not built.
fn fake_agent(name: &str, windows: &str, unix: &str) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    isolate();
    let bin = target_dir();
    if !bin.join(if cfg!(windows) { "cosmo.exe" } else { "cosmo" }).exists() {
        eprintln!("skipping: build cosmo-cli first (cargo build -p cosmo-cli)");
        return None;
    }
    // SAFETY: test setup before spawning processes.
    unsafe { std::env::set_var("COSMO_CLI_DIR", &bin) };
    let root = std::env::temp_dir().join(cosmo_core::model::new_id(name));
    std::fs::create_dir_all(&root).unwrap();
    let (file, body) = if cfg!(windows) { ("agent.cmd", windows) } else { ("agent.sh", unix) };
    let script = root.join(file);
    std::fs::write(&script, body).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    Some((root, script))
}

fn claude_run(title: &str) -> RunSpec {
    RunSpec {
        title: title.into(),
        prompt: "test".into(),
        seat: Seat::default(),
        crew_id: None,
        task_id: None,
        placement: Placement::Main,
        cwd: None,
        parent: None,
        is_leader: true,
        plain: false,
    }
}

fn wait_for(orch: &mut Orchestrator, run: &str, what: &str, mut done: impl FnMut(&mut Orchestrator) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        orch.tick();
        if done(orch) {
            return;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}:\n{}", orch.log(run).join("\n"));
        std::thread::sleep(Duration::from_millis(150));
    }
}

/// Claude's PermissionRequest hook (`cosmo hook claude`) holds the request,
/// Cosmo shows it as a chat card and an Inbox approval, and the answer goes
/// back through the hook.
#[test]
fn permission_request_round_trip_through_the_hook() {
    let Some((root, script)) = fake_agent(
        "cosmo-perm",
        "@echo off\r\ncosmo hook claude < \"%~dp0perm.json\" > \"%~dp0out.json\"\r\nexit /b 0\r\n",
        "#!/bin/sh\nd=$(dirname \"$0\")\ncosmo hook claude < \"$d/perm.json\" > \"$d/out.json\"\n",
    ) else {
        return;
    };
    std::fs::write(
        root.join("perm.json"),
        r#"{"hook_event_name":"PermissionRequest","session_id":"s-1","tool_name":"Bash","tool_input":{"command":"rm -rf build"}}"#,
    )
    .unwrap();
    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let mut orch = Orchestrator::new(ws.clone(), config);
    let run = orch.start(claude_run("perm"));

    wait_for(&mut orch, &run, "the approval", |_| {
        inbox::load(&ws.store).iter().any(|i| i.kind == InboxKind::Approval && i.permission.is_some())
    });
    assert_eq!(orch.runs()[0].state, RunState::Waiting, "a permission request needs you");
    let chat = orch.chat(&run).unwrap();
    assert!(chat.entries.iter().any(|e| matches!(&e.item, ChatItem::PermissionRequest { tool, detail, .. } if tool == "Bash" && detail.contains("rm -rf build"))));
    let item = inbox::load(&ws.store).into_iter().find(|i| i.permission.is_some()).unwrap();
    orch.answer(&item.id, "Approved. Go ahead.").unwrap();

    wait_for(&mut orch, &run, "the run to end", |o| o.runs()[0].state == RunState::Done);
    let out = std::fs::read_to_string(root.join("out.json")).unwrap();
    assert!(out.contains("\"behavior\":\"allow\""), "hook printed the decision: {out}");
    let chat = orch.chat(&run).unwrap();
    assert!(chat.entries.iter().any(|e| matches!(&e.item, ChatItem::PermissionRequest { state: PermissionState::Allowed, .. })));
    let item = inbox::load(&ws.store).into_iter().find(|i| i.id == item.id).unwrap();
    assert_eq!(item.state, InboxState::Answered, "inbox and chat clear together");
    drop(orch);
    common::remove(root);
}

/// Sessions are saved, come back after a restart, and a follow-up to a
/// finished session resumes the agent's own conversation with its id.
#[test]
fn sessions_persist_and_resume() {
    let Some((root, script)) = fake_agent(
        "cosmo-resume",
        "@echo off\r\necho %* >> \"%~dp0args.txt\"\r\ncosmo hook claude < \"%~dp0start.json\" >nul\r\nexit /b 0\r\n",
        "#!/bin/sh\necho \"$@\" >> \"$(dirname \"$0\")/args.txt\"\ncosmo hook claude < \"$(dirname \"$0\")/start.json\" >/dev/null\n",
    ) else {
        return;
    };
    // Like Claude: SessionStart names the transcript, which exists.
    let transcript = root.join("transcript.jsonl");
    std::fs::write(&transcript, "").unwrap();
    let start = serde_json::json!({ "hook_event_name": "SessionStart", "source": "startup", "transcript_path": transcript });
    std::fs::write(root.join("start.json"), start.to_string()).unwrap();
    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let run = {
        let mut orch = Orchestrator::new(ws.clone(), config.clone());
        let run = orch.start(claude_run("resume me"));
        wait_for(&mut orch, &run, "the first run", |o| o.runs()[0].state == RunState::Done);
        run
    }; // dropped: everything saved

    let mut orch = Orchestrator::new(ws.clone(), config);
    let info = orch.runs().into_iter().find(|r| r.id == run).expect("session came back");
    assert_eq!(info.state, RunState::Done);
    assert!(info.resumable, "Claude got a session id and can resume");
    let session = info.session.clone().unwrap();
    assert!(orch.chat(&run).unwrap().entries.iter().any(|e| matches!(&e.item, ChatItem::UserMessage { text } if text == "test")));

    orch.send_to_session(&run, "one more thing").unwrap();
    wait_for(&mut orch, &run, "the resumed run", |o| o.runs()[0].state == RunState::Done);
    let args = std::fs::read_to_string(root.join("args.txt")).unwrap();
    let second = args.lines().nth(1).expect("started twice");
    assert!(second.contains("--resume") && second.contains(&session) && carries(second, "one more thing"), "{second}");
    assert!(args.lines().next().unwrap().contains("--session-id"), "first start chose the session id");

    // Opening the ended session brings its agent back without a message.
    assert!(orch.wants_reopen(&run));
    assert!(orch.reopen(&run));
    wait_for(&mut orch, &run, "the reopened run", |o| o.runs()[0].state == RunState::Done);
    let args = std::fs::read_to_string(root.join("args.txt")).unwrap();
    let third = args.lines().nth(2).expect("started a third time");
    assert!(third.contains("--resume") && third.contains(&session) && !carries(third, "one more thing"), "{third}");
    // Stopped by the user: stays as it is.
    orch.stop(&run);
    assert!(!orch.wants_reopen(&run));
    drop(orch);
    common::remove(root);
}

/// Whether an agent's argument line carries `text`: as it is or, for a
/// batch file agent on Windows (cmd.exe would read the text), through the
/// message file the line points at.
fn carries(line: &str, text: &str) -> bool {
    if line.contains(text) {
        return true;
    }
    let Some(rest) = line.split("from the user at ").nth(1) else { return false };
    let path = rest.split(" and follow it.").next().unwrap_or_default().trim_matches('"');
    std::fs::read_to_string(path).is_ok_and(|t| t.contains(text))
}

/// Quitting Cosmo while an agent works ends its process, not its session:
/// the next start resumes the agent's own conversation.
#[test]
fn quitting_mid_run_resumes_on_the_next_start() {
    let Some((root, script)) = fake_agent(
        "cosmo-quit",
        "@echo off\r\necho %* >> \"%~dp0args.txt\"\r\ncosmo hook claude < \"%~dp0start.json\" >nul\r\nping -n 120 127.0.0.1 >nul\r\n",
        "#!/bin/sh\necho \"$@\" >> \"$(dirname \"$0\")/args.txt\"\ncosmo hook claude < \"$(dirname \"$0\")/start.json\" >/dev/null\nsleep 120\n",
    ) else {
        return;
    };
    let transcript = root.join("transcript.jsonl");
    std::fs::write(&transcript, "").unwrap();
    let start = serde_json::json!({ "hook_event_name": "SessionStart", "source": "startup", "transcript_path": transcript });
    std::fs::write(root.join("start.json"), start.to_string()).unwrap();
    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let (run, session) = {
        let mut orch = Orchestrator::new(ws.clone(), config.clone());
        let run = orch.start(claude_run("quit while working"));
        // Its SessionStart hook arrived: it is up, and its transcript known.
        wait_for(&mut orch, &run, "the agent's start", |o| !o.runs()[0].starting && o.runs()[0].session.is_some());
        let info = orch.runs().into_iter().next().unwrap();
        assert!(info.state.is_live(), "{:?}", info.state);
        (run, info.session.unwrap())
    }; // dropped mid-run: Cosmo quits

    let mut orch = Orchestrator::new(ws.clone(), config);
    let info = orch.runs().into_iter().find(|r| r.id == run).expect("session came back");
    assert_eq!(info.state, RunState::Stopped, "its process ended with the last Cosmo");
    assert_eq!(orch.resume_interrupted(), 1, "it ran when Cosmo quit");
    wait_for(&mut orch, &run, "the resumed agent", |_| {
        std::fs::read_to_string(root.join("args.txt")).is_ok_and(|a| a.lines().count() >= 2)
    });
    let args = std::fs::read_to_string(root.join("args.txt")).unwrap();
    let second = args.lines().nth(1).unwrap();
    assert!(second.contains("--resume") && second.contains(&session), "{second}");
    assert!(orch.runs()[0].state.is_live());
    drop(orch);
    common::remove(root);
}

/// On Windows an npm `.cmd` shim runs as the `node` + script behind it, so
/// the user's text reaches the agent as it is: cmd.exe never reads it
/// (`&` would start a command, `%VAR%` would expand).
#[cfg(windows)]
#[test]
fn npm_shim_arguments_reach_node_unchanged() {
    use cosmo_core::term::TermSession;
    if cosmo_core::process::which("node").is_none() {
        eprintln!("skipping: node is not installed");
        return;
    }
    let dir = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-npm-shim"));
    let pkg = dir.join("node_modules").join("fake-agent");
    std::fs::create_dir_all(&pkg).unwrap();
    std::fs::write(
        pkg.join("cli.js"),
        "require('fs').writeFileSync(require('path').join(__dirname, 'argv.json'), JSON.stringify(process.argv.slice(2)))\n",
    )
    .unwrap();
    // npm's own shim (cmd-shim), as `npm install -g` writes it.
    let shim = [
        "@ECHO off",
        "GOTO start",
        ":find_dp0",
        "SET dp0=%~dp0",
        "EXIT /b",
        ":start",
        "SETLOCAL",
        "CALL :find_dp0",
        "",
        "IF EXIST \"%dp0%\\node.exe\" (",
        "  SET \"_prog=%dp0%\\node.exe\"",
        ") ELSE (",
        "  SET \"_prog=node\"",
        "  SET PATHEXT=%PATHEXT:;.JS;=;%",
        ")",
        "",
        "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\fake-agent\\cli.js\" %*",
    ]
    .map(|l| format!("{l}\r\n"))
    .concat();
    let program = dir.join("fake-agent.cmd");
    std::fs::write(&program, shim).unwrap();
    let text = r#"fix it & echo INJECTED > pwned.txt %PATH% "quoted" !x! ^ (a) | b"#.to_string();
    let env = vec![("COSMO_TEST".to_string(), "1".to_string())];
    let term = TermSession::spawn(&program.display().to_string(), &["--flag".into(), text.clone()], &dir, &env, 80, 24).unwrap();
    let deadline = Instant::now() + Duration::from_secs(30);
    while term.try_wait().is_none() {
        assert!(Instant::now() < deadline, "the agent did not exit:\n{}", term.lines().join("\n"));
        std::thread::sleep(Duration::from_millis(100));
    }
    let argv: Vec<String> = serde_json::from_str(&std::fs::read_to_string(pkg.join("argv.json")).unwrap()).unwrap();
    assert_eq!(argv, vec!["--flag".to_string(), text]);
    assert!(!dir.join("pwned.txt").exists());
    common::remove(&dir);
}

/// Stopping a run ends the whole process tree: a grandchild started through
/// `cmd /C` (Windows) or a shell (Unix) does not outlive it.
#[test]
fn stop_kills_the_process_tree() {
    let exe = if cfg!(windows) { ".exe" } else { "" };
    let Some((root, script)) = fake_agent(
        "cosmo-tree",
        "@echo off\r\n\"%~dp0gc-tree.exe\" wait --timeout 120\r\n",
        "#!/bin/sh\n\"$(dirname \"$0\")/gc-tree\" wait --timeout 120\n",
    ) else {
        return;
    };
    let name = format!("gc-tree{exe}");
    std::fs::copy(target_dir().join(format!("cosmo{exe}")), root.join(&name)).unwrap();
    let running = |root: &std::path::Path| -> bool {
        if cfg!(windows) {
            let out = cosmo_core::process::run("tasklist", &["/FI", "IMAGENAME eq gc-tree.exe", "/FO", "CSV", "/NH"], root).unwrap_or_default();
            out.to_ascii_lowercase().contains("gc-tree.exe")
        } else {
            let out = cosmo_core::process::run("ps", &["-eo", "args"], root).unwrap_or_default();
            out.lines().any(|l| l.contains(&root.join("gc-tree").display().to_string()))
        }
    };
    let ws = Workspace::open(&root).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let mut orch = Orchestrator::new(ws, config);
    let run = orch.start(claude_run("tree"));
    wait_for(&mut orch, &run, "the grandchild", |_| running(&root));
    orch.stop(&run);
    let deadline = Instant::now() + Duration::from_secs(10);
    while running(&root) {
        assert!(Instant::now() < deadline, "the grandchild outlived the stopped run");
        std::thread::sleep(Duration::from_millis(200));
    }
    drop(orch);
    common::remove(root);
}

/// A crew's `max_parallel` caps how many members work at once, also while
/// the leader itself waits for them (`cosmo wait`).
#[test]
fn crew_limit_caps_parallel_members_while_the_leader_waits() {
    use cosmo_core::crew::{self, Crew, Limits};
    let Some((root, script)) = fake_agent(
        "cosmo-crew-limit",
        "@echo off\r\nif \"%COSMO_ROLE%\"==\"lead\" (\r\n  cosmo spawn coder \"part one\"\r\n  cosmo spawn reviewer \"part two\"\r\n  cosmo wait --timeout 30\r\n  cosmo wait --timeout 30\r\n  cosmo done \"lead done\"\r\n  exit /b 0\r\n)\r\nping -n 4 127.0.0.1 >nul\r\ncosmo done \"%COSMO_ROLE% done\"\r\n",
        "#!/bin/sh\nif [ \"$COSMO_ROLE\" = lead ]; then\n  cosmo spawn coder \"part one\"\n  cosmo spawn reviewer \"part two\"\n  cosmo wait --timeout 30\n  cosmo wait --timeout 30\n  cosmo done \"lead done\"\n  exit 0\nfi\nsleep 3\ncosmo done \"$COSMO_ROLE done\"\n",
    ) else {
        return;
    };
    let ws = Workspace::open(&root).unwrap();
    let member = |role: &str| Seat { role: role.into(), ..Seat::default() };
    let team = Crew { name: "pair".into(), leader: Seat::default(), members: vec![member("coder"), member("reviewer")], limits: Limits { max_parallel: 1, max_minutes: 10 }, ..Crew::default() };
    crew::save(&ws.store, std::slice::from_ref(&team)).unwrap();
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let mut orch = Orchestrator::new(ws.clone(), config);
    let lead = orch.start(RunSpec { crew_id: Some(team.id.clone()), ..claude_run("crew") });
    let mut most = 0;
    wait_for(&mut orch, &lead, "the crew to finish", |o| {
        let runs = o.runs();
        let members_live = runs.iter().filter(|r| r.parent.is_some() && matches!(r.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent)).count();
        most = most.max(members_live);
        runs.iter().filter(|r| r.parent.is_some()).count() == 2 && runs.iter().all(|r| !r.state.is_live() || r.state == RunState::Idle)
    });
    assert_eq!(most, 1, "max_parallel = 1 means one member at a time");
    drop(orch);
    common::remove(root);
}

/// A fake Claude that first shows a folder-trust-like menu (like Claude's
/// "Quick safety check"), records the answer and only then starts: its
/// SessionStart hook, then it reads typed lines. Anything but `yes` makes it
/// exit with an error, as Claude does after "No, exit". Like Claude, it
/// clears the answered dialog from its screen (Claude's screen rules read a
/// dialog still on screen as one still waiting).
fn trust_menu_agent(name: &str) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    let found = fake_agent(
        name,
        "@echo off\r\n\
setlocal EnableDelayedExpansion\r\n\
set \"ME=%~dp0%COSMO_RUN_ID%\"\r\n\
echo %*>> \"!ME!.args.txt\"\r\n\
echo Quick safety check: is this a folder you trust?\r\n\
echo.\r\n\
echo   ^> No, exit\r\n\
echo     Yes, I trust this folder\r\n\
echo.\r\n\
echo Enter to confirm, Esc to cancel\r\n\
set \"ANSWER=\"\r\n\
set /p ANSWER=\r\n\
echo !ANSWER!>> \"!ME!.menu.txt\"\r\n\
if /I not \"!ANSWER!\"==\"yes\" (\r\n\
  echo.\r\n\
  echo Fake agent didn't start because this folder isn't trusted.\r\n\
  echo Run it again and choose Yes.\r\n\
  exit /b 1\r\n\
)\r\n\
cls\r\n\
cosmo hook claude < \"%~dp0start.json\" >nul\r\n\
for /L %%i in (1,1,9) do echo ready %%i\r\n\
:loop\r\n\
set \"LINE=\"\r\n\
set /p LINE=\r\n\
if not defined LINE goto loop\r\n\
echo !LINE!>> \"!ME!.typed.txt\"\r\n\
echo got !LINE!\r\n\
goto loop\r\n",
        "#!/bin/sh\n\
ME=\"$(dirname \"$0\")/$COSMO_RUN_ID\"\n\
echo \"$@\" >> \"$ME.args.txt\"\n\
echo 'Quick safety check: is this a folder you trust?'\n\
echo\n\
echo '  > No, exit'\n\
echo '    Yes, I trust this folder'\n\
echo\n\
echo 'Enter to confirm, Esc to cancel'\n\
read -r ANSWER\n\
echo \"$ANSWER\" >> \"$ME.menu.txt\"\n\
if [ \"$ANSWER\" != yes ]; then\n\
  echo\n\
  echo \"Fake agent didn't start because this folder isn't trusted.\"\n\
  echo 'Run it again and choose Yes.'\n\
  exit 1\n\
fi\n\
printf '\\033[2J\\033[H'\n\
cosmo hook claude < \"$(dirname \"$0\")/start.json\" > /dev/null\n\
for i in 1 2 3 4 5 6 7 8 9; do echo \"ready $i\"; done\n\
while IFS= read -r LINE; do\n\
  [ -z \"$LINE\" ] && continue\n\
  echo \"$LINE\" >> \"$ME.typed.txt\"\n\
  echo \"got $LINE\"\n\
done\n",
    );
    let (root, script) = found?;
    std::fs::write(root.join("start.json"), r#"{"hook_event_name":"SessionStart","source":"startup"}"#).unwrap();
    Some((root, script))
}

fn plain_session() -> RunSpec {
    RunSpec { title: "Claude Code session".into(), prompt: String::new(), plain: true, ..claude_run("plain") }
}

/// A message sent while the agent shows its start-up menu waits in the chat
/// (never typed into the menu) and is delivered once the agent is ready.
/// When the agent exits before it was ready, the chat says why (its last
/// lines), the message is kept, and a follow-up starts the agent afresh —
/// with the kept message — instead of resuming a conversation that never
/// existed.
#[test]
fn messages_wait_until_the_agent_is_ready() {
    let Some((root, script)) = trust_menu_agent("cosmo-ready") else { return };
    let ws = Workspace::open(&root).unwrap();
    // Agents' folder trust is pre-answered only in a workspace the user
    // trusted (Cosmo's own trust list, in the test's config folder).
    cosmo_core::config::workspace_trust::set_trusted(&root, true).unwrap();
    // Claude's global config in the test's own CLAUDE_CONFIG_DIR (never the
    // user's): the start marks the folder trusted there first.
    let claude_dir = std::path::PathBuf::from(std::env::var_os("CLAUDE_CONFIG_DIR").unwrap());
    assert!(claude_dir.starts_with(std::env::temp_dir()), "isolated: {}", claude_dir.display());
    std::fs::create_dir_all(&claude_dir).unwrap();
    let claude_json = claude_dir.join(".claude.json");
    if !claude_json.exists() {
        std::fs::write(&claude_json, r#"{"numStartups":3}"#).unwrap();
    }
    let mut config = AppConfig::default();
    config.provider_mut(AgentKind::CLAUDE_CODE).command = script.display().to_string();
    let mut orch = Orchestrator::new(ws.clone(), config);
    let file = |run: &str, what: &str| std::fs::read_to_string(root.join(format!("{run}.{what}.txt"))).unwrap_or_default();
    let info = |o: &Orchestrator, run: &str| o.runs().into_iter().find(|r| r.id == run).unwrap();

    // The menu is on screen: starting, and it needs the user there.
    let run = orch.start(plain_session());
    wait_for(&mut orch, &run, "the start-up menu", |o| {
        let r = info(o, &run);
        r.starting && r.screen_prompt && r.state == RunState::Waiting && o.has_terminal(&run)
    });
    orch.send_to_session(&run, "hello there").unwrap();
    assert_eq!(orch.chat(&run).unwrap().queued, vec!["hello there".to_string()]);
    let until = Instant::now() + Duration::from_secs(2);
    while Instant::now() < until {
        orch.tick();
        std::thread::sleep(Duration::from_millis(100));
    }
    assert!(file(&run, "menu").is_empty(), "nothing was typed into the menu: {:?}", file(&run, "menu"));
    assert!(info(&orch, &run).starting);
    let config: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&claude_json).unwrap()).unwrap();
    let key = cosmo_core::trust::claude_trust_key(&info(&orch, &run).cwd);
    assert_eq!(config["projects"][&key]["hasTrustDialogAccepted"], serde_json::json!(true), "{config}");
    assert_eq!(config["numStartups"], serde_json::json!(3));

    // The user answers the menu in the terminal: the agent starts and gets the message.
    orch.input(&run, b"yes\r");
    wait_for(&mut orch, &run, "the queued message", |_| file(&run, "typed").contains("hello there"));
    assert!(!info(&orch, &run).starting);
    let chat = orch.chat(&run).unwrap();
    assert!(chat.queued.is_empty());
    assert!(chat.entries.iter().any(|e| matches!(&e.item, ChatItem::UserMessage { text } if text == "hello there")));
    orch.stop(&run);

    // Declined: the agent exits before it was ready.
    let run = orch.start(plain_session());
    wait_for(&mut orch, &run, "the second menu", |o| info(o, &run).screen_prompt);
    orch.send_to_session(&run, "first try").unwrap();
    orch.input(&run, b"no\r");
    wait_for(&mut orch, &run, "the failed start", |o| info(o, &run).state == RunState::Failed);
    let chat = orch.chat(&run).unwrap();
    let error = chat.entries.iter().rev().find_map(|e| match &e.item {
        ChatItem::Error { text } => Some(text.clone()),
        _ => None,
    });
    let error = error.expect("an error item");
    assert!(error.contains("didn't start because this folder isn't trusted") && error.contains("choose Yes"), "{error}");
    assert_eq!(chat.queued, vec!["first try".to_string()], "kept for the next start");
    assert!(!info(&orch, &run).resumable, "there is no conversation to resume");

    // A follow-up starts it afresh, with the kept message first.
    orch.send_to_session(&run, "second try").unwrap();
    wait_for(&mut orch, &run, "the new start", |_| file(&run, "args").lines().count() >= 2);
    let second = file(&run, "args").lines().nth(1).unwrap().to_string();
    assert!(!second.contains("--resume") && second.contains("--session-id"), "{second}");
    let message = std::fs::read_dir(ws.store.runs_dir())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(&format!("{run}.message-")))
        .map(|e| std::fs::read_to_string(e.path()).unwrap())
        .next()
        .expect("the first message, through a file");
    assert!(message.contains("first try") && message.contains("second try"), "{message}");
    assert!(second.contains("Read the message from the user"), "{second}");
    assert!(orch.chat(&run).unwrap().queued.is_empty());
    orch.stop(&run);
    drop(orch);
    common::remove(root);
}
