//! Images for the next message and annotating them (native chat
//! §Composer). A pasted image waits above the message box as a thumbnail,
//! not as text in the draft, and goes with the message when it is sent
//! ([`Attachment`]); an image named in the draft (`@path`, from the
//! paperclip) shows there too. **Annotate** opens one over the chat, where
//! clicks place numbered pins and drags draw boxes, each with a note.
//! **Add to message** saves the marked image as a new PNG with the
//! session's files and puts it and the numbered notes into the draft in
//! place of the original ([`cosmo_core::session::annotate`]).

use super::AgentsView;
use crate::ui::*;
use cosmo_core::session::annotate::{self as an, Mark, Shape};
use gpui_kit::*;
use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;

/// An image waiting to go with a session's next message.
#[derive(Clone, Debug)]
pub(crate) struct Attachment {
    /// The image file (shown as a thumbnail).
    pub path: PathBuf,
    /// What the message gets for it: `@path`, and an annotated one's notes.
    pub text: String,
}

/// The message with the waiting images' references after the text.
pub(crate) fn with_attachments(text: &str, attachments: &[Attachment]) -> String {
    let refs: Vec<&str> = attachments.iter().map(|a| a.text.trim()).filter(|t| !t.is_empty()).collect();
    match (text.trim().is_empty(), refs.is_empty()) {
        (_, true) => text.to_string(),
        (true, false) => refs.join("\n"),
        (false, false) => format!("{}\n\n{}", text.trim_end(), refs.join("\n")),
    }
}

/// The image area of the annotation view (fit inside it).
pub(super) const AREA: (f32, f32) = (760., 460.);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tool {
    Pin,
    Box,
}

pub(crate) struct Annotation {
    /// The session whose next message the image is for.
    run: String,
    /// The path as the draft names it.
    source: String,
    /// The file it names (a relative name is under the session's folder).
    file: PathBuf,
    image: Arc<Image>,
    pub(super) size: (u32, u32),
    /// Each mark: its shape, its note, and the number its note field is
    /// known by in the script.
    pub(super) marks: Vec<(Shape, String, u64)>,
    next_mark: u64,
    pub(super) tool: Tool,
    /// A box being drawn: from, to (image pixels).
    drag: Option<((f32, f32), (f32, f32))>,
    /// Where the image is drawn (window pixels).
    bounds: Rc<Cell<Bounds<Pixels>>>,
    pub(super) saving: bool,
}

/// The marked image rasterized to PNG (the original is read from its folder).
fn render_png(source: &Path, size: (u32, u32), marks: &[Mark]) -> anyhow::Result<Vec<u8>> {
    let href = source.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let svg = an::svg(&href, size, marks);
    let mut opt = resvg::usvg::Options { resources_dir: source.parent().map(Path::to_path_buf), ..Default::default() };
    {
        let db = opt.fontdb_mut();
        for f in crate::fonts::FILES {
            db.load_font_data(f.to_vec());
        }
        db.load_system_fonts();
    }
    let tree = resvg::usvg::Tree::from_str(&svg, &opt)?;
    let mut pixmap = resvg::tiny_skia::Pixmap::new(size.0.max(1), size.1.max(1)).ok_or_else(|| anyhow::anyhow!("image too large"))?;
    resvg::render(&tree, resvg::tiny_skia::Transform::identity(), &mut pixmap.as_mut());
    Ok(pixmap.encode_png()?)
}

/// A pasted image as a file an agent can read: PNG, JPEG, GIF and WebP as
/// they are; anything else (a Windows screenshot arrives as a bitmap) as PNG.
fn pasted_image_file(dir: &Path, img: &Image) -> anyhow::Result<PathBuf> {
    let (bytes, ext) = match img.format {
        ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::Gif | ImageFormat::Webp => (img.bytes.clone(), img.format.extension()),
        _ => {
            let decoded = image::load_from_memory(&img.bytes)?;
            let mut out = std::io::Cursor::new(Vec::new());
            decoded.write_to(&mut out, image::ImageFormat::Png)?;
            (out.into_inner(), "png")
        }
    };
    let path = dir.join(format!("pasted-{}.{ext}", cosmo_core::session::new_uuid()));
    cosmo_core::store::write_atomic(&path, &bytes)?;
    Ok(path)
}

/// `@path` words for the draft, spaced from the text around the cursor.
fn mention_words(paths: &[PathBuf]) -> String {
    let words: Vec<String> = paths.iter().map(|p| format!("@{}", p.to_string_lossy())).collect();
    format!("{} ", words.join(" "))
}

impl AgentsView {
    /// Ctrl+V in the message box: copied files go in as `@path`, and an
    /// image alone is saved with the session's files and named the same way
    /// (then it shows as a chip and can be annotated). Text pastes as usual.
    /// Returns whether the paste was taken.
    pub(super) fn paste_into_composer(&mut self, item: &ClipboardItem, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let files = item.entries().iter().find_map(|e| match e {
            ClipboardEntry::ExternalPaths(p) if !p.paths().is_empty() => Some(p.paths().to_vec()),
            _ => None,
        });
        if let Some(paths) = files {
            self.insert_mentions(&paths, window, cx);
            return true;
        }
        if item.text().is_some() {
            return false;
        }
        let Some(img) = item.entries().iter().find_map(|e| match e {
            ClipboardEntry::Image(img) => Some(img.clone()),
            _ => None,
        }) else {
            return false;
        };
        let dir = self.state.read(cx).ws.as_ref().map(|w| w.store.runs_dir()).unwrap_or_else(std::env::temp_dir);
        let Some(run) = self.run(cx).map(|r| r.id) else { return false };
        let job = blocking(cx, move || pasted_image_file(&dir, &img));
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("stopped")));
            let _ = this.update_in(cx, |this, _window, cx| match res {
                // A thumbnail above the box; the path goes with the message.
                Ok(path) => {
                    let text = format!("@{}", path.to_string_lossy());
                    this.extras.attachments.entry(run).or_default().push(Attachment { path, text });
                    cx.notify();
                }
                Err(e) => this.state.update(cx, |s, _| s.toast(tf("chat.paste_image_failed", &[("error", &format!("{e:#}"))]), true)),
            });
        })
        .detach();
        true
    }

    fn insert_mentions(&mut self, paths: &[PathBuf], window: &mut Window, cx: &mut Context<Self>) {
        let mut text = mention_words(paths);
        let draft = self.composer.read(cx);
        let (value, cursor) = (draft.value(), draft.cursor());
        let before = value.get(..cursor).unwrap_or(&value);
        if !before.is_empty() && !before.ends_with(char::is_whitespace) {
            text.insert(0, ' ');
        }
        self.composer.update(cx, |s, cx| s.insert(text, window, cx));
        cx.notify();
    }

    /// The images for the next message: the pasted ones (they can be
    /// removed) and those the draft names, each once.
    pub(super) fn waiting_images(&self, run: &str, cx: &App) -> Vec<(PathBuf, bool)> {
        let draft = self.composer.read(cx).value().to_string();
        let pasted: Vec<PathBuf> = self.extras.attachments.get(run).map(|a| a.iter().map(|a| a.path.clone()).collect()).unwrap_or_default();
        let named: Vec<PathBuf> = an::draft_images(&draft).into_iter().map(PathBuf::from).filter(|p| !pasted.contains(p)).collect();
        pasted.into_iter().map(|p| (p, true)).chain(named.into_iter().map(|p| (p, false))).collect()
    }

    /// The file an image the draft names is: a relative name (`@shot.png`)
    /// is under the session's folder, where the agent reads it.
    pub(super) fn image_file(&self, path: &Path, cx: &App) -> PathBuf {
        if path.is_absolute() {
            return path.to_path_buf();
        }
        self.run(cx).map(|r| r.cwd.join(path)).unwrap_or_else(|| path.to_path_buf())
    }

    /// Open the annotation view on an image, read off the UI thread (a
    /// screenshot is megabytes).
    pub(super) fn open_annotation(&mut self, path: String, cx: &mut Context<Self>) {
        let Some(run) = self.run(cx).map(|r| r.id) else { return };
        let file = self.image_file(Path::new(&path), cx);
        let (read_file, name) = (file.clone(), path.clone());
        let job = blocking(cx, move || {
            let bytes = std::fs::read(&read_file).ok()?;
            let size = crate::editor::viewers::image_size(&bytes)?;
            let format = crate::editor::viewers::image_format(&name)?;
            Some((bytes, size, format))
        });
        cx.spawn(async move |this, cx| {
            let loaded = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                // Another session is shown now: its composer is not this image's.
                if this.shown_run.as_deref() != Some(run.as_str()) {
                    return;
                }
                match loaded {
                    Some((bytes, size, format)) => {
                        let image = Arc::new(Image::from_bytes(format, bytes));
                        this.extras.annotate = Some(Annotation { run, source: path, file, image, size, marks: vec![], next_mark: 0, tool: Tool::Pin, drag: None, bounds: Rc::new(Cell::new(Bounds::default())), saving: false });
                    }
                    None => this.state.update(cx, |s, _| s.toast(t("chat.annotate_unreadable"), true)),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Image pixels under a window point.
    fn image_point(a: &Annotation, at: Point<Pixels>) -> (f32, f32) {
        let b = a.bounds.get();
        let scale = (f32::from(b.size.width) / a.size.0.max(1) as f32).max(0.0001);
        let x = (f32::from(at.x - b.origin.x) / scale).clamp(0., a.size.0 as f32);
        let y = (f32::from(at.y - b.origin.y) / scale).clamp(0., a.size.1 as f32);
        (x, y)
    }

    fn add_mark(&mut self, shape: Shape, cx: &mut Context<Self>) {
        if let Some(a) = self.extras.annotate.as_mut() {
            a.next_mark += 1;
            a.marks.push((shape, String::new(), a.next_mark));
        }
        cx.notify();
    }

    pub(super) fn annotation_tool(&mut self, boxed: bool, cx: &mut Context<Self>) {
        if let Some(a) = self.extras.annotate.as_mut() {
            a.tool = if boxed { Tool::Box } else { Tool::Pin };
        }
        cx.notify();
    }

    /// A mark's note, as typed.
    pub(super) fn annotation_note(&mut self, id: u64, text: String) {
        if let Some(m) = self.extras.annotate.as_mut().and_then(|a| a.marks.iter_mut().find(|m| m.2 == id)) {
            m.1 = text;
        }
    }

    pub(super) fn annotation_remove(&mut self, id: u64, cx: &mut Context<Self>) {
        if let Some(a) = self.extras.annotate.as_mut() {
            a.marks.retain(|m| m.2 != id);
        }
        cx.notify();
    }

    pub(super) fn finish_annotation(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(a) = self.extras.annotate.as_mut().filter(|a| !a.saving) else { return };
        if a.marks.is_empty() {
            self.extras.annotate = None;
            cx.notify();
            return;
        }
        a.saving = true;
        let marks: Vec<Mark> = a.marks.iter().map(|(shape, note, _)| Mark { shape: *shape, note: note.clone() }).collect();
        let (source, size) = (a.file.clone(), a.size);
        let (original, run) = (a.source.clone(), a.run.clone());
        let dir = self.state.read(cx).ws.as_ref().map(|w| w.store.runs_dir()).unwrap_or_else(std::env::temp_dir);
        let job = blocking(cx, move || -> anyhow::Result<(PathBuf, String)> {
            let png = render_png(&source, size, &marks)?;
            let out = dir.join(format!("annotated-{}.png", cosmo_core::session::new_uuid()));
            cosmo_core::store::write_atomic(&out, &png)?;
            Ok((out.clone(), an::draft_text(&out, &marks)))
        });
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("stopped")));
            let _ = this.update_in(cx, |this, window, cx| {
                // The session the image was opened for, even when another
                // is shown now (its draft is then kept aside, see `drafts`).
                let here = this.shown_run.as_deref() == Some(run.as_str());
                let mine = this.extras.annotate.as_ref().is_some_and(|a| a.saving && a.run == run);
                match res {
                    Ok((out, text)) => {
                        let pasted = this.extras.attachments.get_mut(&run).and_then(|list| list.iter_mut().find(|a| a.path == Path::new(&original)));
                        match pasted {
                            Some(a) => *a = Attachment { path: out, text },
                            None if here => {
                                let draft = this.composer.read(cx).value().to_string();
                                this.set_composer(an::replace_in_draft(&draft, &original, &text), window, cx);
                            }
                            None => {
                                if let Some(draft) = this.drafts.get_mut(&run) {
                                    *draft = an::replace_in_draft(draft, &original, &text);
                                }
                            }
                        }
                        if mine {
                            this.extras.annotate = None;
                        }
                        if here {
                            let focus = this.composer.read(cx).focus_handle(cx);
                            window.focus(&focus, cx);
                        }
                    }
                    Err(e) => {
                        if mine && let Some(a) = this.extras.annotate.as_mut() {
                            a.saving = false;
                        }
                        this.state.update(cx, |s, _| s.toast(format!("{e:#}"), true));
                    }
                }
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// The picture being annotated (the `annotate_canvas` native): fit into
    /// the view's area, its pins and boxes, a box being drawn; a click
    /// places a pin, a drag draws a box (with the tool chosen).
    pub(super) fn annotate_canvas(&self, cx: &mut Context<Self>) -> AnyElement {
        let Some(a) = self.extras.annotate.as_ref() else { return div().into_any_element() };
        let (w, h) = (a.size.0.max(1) as f32, a.size.1.max(1) as f32);
        let fit = (AREA.0 / w).min(AREA.1 / h).min(1.);
        let (dw, dh) = (w * fit, h * fit);
        // At most that size; narrower in a narrow window (the dialog fits
        // the window): the marks scale with the width the image was drawn at.
        let drawn = f32::from(a.bounds.get().size.width);
        let s = if drawn > 1. { (drawn / w).min(fit) } else { fit };
        let red = crate::theme::hex(0xff3b30);
        let white = crate::theme::hex(0xffffff);
        let badge = |n: usize, x: f32, y: f32| {
            div()
                .absolute()
                .left(px(x - 11.))
                .top(px(y - 11.))
                .size(px(22.))
                .rounded_full()
                .bg(red)
                .border_2()
                .border_color(white)
                .flex()
                .items_center()
                .justify_center()
                .text_size(px(11.))
                .font_weight(FontWeight::BOLD)
                .text_color(white)
                .child(n.to_string())
        };
        let mut marks: Vec<AnyElement> = Vec::new();
        for (i, (shape, _, _)) in a.marks.iter().enumerate() {
            match *shape {
                Shape::Pin { x, y } => marks.push(badge(i + 1, x * s, y * s).into_any_element()),
                Shape::Box { x, y, w: bw, h: bh } => {
                    marks.push(div().absolute().left(px(x * s)).top(px(y * s)).w(px(bw * s)).h(px(bh * s)).border_2().border_color(red).rounded(px(2.)).into_any_element());
                    marks.push(badge(i + 1, x * s, y * s).into_any_element());
                }
            }
        }
        if let Some((from, to)) = a.drag
            && let Shape::Box { x, y, w: bw, h: bh } = an::box_between(from, to)
        {
            marks.push(div().absolute().left(px(x * s)).top(px(y * s)).w(px(bw * s)).h(px(bh * s)).border_2().border_color(red).into_any_element());
        }
        let cell = a.bounds.clone();
        let tracker = canvas(
            move |bounds, window, _| {
                // A new size draws the marks again at its scale.
                if cell.get().size != bounds.size {
                    window.refresh();
                }
                cell.set(bounds);
                bounds
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0();
        div()
            .id("annotate-image")
            .relative()
            .w_full()
            .max_w(px(dw))
            .max_h(px(dh))
            .aspect_ratio(w / h)
            .cursor_crosshair()
            .child(img(a.image.clone()).size_full())
            .child(tracker)
            .children(marks)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, ev: &MouseDownEvent, _, cx| {
                    let Some(a) = this.extras.annotate.as_mut() else { return };
                    let at = Self::image_point(a, ev.position);
                    match a.tool {
                        Tool::Pin => this.add_mark(Shape::Pin { x: at.0, y: at.1 }, cx),
                        Tool::Box => {
                            a.drag = Some((at, at));
                            cx.notify();
                        }
                    }
                }),
            )
            .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, _, cx| {
                if let Some(a) = this.extras.annotate.as_mut()
                    && a.drag.is_some()
                {
                    let at = Self::image_point(a, ev.position);
                    if let Some((_, to)) = a.drag.as_mut() {
                        *to = at;
                    }
                    cx.notify();
                }
            }))
            .on_mouse_up(MouseButton::Left, cx.listener(|this, _, _, cx| this.end_box(cx)))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|this, _, _, cx| this.end_box(cx)))
            .into_any_element()
    }

    fn end_box(&mut self, cx: &mut Context<Self>) {
        let Some(a) = self.extras.annotate.as_mut() else { return };
        let Some((from, to)) = a.drag.take() else { return };
        let shape = an::box_between(from, to);
        // A click with the box tool is too small to be a box.
        if let Shape::Box { w, h, .. } = shape
            && w > 4.
            && h > 4.
        {
            self.add_mark(shape, cx);
        }
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::{Attachment, mention_words, pasted_image_file, with_attachments};
    use gpui_kit::{Image, ImageFormat};
    use std::path::PathBuf;

    /// Pasted images go after the message's text; alone, they are the message.
    #[test]
    fn waiting_images_follow_the_text() {
        let a = |p: &str, t: &str| Attachment { path: PathBuf::from(p), text: t.to_string() };
        let list = [a("/r/pasted-1.png", "@/r/pasted-1.png"), a("/r/annotated-2.png", "@/r/annotated-2.png\n1. (pin) this button")];
        assert_eq!(with_attachments("Fix this", &list), "Fix this\n\n@/r/pasted-1.png\n@/r/annotated-2.png\n1. (pin) this button");
        assert_eq!(with_attachments("  ", &list[..1]), "@/r/pasted-1.png");
        assert_eq!(with_attachments("Only text", &[]), "Only text");
    }

    /// A fresh empty folder under the system temp folder.
    fn scratch() -> PathBuf {
        let d = std::env::temp_dir().join(cosmo_core::model::new_id("paste-test"));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn bmp(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_pixel(w, h, image::Rgb([200, 30, 30]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Bmp).unwrap();
        out.into_inner()
    }

    #[test]
    fn a_pasted_bitmap_is_saved_as_png() {
        let dir = scratch();
        let path = pasted_image_file(&dir, &Image::from_bytes(ImageFormat::Bmp, bmp(3, 2))).unwrap();
        assert_eq!(path.extension().unwrap(), "png");
        assert!(path.file_name().unwrap().to_string_lossy().starts_with("pasted-"));
        let back = image::load_from_memory(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!((back.width(), back.height()), (3, 2));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_pasted_png_is_kept_as_it_is() {
        let dir = scratch();
        let bytes = b"\x89PNG\r\n\x1a\nnot decoded".to_vec();
        let path = pasted_image_file(&dir, &Image::from_bytes(ImageFormat::Png, bytes.clone())).unwrap();
        assert_eq!(path.extension().unwrap(), "png");
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unreadable_bitmap_is_an_error_not_a_file() {
        let dir = scratch();
        assert!(pasted_image_file(&dir, &Image::from_bytes(ImageFormat::Bmp, b"junk".to_vec())).is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pasted_files_become_mentions_the_image_strip_finds() {
        let text = mention_words(&[PathBuf::from("/tmp/a.png"), PathBuf::from("/tmp/notes.txt")]);
        assert_eq!(text, "@/tmp/a.png @/tmp/notes.txt ");
        assert_eq!(cosmo_core::session::annotate::draft_images(&text), vec!["/tmp/a.png".to_string()]);
    }
}
