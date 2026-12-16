//! Merge conflicts in a file, as the conflict review reads and resolves
//! them:
//! each `<<<<<<<` … (`|||||||` base) … `=======` … `>>>>>>>` block has a
//! current change (ours), an optional common ancestor (diff3 style) and an
//! incoming change (theirs). A block is resolved in place by accepting the
//! current side, the incoming side or both; marking the file resolved
//! stages it (`git add`, or `git rm` when the resolution is a deletion).
//!
//! Text is kept byte for byte outside the block being resolved: line
//! endings (`\n` or `\r\n`) and a missing final newline survive.

use anyhow::{Result, bail};
use std::path::Path;

/// The conflict kind, from the porcelain status code of an unmerged path.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConflictKind {
    BothModified,
    BothAdded,
    DeletedByUs,
    DeletedByThem,
    AddedByUs,
    AddedByThem,
    BothDeleted,
}

impl ConflictKind {
    /// `UU`, `AA`, `DU`… (`git status --porcelain`); `None` for other codes.
    pub fn from_code(code: &str) -> Option<ConflictKind> {
        Some(match code {
            "UU" => ConflictKind::BothModified,
            "AA" => ConflictKind::BothAdded,
            "DU" => ConflictKind::DeletedByUs,
            "UD" => ConflictKind::DeletedByThem,
            "AU" => ConflictKind::AddedByUs,
            "UA" => ConflictKind::AddedByThem,
            "DD" => ConflictKind::BothDeleted,
            _ => return None,
        })
    }

    /// i18n key of its label (`editorConflicts.kind.*`).
    pub fn label_key(self) -> &'static str {
        match self {
            ConflictKind::BothModified => "conflict.kind_both_modified",
            ConflictKind::BothAdded => "conflict.kind_both_added",
            ConflictKind::DeletedByUs => "conflict.kind_deleted_by_us",
            ConflictKind::DeletedByThem => "conflict.kind_deleted_by_them",
            ConflictKind::AddedByUs => "conflict.kind_added_by_us",
            ConflictKind::AddedByThem => "conflict.kind_added_by_them",
            ConflictKind::BothDeleted => "conflict.kind_both_deleted",
        }
    }

    /// i18n key of its hint (`editorConflicts.hint.*`).
    pub fn hint_key(self) -> &'static str {
        match self {
            ConflictKind::BothModified => "conflict.hint_both_modified",
            ConflictKind::BothAdded => "conflict.hint_both_added",
            ConflictKind::DeletedByUs => "conflict.hint_deleted_by_us",
            ConflictKind::DeletedByThem => "conflict.hint_deleted_by_them",
            ConflictKind::AddedByUs => "conflict.hint_added_by_us",
            ConflictKind::AddedByThem => "conflict.hint_added_by_them",
            ConflictKind::BothDeleted => "conflict.hint_both_deleted",
        }
    }

    /// One side deleted the file: there may be no working-tree file to edit.
    pub fn is_deletion(self) -> bool {
        matches!(self, ConflictKind::DeletedByUs | ConflictKind::DeletedByThem | ConflictKind::BothDeleted)
    }
}

/// One conflict block, by 0-based line index.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    /// The `<<<<<<<` line.
    pub start: usize,
    /// The `|||||||` line (diff3 / zdiff3 conflict style).
    pub base: Option<usize>,
    /// The `=======` line.
    pub separator: usize,
    /// The `>>>>>>>` line.
    pub end: usize,
    /// What follows the markers (`HEAD`, the branch or commit being merged).
    pub current_label: String,
    pub incoming_label: String,
}

/// A block's three parts, as lines without their line endings.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Sections {
    pub current: Vec<String>,
    pub base: Option<Vec<String>>,
    pub incoming: Vec<String>,
}

/// How to resolve a block (Accept Current / Incoming / Both).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Choice {
    Current,
    Incoming,
    /// Current then incoming.
    Both,
}

/// Lines with their endings (`split_inclusive`), so text is rebuilt exactly.
fn raw_lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

fn bare(line: &str) -> &str {
    line.trim_end_matches('\n').trim_end_matches('\r')
}

fn marker_rest<'a>(line: &'a str, marker: &str) -> Option<&'a str> {
    let b = bare(line);
    b.strip_prefix(marker).map(str::trim)
}

/// Every complete conflict block, in order (
/// a `<<<<<<<` restarts a block; one without `=======` before `>>>>>>>` is dropped).
pub fn blocks(text: &str) -> Vec<Block> {
    struct Open {
        start: usize,
        label: String,
        base: Option<usize>,
        separator: Option<usize>,
    }
    let mut out = Vec::new();
    let mut cur: Option<Open> = None;
    for (i, line) in raw_lines(text).into_iter().enumerate() {
        if let Some(rest) = marker_rest(line, "<<<<<<<") {
            cur = Some(Open { start: i, label: rest.to_string(), base: None, separator: None });
            continue;
        }
        let Some(open) = cur.as_mut() else { continue };
        if marker_rest(line, "|||||||").is_some() && open.separator.is_none() {
            open.base = Some(i);
        } else if bare(line) == "=======" {
            open.separator = Some(i);
        } else if let Some(rest) = marker_rest(line, ">>>>>>>") {
            if let Some(separator) = open.separator {
                out.push(Block { start: open.start, base: open.base, separator, end: i, current_label: open.label.clone(), incoming_label: rest.to_string() });
            }
            cur = None;
        }
    }
    out
}

/// Any conflict marker left in the text.
pub fn has_markers(text: &str) -> bool {
    raw_lines(text).into_iter().any(|l| {
        let b = bare(l);
        b.starts_with("<<<<<<<") || b.starts_with("|||||||") || b == "=======" || b.starts_with(">>>>>>>")
    })
}

/// The current, base and incoming lines of a block.
pub fn sections(text: &str, block: &Block) -> Sections {
    let lines = raw_lines(text);
    let take = |from: usize, to: usize| -> Vec<String> { if from >= to { vec![] } else { lines[from..to].iter().map(|l| bare(l).to_string()).collect() } };
    let current_end = block.base.unwrap_or(block.separator);
    Sections {
        current: take(block.start + 1, current_end),
        base: block.base.map(|b| take(b + 1, block.separator)),
        incoming: take(block.separator + 1, block.end),
    }
}

/// The text with block `index` replaced by the chosen side(s). `None` when
/// there is no such block.
pub fn resolve(text: &str, index: usize, choice: Choice) -> Option<String> {
    let block = blocks(text).into_iter().nth(index)?;
    let lines = raw_lines(text);
    let current_end = block.base.unwrap_or(block.separator);
    let current = &lines[block.start + 1..current_end];
    let incoming = &lines[block.separator + 1..block.end];
    let mut kept: Vec<&str> = match choice {
        Choice::Current => current.to_vec(),
        Choice::Incoming => incoming.to_vec(),
        Choice::Both => current.iter().chain(incoming.iter()).copied().collect(),
    };
    // The last kept line may lack the newline the closing marker had (a
    // side ending the file without one is rare: keep the marker's ending).
    let ending = lines[block.end].strip_prefix(bare(lines[block.end])).unwrap_or("");
    let fixed;
    if let Some(last) = kept.last()
        && !last.ends_with('\n')
        && !ending.is_empty()
    {
        fixed = format!("{last}{ending}");
        let n = kept.len();
        kept[n - 1] = &fixed;
    }
    let mut out = String::with_capacity(text.len());
    for l in &lines[..block.start] {
        out.push_str(l);
    }
    for l in &kept {
        out.push_str(l);
    }
    for l in &lines[block.end + 1..] {
        out.push_str(l);
    }
    Some(out)
}

/// Resolve every block the same way.
pub fn resolve_all(text: &str, choice: Choice) -> String {
    let mut t = text.to_string();
    while let Some(next) = resolve(&t, 0, choice) {
        t = next;
    }
    t
}

/// Resolve block `block` (`None`: every block) of a file on disk and write
/// it back atomically. `shown` is the text the choice was made on: a block
/// is known only by its number in it, so when the file no longer holds
/// exactly that (an edit, a resolution a moment ago) nothing is written
/// and `Ok(None)` comes back. Returns the new text.
pub fn resolve_file(path: &Path, shown: &str, block: Option<usize>, choice: Choice) -> Result<Option<String>> {
    if std::fs::read(path)? != shown.as_bytes() {
        return Ok(None);
    }
    let next = match block {
        Some(i) => resolve(shown, i, choice).ok_or_else(|| anyhow::anyhow!("no conflict #{} in {}", i + 1, path.display()))?,
        None => resolve_all(shown, choice),
    };
    let written = crate::store::replace_unchanged(path, next.as_bytes(), shown.as_bytes())?;
    Ok(written.then_some(next))
}

/// Mark a conflicted path resolved: stage it as it is now (`git add`), or
/// stage its deletion when the file is gone (`git rm`).
pub fn mark_resolved(cwd: &Path, path: &str) -> Result<()> {
    crate::git::user_asked(|| {
        if path.is_empty() || Path::new(path).is_absolute() || path.split(['/', '\\']).any(|p| p == "..") {
            bail!("bad path: {path}");
        }
        let args: Vec<&str> = if cwd.join(path).exists() { vec!["--literal-pathspecs", "add", "--", path] } else { vec!["--literal-pathspecs", "rm", "-q", "--cached", "--ignore-unmatch", "--", path] };
        crate::process::run("git", &args, cwd).map(|_| ())
    })
}

/// The 1-based "n / total" position for prev / next navigation:
/// wraps around; with no current
/// position, next starts at the first and previous at the last.
pub fn next_index(current: Option<usize>, back: bool, total: usize) -> Option<usize> {
    if total == 0 {
        return None;
    }
    match current {
        Some(c) if c < total => Some(if back { (c + total - 1) % total } else { (c + 1) % total }),
        _ => Some(if back { total - 1 } else { 0 }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TWO_WAY: &str = "a\n<<<<<<< HEAD\nours 1\nours 2\n=======\ntheirs\n>>>>>>> feature\nb\n";
    const DIFF3: &str = "x\r\n<<<<<<< HEAD\r\nmine\r\n||||||| base\r\norig\r\n=======\r\nyours\r\n>>>>>>> topic\r\ny\r\n";

    #[test]
    fn parses_two_way_and_diff3_blocks() {
        let b = blocks(TWO_WAY);
        assert_eq!(b.len(), 1);
        assert_eq!((b[0].start, b[0].base, b[0].separator, b[0].end), (1, None, 4, 6));
        assert_eq!((b[0].current_label.as_str(), b[0].incoming_label.as_str()), ("HEAD", "feature"));
        let s = sections(TWO_WAY, &b[0]);
        assert_eq!(s.current, vec!["ours 1", "ours 2"]);
        assert_eq!(s.base, None);
        assert_eq!(s.incoming, vec!["theirs"]);

        let d = blocks(DIFF3);
        assert_eq!(d[0].base, Some(3));
        let s = sections(DIFF3, &d[0]);
        assert_eq!((s.current, s.base, s.incoming), (vec!["mine".to_string()], Some(vec!["orig".to_string()]), vec!["yours".to_string()]));
    }

    #[test]
    fn incomplete_blocks_are_ignored_but_markers_are_seen() {
        let text = "<<<<<<< HEAD\nonly ours\n>>>>>>> x\nok\n";
        assert!(blocks(text).is_empty());
        assert!(has_markers(text));
        assert!(!has_markers("plain\n====== not a marker\n"));
        // A second <<<<<<< restarts the block.
        let text = "<<<<<<< a\nlost\n<<<<<<< HEAD\nm\n=======\nt\n>>>>>>> b\n";
        assert_eq!(blocks(text).len(), 1);
        assert_eq!(blocks(text)[0].start, 2);
    }

    #[test]
    fn accepts_current_incoming_or_both() {
        assert_eq!(resolve(TWO_WAY, 0, Choice::Current).unwrap(), "a\nours 1\nours 2\nb\n");
        assert_eq!(resolve(TWO_WAY, 0, Choice::Incoming).unwrap(), "a\ntheirs\nb\n");
        assert_eq!(resolve(TWO_WAY, 0, Choice::Both).unwrap(), "a\nours 1\nours 2\ntheirs\nb\n");
        assert_eq!(resolve(TWO_WAY, 1, Choice::Both), None);
        // CRLF and the diff3 base section: the base is dropped, endings kept.
        assert_eq!(resolve(DIFF3, 0, Choice::Incoming).unwrap(), "x\r\nyours\r\ny\r\n");
        assert_eq!(resolve(DIFF3, 0, Choice::Both).unwrap(), "x\r\nmine\r\nyours\r\ny\r\n");
    }

    #[test]
    fn resolves_one_block_of_several_and_all() {
        let text = format!("{TWO_WAY}mid\n<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> f\n");
        let once = resolve(&text, 1, Choice::Incoming).unwrap();
        assert_eq!(blocks(&once).len(), 1);
        assert!(once.ends_with("mid\n2\n"));
        let all = resolve_all(&text, Choice::Current);
        assert!(!has_markers(&all));
        assert_eq!(all, "a\nours 1\nours 2\nb\nmid\n1\n");
        // An empty side resolves to nothing; a file without a final newline stays so.
        assert_eq!(resolve("<<<<<<< HEAD\n=======\nt\n>>>>>>> f", 0, Choice::Current).unwrap(), "");
        assert_eq!(resolve("<<<<<<< HEAD\nm\n=======\nt\n>>>>>>> f", 0, Choice::Incoming).unwrap(), "t\n");
    }

    /// Block numbers belong to the text they were shown on: once the file
    /// changed, Accept leaves it alone instead of resolving another block.
    #[test]
    fn accepting_on_an_old_view_writes_nothing() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-conflict-view"));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("f.txt");
        let two = format!("{TWO_WAY}mid\n<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> f\n");
        std::fs::write(&file, &two).unwrap();
        let first = resolve_file(&file, &two, Some(0), Choice::Current).unwrap().unwrap();
        assert_eq!(blocks(&first).len(), 1);
        // Block 1 of the old view would now be no block (or another one).
        assert_eq!(resolve_file(&file, &two, Some(1), Choice::Incoming).unwrap(), None);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), first);
        let all = resolve_file(&file, &first, None, Choice::Incoming).unwrap().unwrap();
        assert!(!has_markers(&all) && all.ends_with("mid\n2\n"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::write(&file, &two).unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            resolve_file(&file, &two, None, Choice::Both).unwrap().unwrap();
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755, "a script stays executable");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn navigation_wraps() {
        assert_eq!(next_index(None, false, 3), Some(0));
        assert_eq!(next_index(None, true, 3), Some(2));
        assert_eq!(next_index(Some(2), false, 3), Some(0));
        assert_eq!(next_index(Some(0), true, 3), Some(2));
        assert_eq!(next_index(Some(9), false, 0), None);
    }

    #[test]
    fn kinds_from_codes() {
        assert_eq!(ConflictKind::from_code("UU"), Some(ConflictKind::BothModified));
        assert_eq!(ConflictKind::from_code("UD"), Some(ConflictKind::DeletedByThem));
        assert!(ConflictKind::from_code("DD").unwrap().is_deletion());
        assert_eq!(ConflictKind::from_code("M "), None);
    }

    fn git(dir: &Path, args: &[&str]) {
        crate::process::run("git", args, dir).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    #[test]
    fn a_real_merge_conflict_resolves_and_stages() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-conflict"));
        crate::git::trust_for_test(&dir);
        git(&dir, &["init", "-q", "-b", "main"]);
        git(&dir, &["config", "user.email", "t@example.com"]);
        git(&dir, &["config", "user.name", "t"]);
        git(&dir, &["config", "commit.gpgsign", "false"]);
        git(&dir, &["config", "core.autocrlf", "false"]);
        std::fs::write(dir.join("f.txt"), "one\nshared\nthree\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "base"]);
        git(&dir, &["checkout", "-q", "-b", "topic"]);
        std::fs::write(dir.join("f.txt"), "one\ntopic\nthree\n").unwrap();
        git(&dir, &["commit", "-q", "-am", "topic"]);
        git(&dir, &["checkout", "-q", "main"]);
        std::fs::write(dir.join("f.txt"), "one\nmain\nthree\n").unwrap();
        git(&dir, &["commit", "-q", "-am", "main"]);
        let _ = crate::process::run("git", &["merge", "topic"], &dir);
        let status = crate::git::status(&dir).unwrap();
        assert!(status.iter().any(|c| c.path == "f.txt" && ConflictKind::from_code(&c.code) == Some(ConflictKind::BothModified)), "{status:?}");
        let shown = std::fs::read_to_string(dir.join("f.txt")).unwrap();
        assert_eq!(blocks(&shown).len(), 1);
        let next = resolve_file(&dir.join("f.txt"), &shown, Some(0), Choice::Both).unwrap().unwrap();
        assert_eq!(next, "one\nmain\ntopic\nthree\n");
        assert_eq!(std::fs::read_to_string(dir.join("f.txt")).unwrap(), next);
        // A second click on the text shown before: the file moved on, so
        // nothing is written.
        assert_eq!(resolve_file(&dir.join("f.txt"), &shown, Some(0), Choice::Incoming).unwrap(), None);
        assert_eq!(std::fs::read_to_string(dir.join("f.txt")).unwrap(), next);
        mark_resolved(&dir, "f.txt").unwrap();
        let status = crate::git::status(&dir).unwrap();
        assert!(!status.iter().any(|c| crate::git_ops::is_conflict(&c.code)), "{status:?}");
        assert!(mark_resolved(&dir, "../x").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
