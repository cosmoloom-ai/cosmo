//! Agent-to-agent message bus, plain files so any CLI agent can use it via
//! the `cosmo` command:
//! - `.cosmo/bus/outbox.jsonl`: everything agents post; Cosmo routes it.
//! - `.cosmo/bus/<run>.jsonl`: one mailbox per run; agents read it with
//!   `cosmo wait` / `cosmo inbox` (cursor in `<run>.cursor`).

use crate::model::{new_id, now};
use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{Read, Seek, SeekFrom};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    /// Question (or approval request) for the user.
    Ask,
    /// Message to another agent (`to` = role or run id) or to `user`.
    #[default]
    Send,
    /// Start a helper (`to` = role or agent name) with `body` as its task.
    Spawn,
    /// Final report to whoever started the run.
    Done,
    /// `body` = working | waiting.
    Status,
    /// The user's answer to an `Ask` (`reply_to` = the ask's id).
    Reply,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Envelope {
    pub id: String,
    pub ts: i64,
    pub kind: Kind,
    pub from_run: Option<String>,
    pub from_role: String,
    pub to: Option<String>,
    pub body: String,
    pub approval: bool,
    pub reply_to: Option<String>,
}

impl Envelope {
    pub fn new(kind: Kind, from_role: impl Into<String>, body: impl Into<String>) -> Self {
        Self { id: new_id("m"), ts: now(), kind, from_role: from_role.into(), body: body.into(), ..Default::default() }
    }

    /// How a message is shown to the receiving agent.
    pub fn render(&self) -> String {
        let from = if self.kind == Kind::Reply { "user" } else { self.from_role.as_str() };
        format!("<cosmo from=\"{from}\" kind=\"{}\">
{}
</cosmo>", self.kind.name(), self.body.trim())
    }
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Ask => "ask",
            Kind::Send => "send",
            Kind::Spawn => "spawn",
            Kind::Done => "done",
            Kind::Status => "status",
            Kind::Reply => "reply",
        }
    }
}

fn append_line(path: &std::path::Path, env: &Envelope) -> Result<()> {
    crate::store::append_line(path, &serde_json::to_string(env)?)
}

/// Read complete lines from `offset`; returns messages and the new offset.
fn read_from(path: &std::path::Path, offset: u64) -> (Vec<Envelope>, u64) {
    let Ok(mut f) = fs::File::open(path) else { return (vec![], offset) };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    if len < offset {
        return (vec![], 0); // file was truncated (compacted)
    }
    if f.seek(SeekFrom::Start(offset)).is_err() {
        return (vec![], offset);
    }
    let mut buf = Vec::new();
    if f.read_to_end(&mut buf).is_err() {
        return (vec![], offset);
    }
    // Only consume up to the last newline: a writer may be mid-line.
    let Some(end) = buf.iter().rposition(|b| *b == b'\n') else { return (vec![], offset) };
    let text = String::from_utf8_lossy(&buf[..end]);
    let msgs = text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    (msgs, offset + end as u64 + 1)
}

/// Files above this size are emptied once everything in them has been read.
pub const COMPACT_AT: u64 = 256 * 1024;

fn outbox_path(store: &Store) -> std::path::PathBuf {
    store.bus_dir().join("outbox.jsonl")
}

pub fn post(store: &Store, env: &Envelope) -> Result<()> {
    append_line(&outbox_path(store), env)
}

pub fn read_outbox(store: &Store, offset: u64) -> (Vec<Envelope>, u64) {
    read_from(&outbox_path(store), offset)
}

pub fn outbox_len(store: &Store) -> u64 {
    fs::metadata(outbox_path(store)).map(|m| m.len()).unwrap_or(0)
}

/// Empty the outbox when the router has read all of it and it has grown
/// large. Returns the router's new offset.
pub fn compact_outbox(store: &Store, offset: u64) -> u64 {
    let path = outbox_path(store);
    if offset < COMPACT_AT {
        return offset;
    }
    let _lock = crate::store::FileLock::acquire(&path);
    let len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if len == offset && fs::write(&path, b"").is_ok() {
        return 0;
    }
    offset
}

fn mailbox(store: &Store, run_id: &str) -> std::path::PathBuf {
    store.bus_dir().join(format!("{run_id}.jsonl"))
}

fn cursor(store: &Store, run_id: &str) -> std::path::PathBuf {
    store.bus_dir().join(format!("{run_id}.cursor"))
}

fn decisions(store: &Store, run_id: &str) -> std::path::PathBuf {
    store.bus_dir().join(format!("{run_id}.decisions"))
}

/// Delete what the bus keeps for a run (its mailbox, read cursor and
/// unread permission answers): the run is being removed for good.
pub fn forget_run(store: &Store, run_id: &str) {
    let _ = fs::remove_file(mailbox(store, run_id));
    let _ = fs::remove_file(cursor(store, run_id));
    let _ = fs::remove_dir_all(decisions(store, run_id));
}

pub fn deliver(store: &Store, run_id: &str, env: &Envelope) -> Result<()> {
    append_line(&mailbox(store, run_id), env)
}

/// Whether a run has messages it has not read yet.
pub fn has_unread(store: &Store, run_id: &str) -> bool {
    let cursor_file = cursor(store, run_id);
    let offset: u64 = fs::read_to_string(&cursor_file).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    fs::metadata(mailbox(store, run_id)).map(|m| m.len() > offset).unwrap_or(false)
}

/// Unread messages for a run; advances its cursor. The app (typing messages
/// into an idle agent) and the CLI (`cosmo wait`) both read through here,
/// under the mailbox lock, so every message is taken exactly once.
pub fn take_mailbox(store: &Store, run_id: &str) -> Vec<Envelope> {
    let path = mailbox(store, run_id);
    let _lock = crate::store::FileLock::acquire(&path);
    let cursor_file = cursor(store, run_id);
    let offset: u64 = fs::read_to_string(&cursor_file).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    let (msgs, mut next) = read_from(&path, offset);
    let len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if next >= COMPACT_AT && next == len && fs::write(&path, b"").is_ok() {
        next = 0;
    }
    if next != offset {
        let _ = fs::write(&cursor_file, next.to_string());
    }
    msgs
}

/// The answer to the question `ask_id` (a message with that `reply_to`),
/// taken out of a run's mailbox alone: every other unread message stays
/// where it is, unread, for [`take_mailbox`] (`ask_user` waits for its
/// answer through here while Cosmo delivers the rest to the session).
/// `None` while there is no answer, or while the mailbox is locked by
/// another reader or writer (ask again).
pub fn take_reply(store: &Store, run_id: &str, ask_id: &str) -> Option<Envelope> {
    let path = mailbox(store, run_id);
    let _lock = crate::store::FileLock::try_acquire(&path).ok()?;
    let offset: u64 = fs::read_to_string(cursor(store, run_id)).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    let all = fs::read(&path).ok()?;
    let mut at = usize::try_from(offset).ok()?;
    let unread = all.get(at..)?;
    // Only complete lines: a writer may be mid-line.
    let end = unread.iter().rposition(|b| *b == b'\n')? + 1;
    for line in unread[..end].split_inclusive(|b| *b == b'\n') {
        let start = at;
        at += line.len();
        let Ok(env) = serde_json::from_slice::<Envelope>(line) else { continue };
        if env.reply_to.as_deref() != Some(ask_id) {
            continue;
        }
        // The lines before and after it stay as they are: the cursor, which
        // is before it, still points at the first unread one.
        let mut rest = Vec::with_capacity(all.len() - line.len());
        rest.extend_from_slice(&all[..start]);
        rest.extend_from_slice(&all[at..]);
        crate::store::write_atomic(&path, &rest).ok()?;
        return Some(env);
    }
    None
}

// ---- permission decisions ---------------------------------------------------
//
// A `cosmo hook` process holding an agent's permission request waits for the
// user's answer in `.cosmo/bus/<run>.decisions/<request>` (`allow` or `deny`).

fn decision_path(store: &Store, run_id: &str, request: &str) -> std::path::PathBuf {
    decisions(store, run_id).join(crate::model::slug(request))
}

pub fn write_decision(store: &Store, run_id: &str, request: &str, allow: bool) -> Result<()> {
    crate::store::write_atomic(&decision_path(store, run_id, request), if allow { b"allow" } else { b"deny" })
}

/// `Some(true)` allow, `Some(false)` deny, `None` not answered yet. Reading
/// an answer removes it.
pub fn take_decision(store: &Store, run_id: &str, request: &str) -> Option<bool> {
    let path = decision_path(store, run_id, request);
    let text = fs::read_to_string(&path).ok()?;
    let _ = fs::remove_file(&path);
    Some(text.trim() == "allow")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mailbox_round_trip_and_render() {
        let dir = std::env::temp_dir().join(new_id("cosmo-bus"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let mut e = Envelope::new(Kind::Done, "tester", "all green");
        e.to = Some("lead".into());
        deliver(&store, "r1", &e).unwrap();
        let got = take_mailbox(&store, "r1");
        assert_eq!(got.len(), 1);
        assert!(take_mailbox(&store, "r1").is_empty());
        assert!(got[0].render().starts_with("<cosmo from=\"tester\" kind=\"done\">"));
        write_decision(&store, "r1", "perm-1", true).unwrap();
        forget_run(&store, "r1");
        assert_eq!(fs::read_dir(store.bus_dir()).unwrap().count(), 0, "nothing of the run is left");
        fs::remove_dir_all(dir).ok();
    }

    /// Taking the answer to a question leaves every other message unread,
    /// in order, for the next full read; read ones stay read.
    #[test]
    fn a_reply_is_taken_alone() {
        let dir = std::env::temp_dir().join(new_id("cosmo-bus-reply"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let send = |body: &str, reply_to: Option<&str>| {
            let mut e = Envelope::new(if reply_to.is_some() { Kind::Reply } else { Kind::Send }, "user", body);
            e.reply_to = reply_to.map(str::to_string);
            deliver(&store, "r1", &e).unwrap();
        };
        send("already read", None);
        assert_eq!(take_mailbox(&store, "r1").len(), 1);
        assert!(take_reply(&store, "r1", "m-ask").is_none(), "nothing unread");
        send("before", None);
        send("for another question", Some("m-other"));
        assert!(take_reply(&store, "r1", "m-ask").is_none(), "no answer yet: nothing taken");
        send("Postgres", Some("m-ask"));
        send("after", None);
        let reply = take_reply(&store, "r1", "m-ask").expect("the answer");
        assert_eq!(reply.body, "Postgres");
        assert!(take_reply(&store, "r1", "m-ask").is_none(), "taken once");
        assert!(has_unread(&store, "r1"));
        let rest: Vec<String> = take_mailbox(&store, "r1").into_iter().map(|m| m.body).collect();
        assert_eq!(rest, ["before", "for another question", "after"]);
        assert!(!has_unread(&store, "r1"));
        fs::remove_dir_all(dir).ok();
    }
}
