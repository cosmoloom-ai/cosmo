//! The code viewer's file tree (file explorer): folders first, then
//! files, in natural order; git status colours; right-click for New File,
//! New Folder, Find in Folder, Rename, Delete, Copy Path, Copy Relative
//! Path and Reveal in Explorer; drag an entry onto a folder to move it;
//! drop files from the OS to copy them in. Deleting moves to the trash;
//! only when there is none does it ask before deleting for good. Names are
//! typed in place (Enter commits, Escape cancels).

use crate::agents::changes::{status_color, status_letter};
use crate::agents::code::{CodeViewer, Dir, Inline, InlineKind, reveal_key};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::files;
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputEvent, InputState};
use gpui_kit::*;

/// An entry being dragged inside the tree.
#[derive(Clone)]
pub struct DraggedEntry {
    pub path: String,
}

/// What follows the pointer while dragging.
pub struct DragGhost(SharedString);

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

    pub(crate) fn start_inline(&mut self, kind: InlineKind, target: String, window: &mut Window, cx: &mut Context<Self>) {
        let value = match kind {
            InlineKind::Rename => target.rsplit('/').next().unwrap_or(&target).to_string(),
            _ => String::new(),
        };
        if !matches!(kind, InlineKind::Rename) && !target.is_empty() {
            self.open_dirs.insert(target.clone());
        }
        let input = cx.new(|cx| InputState::new(window, cx).default_value(value));
        let sub = cx.subscribe_in(&input, window, |this, _, ev: &InputEvent, window, cx| match ev {
            InputEvent::PressEnter { .. } => this.commit_inline(window, cx),
            InputEvent::Blur => {
                this.inline = None;
                cx.notify();
            }
            _ => {}
        });
        let h = input.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        self.inline = Some(Inline { kind, target, input, _sub: sub });
        self.menu = None;
        cx.notify();
    }

    fn commit_inline(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(inline) = self.inline.take() else { return };
        let name = inline.input.read(cx).value().trim().to_string();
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

    fn move_entry(&mut self, from: String, dir: String, cx: &mut Context<Self>) {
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

    fn import(&mut self, paths: &ExternalPaths, dir: String, cx: &mut Context<Self>) {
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

    // ---- views ----------------------------------------------------------------------------

    pub(crate) fn side(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let current = self.path.clone();
        let mut list = col().p(px(8.)).pt(px(2.)).gap(px(1.));
        let mut rows = Vec::new();
        if let Some(inline) = &self.inline
            && !matches!(inline.kind, InlineKind::Rename)
            && inline.target.is_empty()
        {
            rows.push(self.inline_row(0, window, cx));
        }
        let tree = std::mem::take(&mut self.tree);
        self.tree_rows(&tree, "", 0, &current, &mut rows, window, cx);
        self.tree = tree;
        list = list.children(rows);
        let toolbar = row()
            .h(px(36.))
            .flex_none()
            .pl(px(16.))
            .pr(px(6.))
            .gap(px(2.))
            .child(div().flex_1().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg2).child(t("code.files")))
            .child(icon_button_sized("ft-new-file", IconName::FilePlus, t("code.new_file"), 24., 14., cx).on_click(cx.listener(|this, _, w, cx| {
                let dir = this.target_dir();
                this.start_inline(InlineKind::NewFile, dir, w, cx);
            })))
            .child(icon_button_sized("ft-new-folder", IconName::FolderPlus, t("code.new_folder"), 24., 14., cx).on_click(cx.listener(|this, _, w, cx| {
                let dir = this.target_dir();
                this.start_inline(InlineKind::NewFolder, dir, w, cx);
            })))
            .child(icon_button_sized("ft-search", IconName::Search, t("code.search_files"), 24., 14., cx).on_click(cx.listener(|this, _, w, cx| {
                let scope = this.picked.as_ref().filter(|(_, d)| *d).map(|(p, _)| p.clone());
                this.find_in_files(scope, w, cx);
            })))
            .child(icon_button_sized("ft-refresh", IconName::RefreshCw, t("common.refresh"), 24., 14., cx).on_click(cx.listener(|this, _, _, cx| this.load_lists(cx))))
            .child(icon_button_sized("ft-collapse", IconName::ChevronsUpDown, t("code.collapse_all"), 24., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                this.open_dirs.clear();
                cx.notify();
            })));
        div()
            .id("cv-side")
            .w(px(240.))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .border_r_1()
            .border_color(p.sheet_line)
            .child(toolbar)
            .child(
                div()
                    .id("cv-tree")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(|this, ev: &MouseDownEvent, _, cx| {
                            this.menu = Some((None, ev.position));
                            cx.notify();
                        }),
                    )
                    .drag_over::<DraggedEntry>(move |s, _, _, _| s.bg(p.hover))
                    .drag_over::<ExternalPaths>(move |s, _, _, _| s.bg(p.hover))
                    .on_drop(cx.listener(|this, d: &DraggedEntry, _, cx| this.move_entry(d.path.clone(), String::new(), cx)))
                    .on_drop(cx.listener(|this, paths: &ExternalPaths, _, cx| this.import(paths, String::new(), cx)))
                    .child(list),
            )
            .into_any_element()
    }

    /// The folder new entries go in: the picked folder, the picked file's
    /// folder, or the root.
    fn target_dir(&self) -> String {
        match &self.picked {
            Some((p, true)) => p.clone(),
            Some((p, false)) => parent_of(p),
            None => String::new(),
        }
    }

    fn inline_row(&self, depth: usize, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(inline) = &self.inline else { return div().into_any_element() };
        let focused = inline.input.read(cx).focus_handle(cx).is_focused(window);
        let lead = match inline.kind {
            InlineKind::NewFolder => IconName::Folder,
            _ => IconName::File,
        };
        row()
            .h(px(28.))
            .pl(px(8. + depth as f32 * 16. + if matches!(inline.kind, InlineKind::NewFolder) { 18. } else { 24. }))
            .pr(px(4.))
            .gap(px(6.))
            .when(matches!(inline.kind, InlineKind::NewFolder), |d| d.child(ico(lead, 14., p.fg4)))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .rounded(px(4.))
                    .bg(if p.dark { p.bg_sunk } else { p.sheet })
                    .shadow(if focused { p.focus_ring() } else { p.ring(p.line_strong) })
                    .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                        if ev.keystroke.key == "escape" {
                            this.inline = None;
                            cx.notify();
                            cx.stop_propagation();
                        }
                    }))
                    .child(Input::new(&inline.input).appearance(false).xsmall()),
            )
            .into_any_element()
    }

    #[allow(clippy::too_many_arguments)]
    fn tree_rows(&mut self, dir: &Dir, prefix: &str, depth: usize, current: &Option<String>, out: &mut Vec<AnyElement>, window: &mut Window, cx: &mut Context<Self>) {
        let p = pal(cx);
        let indent = 8. + depth as f32 * 16.;
        let renaming = self.inline.as_ref().filter(|i| matches!(i.kind, InlineKind::Rename)).map(|i| i.target.clone());
        for (name, sub) in &dir.dirs {
            let full = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let open = self.open_dirs.contains(&full);
            if renaming.as_deref() == Some(full.as_str()) {
                out.push(self.inline_row(depth, window, cx));
            } else {
                let picked = self.picked.as_ref().is_some_and(|(p, d)| *d && *p == full);
                let (key, k2, k3, k4, k5) = (full.clone(), full.clone(), full.clone(), full.clone(), full.clone());
                let label: SharedString = name.clone().into();
                out.push(
                    div()
                        .id(SharedString::from(format!("cv-d-{full}")))
                        .h(px(28.))
                        .pl(px(indent))
                        .pr(px(8.))
                        .flex()
                        .flex_row()
                        .items_center()
                        .gap(px(6.))
                        .rounded(px(6.))
                        .cursor_pointer()
                        .text_size(px(13.))
                        .text_color(p.fg2)
                        .whitespace_nowrap()
                        .when(picked, |d| d.bg(p.hover))
                        .hover(|s| s.bg(p.hover))
                        .child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 12., p.fg4))
                        .child(ico(if open { IconName::FolderOpen } else { IconName::Folder }, 14., p.fg4))
                        .child(div().truncate().child(name.clone()))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.open_dirs.remove(&key) {
                                this.open_dirs.insert(key.clone());
                            }
                            this.picked = Some((key.clone(), true));
                            cx.notify();
                        }))
                        .on_mouse_down(
                            MouseButton::Right,
                            cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                                this.picked = Some((k2.clone(), true));
                                this.menu = Some((Some((k2.clone(), true)), ev.position));
                                cx.stop_propagation();
                                cx.notify();
                            }),
                        )
                        .on_drag(DraggedEntry { path: k3 }, move |_, _, _, cx| cx.new(|_| DragGhost(label.clone())))
                        .drag_over::<DraggedEntry>(move |s, _, _, _| s.bg(p.accent_soft))
                        .drag_over::<ExternalPaths>(move |s, _, _, _| s.bg(p.accent_soft))
                        .on_drop(cx.listener(move |this, d: &DraggedEntry, _, cx| {
                            cx.stop_propagation();
                            this.move_entry(d.path.clone(), k4.clone(), cx);
                        }))
                        .on_drop(cx.listener(move |this, paths: &ExternalPaths, _, cx| {
                            cx.stop_propagation();
                            this.import(paths, k5.clone(), cx);
                        }))
                        .into_any_element(),
                );
            }
            if open {
                if let Some(inline) = &self.inline
                    && !matches!(inline.kind, InlineKind::Rename)
                    && inline.target == full
                {
                    out.push(self.inline_row(depth + 1, window, cx));
                }
                self.tree_rows(sub, &full, depth + 1, current, out, window, cx);
            }
        }
        for f in &dir.files {
            if renaming.as_deref() == Some(f.as_str()) {
                out.push(self.inline_row(depth, window, cx));
                continue;
            }
            let sel = current.as_deref() == Some(f.as_str());
            let name = f.rsplit('/').next().unwrap_or(f).to_string();
            let path = f.clone();
            let (k2, k3) = (f.clone(), f.clone());
            let parent = parent_of(f);
            let (pa, pb) = (parent.clone(), parent);
            let label: SharedString = name.clone().into();
            let status = self.changed.iter().find(|c| &c.change.path == f).map(|c| status_letter(&c.change));
            out.push(
                div()
                    .id(SharedString::from(format!("cv-f-{f}")))
                    .h(px(28.))
                    .pl(px(indent + 24.))
                    .pr(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .rounded(px(6.))
                    .cursor_pointer()
                    .text_size(px(13.))
                    .whitespace_nowrap()
                    .when(sel, |d| d.bg(p.sel).text_color(p.accent_text))
                    .when(!sel, |d| d.text_color(status.map_or(p.fg2, |l| status_color(l, cx))).hover(|s| s.bg(p.hover)))
                    .child(div().flex_1().min_w_0().truncate().child(name))
                    .children(status.map(|l| div().flex_none().pl(px(6.)).font_family(crate::fonts::MONO).text_size(px(11.)).font_weight(FontWeight::SEMIBOLD).text_color(status_color(l, cx)).child(l.to_string())))
                    .on_click(cx.listener(move |this, _, _, cx| this.open(path.clone(), false, cx)))
                    .on_mouse_down(
                        MouseButton::Right,
                        cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                            this.picked = Some((k2.clone(), false));
                            this.menu = Some((Some((k2.clone(), false)), ev.position));
                            cx.stop_propagation();
                            cx.notify();
                        }),
                    )
                    .on_drag(DraggedEntry { path: k3 }, move |_, _, _, cx| cx.new(|_| DragGhost(label.clone())))
                    .on_drop(cx.listener(move |this, d: &DraggedEntry, _, cx| {
                        cx.stop_propagation();
                        this.move_entry(d.path.clone(), pa.clone(), cx);
                    }))
                    .on_drop(cx.listener(move |this, paths: &ExternalPaths, _, cx| {
                        cx.stop_propagation();
                        this.import(paths, pb.clone(), cx);
                    }))
                    .into_any_element(),
            );
        }
    }

    /// The right-click menu of the tree (an entry, or the empty space).
    pub(crate) fn tree_menu(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (entry, pos) = self.menu.clone()?;
        let p = pal(cx);
        let mut items = Vec::new();
        let lead = |n: IconName| Some(ico(n, 14., p.fg3).into_any_element());
        let dir = match &entry {
            Some((path, true)) => path.clone(),
            Some((path, false)) => parent_of(path),
            None => String::new(),
        };
        if entry.as_ref().is_none_or(|(_, d)| *d) {
            let (d1, d2) = (dir.clone(), dir.clone());
            items.push(menu_row("tm-new-file", lead(IconName::FilePlus), t("code.new_file"), None, false, cx).on_click(cx.listener(move |this, _, w, cx| this.start_inline(InlineKind::NewFile, d1.clone(), w, cx))).into_any_element());
            items.push(menu_row("tm-new-folder", lead(IconName::FolderPlus), t("code.new_folder"), None, false, cx).on_click(cx.listener(move |this, _, w, cx| this.start_inline(InlineKind::NewFolder, d2.clone(), w, cx))).into_any_element());
            let d3 = dir.clone();
            items.push(
                menu_row("tm-find", lead(IconName::FolderSearch), t("code.find_in_folder"), Some(kbd(if cfg!(target_os = "macos") { "Cmd Shift F" } else { "Ctrl Shift F" }, cx).into_any_element()), false, cx)
                    .on_click(cx.listener(move |this, _, w, cx| {
                        this.menu = None;
                        this.find_in_files(Some(d3.clone()), w, cx);
                    }))
                    .into_any_element(),
            );
        }
        if let Some((path, is_dir)) = entry.clone() {
            if !is_dir {
                let p1 = path.clone();
                items.push(menu_row("tm-open", lead(IconName::FileText), t("code.open"), None, false, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.menu = None;
                    this.open(p1.clone(), false, cx);
                })).into_any_element());
            }
            if !items.is_empty() {
                items.push(menu_sep(cx));
            }
            let (p2, p3) = (path.clone(), path.clone());
            items.push(menu_row("tm-rename", lead(IconName::Pencil), t("code.rename"), None, false, cx).on_click(cx.listener(move |this, _, w, cx| this.start_inline(InlineKind::Rename, p2.clone(), w, cx))).into_any_element());
            items.push(menu_row("tm-delete", lead(IconName::Trash), t("common.delete"), None, false, cx).on_click(cx.listener(move |this, _, _, cx| this.delete_entry(p3.clone(), cx))).into_any_element());
            items.push(menu_sep(cx));
            let (p4, p5, p6) = (path.clone(), path.clone(), path.clone());
            items.push(menu_row("tm-copy-path", lead(IconName::Copy), t("code.copy_path"), None, false, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.menu = None;
                this.copy_path(Some(&p4), false, cx);
                cx.notify();
            })).into_any_element());
            items.push(
                menu_row("tm-copy-rel", lead(IconName::Copy), t("code.copy_relative_path"), Some(kbd(if cfg!(target_os = "macos") { "Cmd Alt Shift C" } else { "Ctrl Alt Shift C" }, cx).into_any_element()), false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.menu = None;
                        this.copy_path(Some(&p5), true, cx);
                        cx.notify();
                    }))
                    .into_any_element(),
            );
            items.push(menu_row("tm-reveal", lead(IconName::FolderOpen), t(reveal_key()), None, false, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.menu = None;
                crate::ui::system::reveal(&this.root.join(&p6), cx);
                cx.notify();
            })).into_any_element());
        }
        Some(
            menu_at(
                pos,
                items,
                220.,
                cx.listener(|this, _, _, cx| {
                    this.menu = None;
                    cx.notify();
                }),
                cx,
            )
            .into_any_element(),
        )
    }

    /// Deleting for good, when the trash could not take it.
    pub(crate) fn delete_dialog(&self, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let path = self.confirm_delete.clone()?;
        let name = path.rsplit('/').next().unwrap_or(&path).to_string();
        Some(
            confirm_dialog(
                Confirm { title: tf("code.delete_title", &[("name", &name)]), body: t("code.delete_body"), action: t("code.delete_forever"), danger: true },
                cx.listener(|this, _, _, cx| {
                    this.confirm_delete = None;
                    cx.notify();
                }),
                cx.listener(move |this, _, _, cx| {
                    this.confirm_delete = None;
                    match files::delete_permanently(&this.root.join(&path)) {
                        Ok(()) => this.after_delete(&path, cx),
                        Err(e) => this.notice(e.to_string(), true, cx),
                    }
                    cx.notify();
                }),
                window,
                cx,
            )
            .into_any_element(),
        )
    }
}
