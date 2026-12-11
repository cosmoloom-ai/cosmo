//! Diff cards from what agents record: an edit's old and new text (Claude,
//! Gemini), a whole new file, or an `apply_patch` patch (Codex).

use super::{DiffHunk, DiffLine, DiffLineKind};

/// Lines kept around a change.
const CONTEXT: usize = 3;
/// Above this many line pairs, skip the line matching and show old then new.
const MAX_CELLS: usize = 250_000;

/// Line diff of `old` → `new` as hunks (LCS, with context).
pub fn hunks(old: &str, new: &str) -> Vec<DiffHunk> {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let ops = if a.len().saturating_mul(b.len()) > MAX_CELLS {
        a.iter()
            .map(|l| (DiffLineKind::Removed, *l))
            .chain(b.iter().map(|l| (DiffLineKind::Added, *l)))
            .collect()
    } else {
        lcs_ops(&a, &b)
    };
    group(ops)
}

/// A new file: every line added.
pub fn added(content: &str) -> Vec<DiffHunk> {
    let lines: Vec<DiffLine> = content.lines().map(|l| DiffLine { kind: DiffLineKind::Added, text: l.to_string() }).collect();
    if lines.is_empty() {
        return vec![];
    }
    vec![DiffHunk { header: format!("@@ -0,0 +1,{} @@", lines.len()), lines }]
}

fn lcs_ops<'a>(a: &[&'a str], b: &[&'a str]) -> Vec<(DiffLineKind, &'a str)> {
    let (n, m) = (a.len(), b.len());
    // dp[i][j] = LCS length of a[i..] and b[j..]
    let mut dp = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if a[i] == b[j] { dp[i + 1][j + 1] + 1 } else { dp[i + 1][j].max(dp[i][j + 1]) };
        }
    }
    let (mut i, mut j) = (0, 0);
    let mut out = Vec::new();
    while i < n || j < m {
        if i < n && j < m && a[i] == b[j] {
            out.push((DiffLineKind::Context, a[i]));
            i += 1;
            j += 1;
        } else if j < m && (i == n || dp[i][j + 1] >= dp[i + 1][j]) {
            out.push((DiffLineKind::Added, b[j]));
            j += 1;
        } else {
            out.push((DiffLineKind::Removed, a[i]));
            i += 1;
        }
    }
    out
}

/// Cut a full line list into hunks with [`CONTEXT`] lines around changes.
fn group(ops: Vec<(DiffLineKind, &str)>) -> Vec<DiffHunk> {
    let changed: Vec<usize> = ops.iter().enumerate().filter(|(_, (k, _))| *k != DiffLineKind::Context).map(|(i, _)| i).collect();
    if changed.is_empty() {
        return vec![];
    }
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for &c in &changed {
        let (s, e) = (c.saturating_sub(CONTEXT), (c + CONTEXT + 1).min(ops.len()));
        match ranges.last_mut() {
            Some(last) if s <= last.1 => last.1 = last.1.max(e),
            _ => ranges.push((s, e)),
        }
    }
    // Line numbers for headers.
    let (mut old_no, mut new_no) = (vec![0usize; ops.len() + 1], vec![0usize; ops.len() + 1]);
    for (i, (k, _)) in ops.iter().enumerate() {
        old_no[i + 1] = old_no[i] + usize::from(*k != DiffLineKind::Added);
        new_no[i + 1] = new_no[i] + usize::from(*k != DiffLineKind::Removed);
    }
    ranges
        .into_iter()
        .map(|(s, e)| {
            let lines: Vec<DiffLine> = ops[s..e].iter().map(|(k, t)| DiffLine { kind: *k, text: t.to_string() }).collect();
            let old_len = old_no[e] - old_no[s];
            let new_len = new_no[e] - new_no[s];
            DiffHunk { header: format!("@@ -{},{} +{},{} @@", old_no[s] + 1, old_len, new_no[s] + 1, new_len), lines }
        })
        .collect()
}

/// One file's part of a Codex `apply_patch` patch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PatchFile {
    pub path: String,
    pub hunks: Vec<DiffHunk>,
}

/// Parse a Codex patch (`*** Begin Patch` … `*** Update File: x` …).
pub fn parse_apply_patch(patch: &str) -> Vec<PatchFile> {
    let mut files: Vec<PatchFile> = Vec::new();
    for line in patch.lines() {
        let header = ["*** Update File: ", "*** Add File: ", "*** Delete File: "].iter().find_map(|p| line.strip_prefix(p));
        if let Some(path) = header {
            let label = if line.starts_with("*** Delete") { "deleted" } else { "" };
            files.push(PatchFile { path: path.trim().to_string(), hunks: vec![] });
            if !label.is_empty()
                && let Some(f) = files.last_mut()
            {
                f.hunks.push(DiffHunk { header: label.into(), lines: vec![] });
            }
            continue;
        }
        if line.starts_with("*** ") {
            continue; // Begin/End Patch, Move to
        }
        let Some(file) = files.last_mut() else { continue };
        if line.starts_with("@@") {
            file.hunks.push(DiffHunk { header: line.to_string(), lines: vec![] });
            continue;
        }
        if file.hunks.is_empty() {
            file.hunks.push(DiffHunk { header: "@@".into(), lines: vec![] });
        }
        let (kind, text) = match line.chars().next() {
            Some('+') => (DiffLineKind::Added, &line[1..]),
            Some('-') => (DiffLineKind::Removed, &line[1..]),
            Some(' ') => (DiffLineKind::Context, &line[1..]),
            _ => (DiffLineKind::Context, line),
        };
        if let Some(h) = file.hunks.last_mut() {
            h.lines.push(DiffLine { kind, text: text.to_string() });
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edit_becomes_one_hunk_with_context() {
        let old = "a\nb\nc\nd\ne\nf\ng\nh\n";
        let new = "a\nb\nc\nD\ne\nf\ng\nh\n";
        let h = hunks(old, new);
        assert_eq!(h.len(), 1);
        let kinds: Vec<DiffLineKind> = h[0].lines.iter().map(|l| l.kind).collect();
        assert_eq!(kinds.iter().filter(|k| **k == DiffLineKind::Removed).count(), 1);
        assert_eq!(kinds.iter().filter(|k| **k == DiffLineKind::Added).count(), 1);
        assert_eq!(h[0].header, "@@ -1,7 +1,7 @@");
    }

    #[test]
    fn codex_patch_parses_per_file() {
        let p = "*** Begin Patch\n*** Update File: src/a.rs\n@@ fn main\n-old\n+new\n ctx\n*** Add File: b.txt\n+hello\n*** End Patch";
        let f = parse_apply_patch(p);
        assert_eq!(f.len(), 2);
        assert_eq!(f[0].path, "src/a.rs");
        assert_eq!(f[0].hunks[0].lines.len(), 3);
        assert_eq!(f[1].hunks[0].lines[0].kind, DiffLineKind::Added);
    }
}
