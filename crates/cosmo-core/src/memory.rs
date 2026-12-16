//! Shared memory: Markdown notes in `.cosmo/memory/`. Every agent reads this
//! folder before working and appends what it learned, so Claude Code, Codex
//! and Antigravity continue from the same knowledge.

use crate::model::{file_slug, now};
use crate::store::{FileLock, Store, write_atomic};
use anyhow::{Context, Result};
use std::fs;
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Note {
    pub name: String,
    pub body: String,
    pub modified: i64,
}

const README: &str = "# Cosmo shared memory\n\n\
Every agent working in this workspace reads these notes first and keeps them current.\n\n\
- One topic per file, Markdown.\n\
- Write decisions, conventions, gotchas and progress; not secrets.\n\
- Add to a note with `cosmo memory add <topic> \"text\"`, or edit the file directly.\n";

pub fn ensure_readme(store: &Store) -> Result<()> {
    let path = store.memory_dir().join("README.md");
    if !path.exists() {
        write_atomic(&path, README.as_bytes())?;
    }
    Ok(())
}

pub fn list(store: &Store) -> Vec<Note> {
    list_in(&store.memory_dir())
}

/// The Markdown notes in `dir` (README first, then the newest): the
/// memory, or the user's own notes ([`Store::notes_dir`]).
pub fn list_in(dir: &std::path::Path) -> Vec<Note> {
    let mut notes: Vec<Note> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "md"))
        .map(|e| {
            let modified = e
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64)
                .unwrap_or_default();
            Note {
                name: e.path().file_stem().unwrap_or_default().to_string_lossy().to_string(),
                body: fs::read_to_string(e.path()).unwrap_or_default(),
                modified,
            }
        })
        .collect();
    notes.sort_by(|a, b| (a.name != "README").cmp(&(b.name != "README")).then(b.modified.cmp(&a.modified)));
    notes
}

/// The file name (without `.md`) of the note for a topic. Letters of every
/// language are kept, so `Kararlar` and `Öneriler` are two notes, not one
/// `untitled`.
pub fn note_name(topic: &str) -> String {
    file_slug(topic)
}

fn note_path(dir: &std::path::Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.md"))
}

/// Why the editor's save was refused; nothing was written. The message is
/// meant for the user.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SaveError {
    /// Another note already uses this file name.
    Exists(String),
    /// The note changed on disk after the editor opened it (an agent ran
    /// `cosmo memory add`, or someone edited the file).
    ChangedOnDisk(String),
}

impl std::fmt::Display for SaveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            SaveError::Exists(n) => f.write_str(&crate::i18n::tf("memory.save_exists", &[("name", n)])),
            SaveError::ChangedOnDisk(n) => f.write_str(&crate::i18n::tf("memory.save_changed_on_disk", &[("name", n)])),
        }
    }
}

impl std::error::Error for SaveError {}

/// The note the editor has open: its file name and the text it loaded.
#[derive(Clone, Copy, Debug)]
pub struct Opened<'a> {
    pub name: &'a str,
    pub loaded: &'a str,
}

/// Save the editor's note and return its file name. `opened` is the note the
/// editor had open (`None` for a new note). Nothing is ever overwritten
/// silently: a new or renamed note whose file name is taken is refused
/// ([`SaveError::Exists`]); the open note is refused when its file no longer
/// holds the text the editor loaded ([`SaveError::ChangedOnDisk`]). A rename
/// writes the new file first and only then removes the old one.
pub fn save(store: &Store, name: &str, body: &str, opened: Option<Opened>) -> Result<String> {
    save_in(&store.memory_dir(), name, body, opened)
}

/// [`save`] for the notes in `dir`.
pub fn save_in(dir: &std::path::Path, name: &str, body: &str, opened: Option<Opened>) -> Result<String> {
    let typed = name.trim();
    let wanted = note_name(typed);
    // Keep the open note's file when the name is unchanged; also when only the case differs, which on
    // Windows and macOS is the same file (removing the "old" one would delete the note).
    let same = opened.filter(|o| typed == o.name || wanted == o.name || wanted.to_lowercase() == o.name.to_lowercase());
    let target = same.map(|o| o.name.to_string()).unwrap_or(wanted);
    let path = note_path(dir, &target);
    // `cosmo memory add` takes the same locks; take them in one order so two savers never wait on each other.
    let old = opened.filter(|_| same.is_none()).map(|o| note_path(dir, o.name));
    let mut paths: Vec<&PathBuf> = std::iter::once(&path).chain(old.as_ref()).collect();
    paths.sort();
    let _locks: Vec<FileLock> = paths.into_iter().map(|p| FileLock::acquire(p)).collect();
    if same.is_none() && path.exists() {
        return Err(SaveError::Exists(target).into());
    }
    if let Some(o) = opened {
        match fs::read(note_path(dir, o.name)) {
            Ok(disk) if disk != o.loaded.as_bytes() => return Err(SaveError::ChangedOnDisk(o.name.to_string()).into()),
            Ok(_) => {}
            // Deleted since it was opened: saving brings it back, nothing is lost.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e).with_context(|| format!("could not read {}", note_path(dir, o.name).display())),
        }
    }
    write_atomic(&path, body.as_bytes())?;
    if let Some(old) = old {
        match fs::remove_file(&old) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => crate::store::log_warn(&format!("renamed note saved as {}, but {} stays: {e}", path.display(), old.display())),
        }
    }
    Ok(target)
}

pub fn delete(store: &Store, name: &str) -> Result<()> {
    delete_in(&store.memory_dir(), name)
}

/// [`delete`] for the notes in `dir`.
pub fn delete_in(dir: &std::path::Path, name: &str) -> Result<()> {
    fs::remove_file(note_path(dir, name))?;
    Ok(())
}

/// Move a note in `dir` to the system trash, so a delete in the editor can be
/// undone there. `Err` when there is no trash (ask before [`delete_in`]).
pub fn trash_in(dir: &std::path::Path, name: &str) -> Result<()> {
    crate::files::trash(&note_path(dir, name))
}

/// Append a dated entry to a topic, creating it if needed; returns the note's
/// file name. A note that exists but cannot be read is an error, never
/// replaced by a fresh one.
pub fn append(store: &Store, topic: &str, author: &str, text: &str) -> Result<String> {
    let name = note_name(topic);
    let path = note_path(&store.memory_dir(), &name);
    // Several agents may add to one topic at once.
    let _lock = FileLock::acquire(&path);
    let mut body = match fs::read_to_string(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => format!("# {}\n", topic.trim()),
        Err(e) => return Err(e).with_context(|| format!("could not read {}", path.display())),
    };
    body.push_str(&format!("\n- {} ({author}, t={})\n", text.trim(), now()));
    write_atomic(&path, body.as_bytes())?;
    Ok(name)
}

/// How much note text goes into an agent prompt; the rest is listed by name.
pub const PROMPT_BUDGET: usize = 8_000;

/// The first meaningful line of a note, for the index.
pub fn summary(body: &str) -> String {
    let line = body.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#')).unwrap_or_default();
    let line = line.trim_start_matches(['-', '*', ' ']);
    let mut s: String = line.chars().take(100).collect();
    if line.chars().count() > 100 {
        s.push('…');
    }
    s
}

/// Text placed in every agent prompt: where memory lives, an index of the
/// notes, and the newest notes inline up to [`PROMPT_BUDGET`].
pub fn prompt_preamble(store: &Store) -> String {
    prompt_with_budget(store, PROMPT_BUDGET)
}

fn prompt_with_budget(store: &Store, budget: usize) -> String {
    let mut out = format!(
        "Shared memory lives in `{}`. Read the notes that matter for your task before you start, and record \
decisions, conventions and gotchas when you finish (`cosmo memory add <topic> \"text\"`).\n",
        store.memory_dir().display()
    );
    // The stock README only repeats the lines above.
    let mut notes: Vec<Note> = list(store).into_iter().filter(|n| !(n.name == "README" && n.body.trim() == README.trim())).collect();
    if notes.is_empty() {
        out.push_str("\nNo notes yet.\n");
        return out;
    }
    notes.sort_by_key(|n| std::cmp::Reverse(n.modified));
    out.push_str("\nNotes (newest first):\n");
    for n in &notes {
        out.push_str(&format!("- `{}.md` — {}\n", n.name, summary(&n.body)));
    }
    let mut used = 0;
    let mut inline = String::new();
    for n in &notes {
        let body = n.body.trim();
        if body.is_empty() || used + body.len() > budget {
            continue;
        }
        used += body.len();
        inline.push_str(&format!("\n#### {}.md\n{body}\n", n.name));
    }
    if !inline.is_empty() {
        out.push_str("\nNote contents (the newest that fit; open the others when you need them):\n");
        out.push_str(&inline);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_lists_every_note_and_inlines_within_budget() {
        let dir = std::env::temp_dir().join(format!("cosmo-mem-{}", crate::model::new_id("t")));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        save(&store, "small", "# Small\nUse tabs.", None).unwrap();
        save(&store, "big", &format!("# Big\n{}", "x".repeat(500)), None).unwrap();
        let p = prompt_with_budget(&store, 100);
        assert!(p.contains("`small.md` — Use tabs.") && p.contains("`big.md`"));
        assert!(p.contains("#### small.md"));
        assert!(!p.contains("#### big.md"), "over budget: listed, not inlined");
        let _ = fs::remove_dir_all(dir);
    }

    fn temp_store() -> (std::path::PathBuf, Store) {
        let dir = std::env::temp_dir().join(format!("cosmo-mem-{}", crate::model::new_id("t")));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        (dir, store)
    }

    fn read(store: &Store, name: &str) -> String {
        fs::read_to_string(note_path(&store.memory_dir(), name)).unwrap()
    }

    fn is(err: anyhow::Error, want: SaveError) -> bool {
        err.downcast_ref::<SaveError>() == Some(&want)
    }

    #[test]
    fn turkish_names_get_their_own_notes() {
        let (dir, store) = temp_store();
        let a = save(&store, "Kararlar", "a", None).unwrap();
        let b = save(&store, "Öneriler", "b", None).unwrap();
        let c = save(&store, "Görüşmeler ş", "c", None).unwrap();
        assert_eq!((a.as_str(), b.as_str(), c.as_str()), ("kararlar", "öneriler", "görüşmeler-ş"));
        assert_eq!((read(&store, &a), read(&store, &b), read(&store, &c)), ("a".into(), "b".into(), "c".into()));
        assert_eq!(list(&store).iter().filter(|n| n.name != "README").count(), 3);
        // `cosmo memory add` finds the same note the editor made.
        assert_eq!(append(&store, "Öneriler", "agent", "more").unwrap(), "öneriler");
        assert!(read(&store, "öneriler").starts_with("b\n- more"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_new_note_never_replaces_another() {
        let (dir, store) = temp_store();
        save(&store, "Ideas", "first", None).unwrap();
        let err = save(&store, "ideas!", "second", None).unwrap_err();
        assert!(is(err, SaveError::Exists("ideas".into())));
        assert_eq!(read(&store, "ideas"), "first");
        // Two names that are only punctuation both map to `untitled`: the second is refused.
        save(&store, "???", "one", None).unwrap();
        assert!(save(&store, "!!!", "two", None).is_err());
        assert_eq!(read(&store, "untitled"), "one");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rename_writes_the_new_file_then_removes_the_old() {
        let (dir, store) = temp_store();
        save(&store, "draft", "body", None).unwrap();
        let name = save(&store, "Plan ş", "body 2", Some(Opened { name: "draft", loaded: "body" })).unwrap();
        assert_eq!(name, "plan-ş");
        assert_eq!(read(&store, "plan-ş"), "body 2");
        assert!(!note_path(&store.memory_dir(), "draft").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rename_onto_another_note_is_refused_and_keeps_both() {
        let (dir, store) = temp_store();
        save(&store, "one", "1", None).unwrap();
        save(&store, "two", "2", None).unwrap();
        let err = save(&store, "two", "1 edited", Some(Opened { name: "one", loaded: "1" })).unwrap_err();
        assert!(is(err, SaveError::Exists("two".into())));
        assert_eq!((read(&store, "one"), read(&store, "two")), ("1".into(), "2".into()));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn saving_over_a_change_made_on_disk_is_refused() {
        let (dir, store) = temp_store();
        save(&store, "decisions", "# decisions\n", None).unwrap();
        // The editor opened it; then an agent added a line.
        append(&store, "decisions", "agent", "use tabs").unwrap();
        let err = save(&store, "decisions", "# decisions\nmine\n", Some(Opened { name: "decisions", loaded: "# decisions\n" })).unwrap_err();
        assert!(is(err, SaveError::ChangedOnDisk("decisions".into())));
        assert!(read(&store, "decisions").contains("use tabs"), "the agent's line is kept");
        // A rename is refused the same way, and leaves no new file behind.
        assert!(save(&store, "renamed", "mine", Some(Opened { name: "decisions", loaded: "# decisions\n" })).is_err());
        assert!(!note_path(&store.memory_dir(), "renamed").exists());
        // Opened again (the current text loaded), it saves.
        let now = read(&store, "decisions");
        save(&store, "decisions", "rewritten", Some(Opened { name: "decisions", loaded: &now })).unwrap();
        assert_eq!(read(&store, "decisions"), "rewritten");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn an_unchanged_name_keeps_the_file_even_if_it_is_not_a_slug() {
        let (dir, store) = temp_store();
        fs::write(note_path(&store.memory_dir(), "Notes"), "x").unwrap();
        for typed in ["Notes", "notes", "NOTES"] {
            let loaded = read(&store, "Notes");
            assert_eq!(save(&store, typed, &format!("{loaded}y"), Some(Opened { name: "Notes", loaded: &loaded })).unwrap(), "Notes");
        }
        assert_eq!(read(&store, "Notes"), "xyyy");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn append_refuses_a_note_it_cannot_read() {
        let (dir, store) = temp_store();
        fs::write(note_path(&store.memory_dir(), "bin"), [0xff, 0xfe, 0x00, 0x41]).unwrap();
        assert!(append(&store, "bin", "agent", "text").is_err());
        assert_eq!(fs::read(note_path(&store.memory_dir(), "bin")).unwrap(), vec![0xff, 0xfe, 0x00, 0x41], "left as it was");
        let _ = fs::remove_dir_all(dir);
    }
}
