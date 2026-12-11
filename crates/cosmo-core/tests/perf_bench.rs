//! Rough timings of work the app does on its UI thread (run with
//! `cargo test -p cosmo-core --test perf_bench -- --ignored --nocapture`).
//! Ignored by default: they measure, they do not check.

mod common;

use cosmo_core::session::{Chat, ChatItem};
use std::path::Path;
use std::time::Instant;

fn per_call(label: &str, n: u32, mut f: impl FnMut()) {
    let t = Instant::now();
    for _ in 0..n {
        f();
    }
    let ms = t.elapsed().as_secs_f64() * 1000.0 / n as f64;
    println!("{label:<48} {ms:>9.3} ms/call  ({n} calls)");
}

fn big_chat(n: usize) -> Chat {
    let mut c = Chat::default();
    let reply = "Here is what I changed and why. ".repeat(40);
    for i in 0..n {
        match i % 4 {
            0 => c.push(ChatItem::UserMessage { text: format!("message {i}: please look at src/lib.rs") }),
            1 => c.push(ChatItem::AgentText { text: reply.clone() }),
            2 => c.push(ChatItem::ToolCall {
                id: format!("t{i}"),
                name: "Bash".into(),
                input: "cargo test -p cosmo-core".into(),
                output: Some("ok. 120 passed; 0 failed\n".repeat(30)),
                status: cosmo_core::session::ToolStatus::Ok,
            }),
            _ => c.push(ChatItem::Thinking { text: "Looking at the failing test first.".repeat(10) }),
        };
    }
    c
}

#[test]
#[ignore]
fn chat_clone_and_save() {
    for n in [500, 5000] {
        let chat = big_chat(n);
        let bytes = serde_json::to_string(&chat).unwrap().len();
        println!("chat of {n} entries: {:.1} MB as JSON", bytes as f64 / 1e6);
        per_call(&format!("  clone chat ({n})"), 20, || drop(std::hint::black_box(chat.clone())));
        per_call(&format!("  clone entries Vec ({n})"), 20, || drop(std::hint::black_box(chat.entries().to_vec())));
        per_call(&format!("  serde_json::to_string ({n})"), 10, || drop(std::hint::black_box(serde_json::to_string(&chat).unwrap())));
    }
}

#[test]
#[ignore]
fn path_checks() {
    common::redirect_temp();
    let dir = std::env::temp_dir();
    let sub = dir.join("cosmo-bench-sub");
    std::fs::create_dir_all(&sub).unwrap();
    per_call("Path::canonicalize", 2000, || drop(std::hint::black_box(sub.canonicalize())));
    per_call("git::canonical (remembered)", 2000, || drop(std::hint::black_box(cosmo_core::git::canonical(&sub))));
    per_call("git::inside (remembered paths)", 2000, || {
        std::hint::black_box(cosmo_core::git::inside(&sub, &dir));
    });
    per_call("git::same_path (string only)", 2000, || {
        std::hint::black_box(cosmo_core::git::same_path(&sub, &dir));
    });
    per_call("Path::is_dir", 2000, || {
        std::hint::black_box(sub.is_dir());
    });
}

#[test]
#[ignore]
fn process_spawns() {
    common::redirect_temp();
    let root = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-bench-repo"));
    std::fs::create_dir_all(&root).unwrap();
    let git = |args: &[&str]| cosmo_core::process::run("git", args, &root).unwrap();
    git(&["init", "-q", "-b", "main"]);
    git(&["config", "user.email", "t@example.com"]);
    git(&["config", "user.name", "T"]);
    std::fs::write(root.join("a.txt"), "a\n").unwrap();
    git(&["add", "-A"]);
    git(&["commit", "-qm", "init"]);
    per_call("git rev-parse --abbrev-ref HEAD", 20, || drop(cosmo_core::git::current_branch(&root)));
    per_call("git::head_branch (reads HEAD)", 2000, || drop(cosmo_core::git::head_branch(&root)));
    per_call("git status", 20, || drop(cosmo_core::git::status(&root)));
    per_call("worktrees::list_fresh (git)", 20, || drop(cosmo_core::worktrees::list_fresh(&root)));
    per_call("worktrees::list (remembered)", 2000, || drop(cosmo_core::worktrees::list(&root)));
    per_call("process::which(git)", 20, || drop(cosmo_core::process::which("git")));
    let _ = std::fs::remove_dir_all(Path::new(&root));
}

/// A workspace with many finished sessions with long chats, for timing the
/// app's start (`COSMO_BENCH_WS=<folder>`; nothing runs in it).
#[test]
#[ignore]
fn make_demo_workspace() {
    let Some(root) = std::env::var_os("COSMO_BENCH_WS").map(std::path::PathBuf::from) else { return };
    let sessions: usize = std::env::var("COSMO_BENCH_SESSIONS").ok().and_then(|n| n.parse().ok()).unwrap_or(40);
    let entries: usize = std::env::var("COSMO_BENCH_ENTRIES").ok().and_then(|n| n.parse().ok()).unwrap_or(2000);
    let store = cosmo_core::store::Store::new(&root);
    std::fs::create_dir_all(store.runs_dir()).unwrap();
    let chat = big_chat(entries);
    let mut total = 0;
    for i in 0..sessions {
        let mut r = cosmo_core::orchestrator::RunRecord { id: format!("r-bench{i:03}"), state: cosmo_core::orchestrator::RunState::Done, cwd: root.clone(), started: 1_790_000_000 + i as i64, chat: chat.clone(), ..Default::default() };
        r.spec.title = format!("Bench session {i}");
        let text = serde_json::to_string(&r).unwrap();
        total += text.len();
        std::fs::write(store.runs_dir().join(format!("{}.run.json", r.id)), text).unwrap();
    }
    println!("{sessions} sessions, {:.1} MB of records in {}", total as f64 / 1e6, store.runs_dir().display());
}
