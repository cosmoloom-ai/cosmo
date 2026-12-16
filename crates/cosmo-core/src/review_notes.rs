//! Review notes on a worktree's diff: a note sits on a line or a range of a file,
//! stays until resolved or removed, and the unresolved ones go to an agent
//! as one batch in the deterministic format. A note remembers the text of
//! its line, so it follows that line when edits move it.
//!
//! Kept per worktree in `.cosmo/worktrees/review-notes.json` (out of git
//! like the rest of `.cosmo/worktrees/`), keyed like
//! [`crate::worktree_meta`].

use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

pub const FILE: &str = "worktrees/review-notes.json";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Note {
    pub id: String,
    pub path: String,
    /// Inclusive range start, when the note covers several lines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<u32>,
    /// The (last) line, 1-based in the new file.
    pub line: u32,
    pub body: String,
    /// The text of `line` when the note was left (to follow it).
    pub anchor: String,
    pub created_at: u64,
    /// Set when handed to an agent; an edit clears it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent_at: Option<u64>,
    pub resolved: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct NotesFile {
    worktrees: BTreeMap<String, Vec<Note>>,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Change a worktree's notes under the file's lock: every worktree's notes
/// share the file, and a file that does not parse is never written over.
fn update<R>(store: &Store, wt: &Path, f: impl FnOnce(&mut Vec<Note>) -> R) -> Result<R> {
    let key = crate::worktree_meta::key(wt);
    store.update_json(FILE, |file: &mut NotesFile| {
        let v = file.worktrees.entry(key.clone()).or_default();
        let r = f(v);
        if v.is_empty() {
            file.worktrees.remove(&key);
        }
        r
    })
}

/// The notes of a worktree, oldest first.
pub fn list(store: &Store, wt: &Path) -> Vec<Note> {
    let file: NotesFile = store.read_json(FILE);
    file.worktrees.get(&crate::worktree_meta::key(wt)).cloned().unwrap_or_default()
}

/// Leave a note on `line` (or `start..=line`) of `path`.
pub fn add(store: &Store, wt: &Path, path: &str, start: Option<u32>, line: u32, anchor: &str, body: &str) -> Result<Note> {
    let note = Note {
        id: crate::model::new_id("note"),
        path: path.to_string(),
        start: start.filter(|s| *s < line),
        line,
        body: body.trim().to_string(),
        anchor: anchor.to_string(),
        created_at: now(),
        sent_at: None,
        resolved: false,
    };
    let n = note.clone();
    update(store, wt, |v| v.push(n))?;
    Ok(note)
}

pub fn set_resolved(store: &Store, wt: &Path, id: &str, resolved: bool) -> Result<()> {
    update(store, wt, |v| v.iter_mut().filter(|n| n.id == id).for_each(|n| n.resolved = resolved))
}

pub fn remove(store: &Store, wt: &Path, id: &str) -> Result<()> {
    update(store, wt, |v| v.retain(|n| n.id != id))
}

/// Remove every note (or only the resolved ones).
pub fn clear(store: &Store, wt: &Path, resolved_only: bool) -> Result<()> {
    update(store, wt, |v| v.retain(|n| resolved_only && !n.resolved))
}

/// Mark notes as handed to an agent.
pub fn mark_sent(store: &Store, wt: &Path, ids: &[String]) -> Result<()> {
    let t = now();
    update(store, wt, |v| v.iter_mut().filter(|n| ids.contains(&n.id)).for_each(|n| n.sent_at = Some(t)))
}

/// Where a note's line is in the file now: unchanged when its text is still
/// there, else the nearest line with the same text, else where it was.
pub fn relocate(note: &Note, lines: &[&str]) -> u32 {
    let want = note.anchor.trim();
    let at = note.line as usize;
    if want.is_empty() || lines.get(at.wrapping_sub(1)).is_some_and(|l| l.trim() == want) {
        return note.line;
    }
    let mut best: Option<usize> = None;
    for (i, l) in lines.iter().enumerate() {
        if l.trim() == want && best.is_none_or(|b| (i + 1).abs_diff(at) < (b + 1).abs_diff(at)) {
            best = Some(i);
        }
    }
    best.map(|b| b as u32 + 1).unwrap_or(note.line)
}

/// One note in the format.
pub fn format_note(n: &Note) -> String {
    let escaped = n.body.replace('\\', "\\\\").replace('"', "\\\"").replace('\r', "\\r").replace('\n', "\\n");
    let place = match n.start {
        _ if n.line == 0 => "Scope: file".to_string(),
        Some(s) if s != n.line => format!("Lines: {s}-{}", n.line),
        _ => format!("Line: {}", n.line),
    };
    [format!("File: {}", n.path), place, format!("User comment: \"{escaped}\"")].join("\n")
}

/// The batch for an agent: every given note, blank-line separated.
pub fn format_notes(notes: &[&Note]) -> String {
    notes.iter().map(|n| format_note(n)).collect::<Vec<_>>().join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notes_are_kept_formatted_and_follow_their_line() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-notes"));
        let store = Store::new(&dir);
        let wt = dir.join("wt");
        let a = add(&store, &wt, "src/a.rs", None, 3, "let x = 1;", "Rename \"x\"\nplease").unwrap();
        let b = add(&store, &wt, "src/b.rs", Some(2), 5, "}", "Split this").unwrap();
        assert_eq!(list(&store, &wt).len(), 2);
        assert_eq!(format_note(&a), "File: src/a.rs\nLine: 3\nUser comment: \"Rename \\\"x\\\"\\nplease\"");
        assert_eq!(format_note(&b), "File: src/b.rs\nLines: 2-5\nUser comment: \"Split this\"");
        assert_eq!(format_notes(&[&a, &b]).matches("File:").count(), 2);
        set_resolved(&store, &wt, &a.id, true).unwrap();
        mark_sent(&store, &wt, std::slice::from_ref(&b.id)).unwrap();
        let v = list(&store, &wt);
        assert!(v[0].resolved && v[1].sent_at.is_some());
        clear(&store, &wt, true).unwrap();
        assert_eq!(list(&store, &wt).len(), 1, "only resolved notes cleared");
        remove(&store, &wt, &b.id).unwrap();
        assert!(list(&store, &wt).is_empty());
        // Following the line.
        let n = Note { line: 2, anchor: "let x = 1;".into(), ..Default::default() };
        assert_eq!(relocate(&n, &["a", "let x = 1;"]), 2);
        assert_eq!(relocate(&n, &["new", "a", "b", "let x = 1;"]), 4);
        assert_eq!(relocate(&n, &["gone"]), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Notes left at the same time (the app, the CLI, two worktrees) all
    /// land, and a file that does not parse is never written over.
    #[test]
    fn notes_left_at_once_all_land() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-notes-race"));
        let store = Store::new(&dir);
        let threads: Vec<_> = (0..6)
            .map(|i| {
                let (store, wt) = (store.clone(), dir.join(format!("wt{}", i % 2)));
                std::thread::spawn(move || {
                    for line in 0..5 {
                        add(&store, &wt, "a.rs", None, line + 1, "", "note").unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(list(&store, &dir.join("wt0")).len() + list(&store, &dir.join("wt1")).len(), 30);
        std::fs::write(store.path(FILE), "{ damaged").unwrap();
        assert!(add(&store, &dir.join("wt0"), "a.rs", None, 1, "", "lost?").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
