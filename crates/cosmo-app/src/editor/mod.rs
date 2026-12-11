//! The Code place's editor and file tools: the editable code
//! editor (`agents::code`), Quick Open (Ctrl+P), Search in files
//! (Ctrl+Shift+F, Find in Folder), file viewers (Markdown preview, images,
//! CSV/TSV with cell editing, Mermaid, Jupyter notebooks, PDF text) and the
//! syntax colours bridged into GPUI Component's editor.

pub mod csv_doc;
pub mod highlighter;
pub mod kernel;
pub mod md_slash;
pub mod mermaid;
pub mod notebook;
pub mod notebook_view;
pub mod pdf;
pub mod quick_open;
pub mod search;
pub mod tree;
pub mod viewers;

use gpui_kit::*;

/// The key context of the code viewer.
pub const CONTEXT: &str = "CodeViewer";

actions!(
    cosmo_editor,
    [
        // Quick Open (Cmd/Ctrl+P).
        QuickOpen,
        // Search in files (Cmd/Ctrl+Shift+F; Find in Folder with a
        // folder selected in the tree).
        FindInFiles,
        // Word wrap (Alt+Z, as in VS Code).
        ToggleWordWrap,
        // Save now (autosave does it too; a manual save also formats).
        SaveFile,
        // The editor's right-click menu.
        SendSelection,
        CopyPath,
        CopyRelativePath,
        RevealFile,
        // Markdown: preview / source (Ctrl+Shift+M).
        ToggleMarkdownPreview,
    ]
);

/// The defaults of the code viewer's keys (`keymap`'s editor rows; a
/// remapped one is switched off and rebound by `keymap::bind_all`). Quick
/// Open and Find in Files are bound here with their current chords.
pub fn bind_keys(cx: &mut App) {
    let c = Some(CONTEXT);
    // Inside an agent terminal Ctrl+P is the agent's (history): `bind_own`
    // leaves it there.
    crate::keymap::bind_own(cx, "editor.quickOpen", &[]);
    // Inside the editor Cmd+Shift+F would be Replace: it is kept for the
    // worktree find.
    crate::keymap::bind_own(cx, "editor.findInFiles", if cfg!(target_os = "macos") { &["CodeViewer > Input"] } else { &[] });
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-s", SaveFile, c),
            KeyBinding::new("cmd-alt-shift-c", CopyRelativePath, c),
            KeyBinding::new("cmd-shift-m", ToggleMarkdownPreview, c),
        ]);
    } else {
        cx.bind_keys([
            KeyBinding::new("ctrl-s", SaveFile, c),
            KeyBinding::new("ctrl-alt-shift-c", CopyRelativePath, c),
            KeyBinding::new("ctrl-shift-m", ToggleMarkdownPreview, c),
        ]);
    }
    cx.bind_keys([KeyBinding::new("alt-z", ToggleWordWrap, c)]);
    notebook_view::bind_keys(cx);
}

/// Kind of document a path opens as (by extension).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DocKind {
    Text,
    Markdown,
    Image,
    Csv,
    Mermaid,
    Notebook,
    Pdf,
}

pub fn doc_kind(path: &str) -> DocKind {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    match ext.as_str() {
        "md" | "markdown" | "mdx" => DocKind::Markdown,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "ico" | "tif" | "tiff" => DocKind::Image,
        "csv" | "tsv" => DocKind::Csv,
        "mmd" | "mermaid" => DocKind::Mermaid,
        "ipynb" => DocKind::Notebook,
        "pdf" => DocKind::Pdf,
        _ => DocKind::Text,
    }
}

#[cfg(test)]
mod tests {
    use super::{DocKind, doc_kind};

    #[test]
    fn documents_open_by_extension() {
        assert_eq!(doc_kind("README.md"), DocKind::Markdown);
        assert_eq!(doc_kind("a/b.PNG"), DocKind::Image);
        assert_eq!(doc_kind("x.tsv"), DocKind::Csv);
        assert_eq!(doc_kind("flow.mmd"), DocKind::Mermaid);
        assert_eq!(doc_kind("a.ipynb"), DocKind::Notebook);
        assert_eq!(doc_kind("Paper.PDF"), DocKind::Pdf);
        assert_eq!(doc_kind("Makefile"), DocKind::Text);
    }
}
