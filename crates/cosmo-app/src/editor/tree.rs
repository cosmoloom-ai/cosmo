//! The code viewer's file tree (file explorer): folders first, then
//! files, in natural order; git status colours; right-click for New File,
//! New Folder, Find in Folder, Rename, Delete, Copy Path, Copy Relative
//! Path and Reveal in Explorer; drag an entry onto a folder to move it;
//! drop files from the OS to copy them in. Deleting moves to the trash;
//! only when there is none does it ask before deleting for good. Names are
//! typed in place (Enter commits, Escape cancels).

use crate::agents::code::{CodeViewer, Inline, InlineKind};
use crate::theme::pal;
use crate::ui::blocking;
use cosmo_core::files;
use gpui_kit::*;

/// An entry being dragged inside the tree.
#[derive(Clone)]
pub struct DraggedEntry {
    pub path: String,
}

/// What follows the pointer while dragging.
pub struct DragGhost(pub SharedString);

impl Render for DragGhost {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        div().px(px(8.)).py(px(4.)).rounded(px(6.)).bg(p.raised).shadow(p.pop_shadow()).text_size(px(12.)).text_color(p.fg).child(self.0.clone())
    }
}

fn parent_of(path: &str) -> String {
    path.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default()
}

impl CodeViewer {
    fn notice(&mut self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    /// Paths of the open file after `from` became `to` (a rename or move).
    fn follow_rename(&mut self, from: &str, to: &str) {
        let moved = |p: &str| -> Option<String> {
            if p == from {
                Some(to.to_string())
            } else {
                p.strip_prefix(&format!("{from}/")).map(|rest| format!("{to}/{rest}"))
            }
        };
        if let Some(p) = self.path.clone().and_then(|p| moved(&p)) {
            self.path = Some(p.clone());
            if let Some(d) = self.doc.as_mut() {
                d.path = p;
            }
        }
        if let Some((p, dir)) = self.picked.clone()
            && let Some(n) = moved(&p)
        {
            self.picked = Some((n, dir));
        }
    }

    pub(crate) fn start_inline(&mut self, kind: InlineKind, target: String, _window: &mut Window, cx: &mut Context<Self>) {
        let value = match kind {
            InlineKind::Rename => target.rsplit('/').next().unwrap_or(&target).to_string(),
            _ => String::new(),
        };
        if !matches!(kind, InlineKind::Rename) && !target.is_empty() {
            self.open_dirs.insert(target.clone());
        }
        self.inline_n += 1;
        self.inline = Some(Inline { kind, target, value, n: self.inline_n });
        self.menu = None;
        cx.notify();
    }

    /// The name typed in place (Enter): create or rename.
    pub(crate) fn commit_inline(&mut self, name: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(inline) = self.inline.take() else { return };
        let name = name.trim().to_string();
        if name.is_empty() {
            cx.notify();
            return;
        }
        let res = match inline.kind {
            InlineKind::NewFile => files::create_file(&self.root, &inline.target, &name).map(|p| (p, true)),
            InlineKind::NewFolder => files::create_dir(&self.root, &inline.target, &name).map(|p| (p, false)),
            InlineKind::Rename => files::rename(&self.root, &inline.target, &name).map(|p| {
                self.follow_rename(&inline.target, &p);
                (p, false)
            }),
        };
        match res {
            Ok((path, open)) => {
                self.load_lists(cx);
                if open {
                    self.open(path, false, cx);
                    let h = self.focus.clone();
                    window.focus(&h, cx);
                }
            }
            Err(e) => self.notice(e.to_string(), true, cx),
        }
        cx.notify();
    }

    fn delete_entry(&mut self, path: String, cx: &mut Context<Self>) {
        self.menu = None;
        let full = self.root.join(&path);
        let job = blocking(cx, move || files::trash(&full).map_err(|e| e.to_string()));
        cx.spawn(async move |this, cx| {
            let res = job.await;
            let _ = this.update(cx, |this, cx| {
                match res {
                    Some(Ok(())) => this.after_delete(&path, cx),
                    // No trash: ask before deleting for good.
                    Some(Err(_)) => this.confirm_delete = Some(path),
                    None => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn after_delete(&mut self, path: &str, cx: &mut Context<Self>) {
        let gone = |p: &str| p == path || p.starts_with(&format!("{path}/"));
        if self.path.as_deref().is_some_and(gone) {
            self.path = None;
            self.doc = None;
        }
        if self.picked.as_ref().is_some_and(|(p, _)| gone(p)) {
            self.picked = None;
        }
        self.load_lists(cx);
    }

    pub(crate) fn move_entry(&mut self, from: String, dir: String, cx: &mut Context<Self>) {
        match files::move_into(&self.root, &from, &dir) {
            Ok(to) if to != from => {
                self.follow_rename(&from, &to);
                if !dir.is_empty() {
                    self.open_dirs.insert(dir);
                }
                self.load_lists(cx);
            }
            Ok(_) => {}
            Err(e) => self.notice(e.to_string(), true, cx),
        }
        cx.notify();
    }

    pub(crate) fn import(&mut self, paths: &ExternalPaths, dir: String, cx: &mut Context<Self>) {
        let (root, list) = (self.root.clone(), paths.paths().to_vec());
        let job = blocking(cx, move || list.iter().map(|p| files::import(&root, p, &dir).map_err(|e| e.to_string())).collect::<Vec<_>>());
        cx.spawn(async move |this, cx| {
            if let Some(results) = job.await {
                let _ = this.update(cx, |this, cx| {
                    let errors: Vec<String> = results.iter().filter_map(|r| r.as_ref().err().cloned()).collect();
                    if let Some(e) = errors.first() {
                        this.notice(e.clone(), true, cx);
                    }
                    this.load_lists(cx);
                });
            }
        })
        .detach();
    }

    /// The folder new entries go in: the picked folder, the picked file's
    /// folder, or the root.
    pub(crate) fn target_dir(&self) -> String {
        match &self.picked {
            Some((p, true)) => p.clone(),
            Some((p, false)) => parent_of(p),
            None => String::new(),
        }
    }

    /// An item of the tree's right-click menu, on its entry (or the empty
    /// space: the root).
    pub(crate) fn tree_op(&mut self, op: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some((entry, _)) = self.menu.take() else { return };
        let dir = match &entry {
            Some((path, true)) => path.clone(),
            Some((path, false)) => parent_of(path),
            None => String::new(),
        };
        let path = entry.as_ref().map(|(p, _)| p.clone());
        match (op, path) {
            ("new_file", _) => self.start_inline(InlineKind::NewFile, dir, window, cx),
            ("new_folder", _) => self.start_inline(InlineKind::NewFolder, dir, window, cx),
            ("find", _) => self.find_in_files(Some(dir), window, cx),
            ("open", Some(p)) => self.open(p, false, cx),
            ("rename", Some(p)) => self.start_inline(InlineKind::Rename, p, window, cx),
            ("delete", Some(p)) => self.delete_entry(p, cx),
            ("copy_path", Some(p)) => self.copy_path(Some(&p), false, cx),
            ("copy_rel", Some(p)) => self.copy_path(Some(&p), true, cx),
            ("reveal", Some(p)) => crate::ui::system::reveal(&self.root.join(&p), cx),
            _ => {}
        }
        cx.notify();
    }

    /// The answer to "delete for good?" (when the trash could not take it).
    pub(crate) fn confirm_delete_done(&mut self, ok: bool, cx: &mut Context<Self>) {
        let Some(path) = self.confirm_delete.take() else { return };
        if ok {
            // Off the UI thread, like the trash: a large folder takes a while.
            let full = self.root.join(&path);
            let job = blocking(cx, move || files::delete_permanently(&full).map_err(|e| e.to_string()));
            cx.spawn(async move |this, cx| {
                if let Some(res) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        match res {
                            Ok(()) => this.after_delete(&path, cx),
                            Err(e) => this.notice(e, true, cx),
                        }
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        cx.notify();
    }
}

impl Inline {
    /// Its row in the tree.
    pub(crate) fn row(&self, depth: usize) -> crate::agents::code::TreeRow {
        crate::agents::code::TreeRow::Inline { depth, folder: matches!(self.kind, InlineKind::NewFolder), rename: matches!(self.kind, InlineKind::Rename), value: self.value.clone(), n: self.n }
    }
}
