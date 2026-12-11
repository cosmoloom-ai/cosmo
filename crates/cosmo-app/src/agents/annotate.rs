//! Images for the next message and annotating them (native chat
//! §Composer). A pasted image waits above the message box as a thumbnail,
//! not as text in the draft, and goes with the message when it is sent
//! ([`Attachment`]); an image named in the draft (`@path`, from the
//! paperclip) shows there too. **Annotate** opens one over the chat, where
//! clicks place numbered pins and drags draw boxes, each with a note.
//! **Add to message** saves the marked image as a new PNG with the
//! session's files and puts it and the numbered notes into the draft in
//! place of the original ([`cosmo_core::session::annotate`]).

use gpui_kit::component::scroll::ScrollableElement as _;
use super::AgentsView;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::session::annotate::{self as an, Mark, Shape};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputState};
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
const AREA: (f32, f32) = (760., 460.);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tool {
    Pin,
    Box,
}

pub(crate) struct Annotation {
    /// The path as the draft names it.
    source: String,
    image: Arc<Image>,
    size: (u32, u32),
    marks: Vec<(Shape, Entity<InputState>)>,
    tool: Tool,
    /// A box being drawn: from, to (image pixels).
    drag: Option<((f32, f32), (f32, f32))>,
    /// Where the image is drawn (window pixels).
    bounds: Rc<Cell<Bounds<Pixels>>>,
    saving: bool,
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

    /// The images for the next message above the box: the pasted ones
    /// (Annotate, Remove) and those the draft names (Annotate), each as a
    /// small picture of itself.
    pub(super) fn image_strip(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let draft = self.composer.read(cx).value().to_string();
        let run = self.run(cx).map(|r| r.id);
        let pasted: Vec<PathBuf> = run.as_ref().and_then(|r| self.extras.attachments.get(r)).map(|a| a.iter().map(|a| a.path.clone()).collect()).unwrap_or_default();
        let named: Vec<PathBuf> = an::draft_images(&draft).into_iter().map(PathBuf::from).filter(|p| !pasted.contains(p)).collect();
        if pasted.is_empty() && named.is_empty() {
            return None;
        }
        let p = pal(cx);
        // Pictures grow with the chat's text size (40 px at the default 13).
        let thumb = (40. * self.chat_text(cx) / 13.).round();
        let chip = |i: usize, path: PathBuf, removable: bool, cx: &mut Context<Self>| {
            let open = path.to_string_lossy().to_string();
            let gone = path.clone();
            row()
                .id(("image-chip", i))
                .gap(px(4.))
                .p(px(3.))
                .rounded(px(8.))
                .bg(p.bubble)
                .child(img(path).size(px(thumb)).rounded(px(5.)).object_fit(ObjectFit::Cover).flex_none())
                .child(btn_icon(("annotate", i), IconName::Pencil, t("chat.annotate"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, window, cx| this.open_annotation(open.clone(), window, cx))))
                .when(removable, |d| {
                    d.child(icon_button_sized(("unattach", i), IconName::X, t("chat.remove_image"), 22., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(r) = this.run(cx).map(|r| r.id)
                            && let Some(list) = this.extras.attachments.get_mut(&r)
                        {
                            list.retain(|a| a.path != gone);
                        }
                        cx.notify();
                    })))
                })
        };
        let mut chips: Vec<AnyElement> = Vec::new();
        for path in pasted {
            chips.push(chip(chips.len(), path, true, cx).into_any_element());
        }
        for path in named {
            chips.push(chip(chips.len(), path, false, cx).into_any_element());
        }
        Some(row().flex_wrap().gap(px(6.)).mb(px(6.)).children(chips).into_any_element())
    }

    fn open_annotation(&mut self, path: String, _window: &mut Window, cx: &mut Context<Self>) {
        let read = std::fs::read(&path);
        let loaded = read.ok().and_then(|bytes| {
            let size = crate::editor::viewers::image_size(&bytes)?;
            let format = crate::editor::viewers::image_format(&path)?;
            Some((Arc::new(Image::from_bytes(format, bytes)), size))
        });
        match loaded {
            Some((image, size)) => {
                self.extras.annotate = Some(Annotation { source: path, image, size, marks: vec![], tool: Tool::Pin, drag: None, bounds: Rc::new(Cell::new(Bounds::default())), saving: false });
            }
            None => self.state.update(cx, |s, _| s.toast(t("chat.annotate_unreadable"), true)),
        }
        cx.notify();
    }

    /// Image pixels under a window point.
    fn image_point(a: &Annotation, at: Point<Pixels>) -> (f32, f32) {
        let b = a.bounds.get();
        let scale = (f32::from(b.size.width) / a.size.0.max(1) as f32).max(0.0001);
        let x = (f32::from(at.x - b.origin.x) / scale).clamp(0., a.size.0 as f32);
        let y = (f32::from(at.y - b.origin.y) / scale).clamp(0., a.size.1 as f32);
        (x, y)
    }

    fn add_mark(&mut self, shape: Shape, window: &mut Window, cx: &mut Context<Self>) {
        let n = self.extras.annotate.as_ref().map(|a| a.marks.len() + 1).unwrap_or(1);
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(tf("chat.annotate_note", &[("n", &n.to_string())])));
        let focus = input.read(cx).focus_handle(cx);
        if let Some(a) = self.extras.annotate.as_mut() {
            a.marks.push((shape, input));
        }
        window.focus(&focus, cx);
        cx.notify();
    }

    fn finish_annotation(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(a) = self.extras.annotate.as_mut().filter(|a| !a.saving) else { return };
        if a.marks.is_empty() {
            self.extras.annotate = None;
            cx.notify();
            return;
        }
        a.saving = true;
        let marks: Vec<Mark> = a.marks.iter().map(|(shape, input)| Mark { shape: *shape, note: input.read(cx).value().to_string() }).collect();
        let (source, size) = (PathBuf::from(&a.source), a.size);
        let original = a.source.clone();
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
                match res {
                    Ok((out, text)) => {
                        let pasted = this.run(cx).map(|r| r.id).and_then(|r| this.extras.attachments.get_mut(&r)).and_then(|list| list.iter_mut().find(|a| a.path == Path::new(&original)));
                        match pasted {
                            Some(a) => *a = Attachment { path: out, text },
                            None => {
                                let draft = this.composer.read(cx).value().to_string();
                                this.set_composer(an::replace_in_draft(&draft, &original, &text), window, cx);
                            }
                        }
                        this.extras.annotate = None;
                        let focus = this.composer.read(cx).focus_handle(cx);
                        window.focus(&focus, cx);
                    }
                    Err(e) => {
                        if let Some(a) = this.extras.annotate.as_mut() {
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

    /// The annotation view over the chat.
    pub(super) fn annotation_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let a = self.extras.annotate.as_ref()?;
        let p = pal(cx);
        let (w, h) = (a.size.0.max(1) as f32, a.size.1.max(1) as f32);
        let s = (AREA.0 / w).min(AREA.1 / h).min(1.);
        let (dw, dh) = (w * s, h * s);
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
        for (i, (shape, _)) in a.marks.iter().enumerate() {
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
            move |bounds, _, _| {
                cell.set(bounds);
                bounds
            },
            |_, _, _, _| {},
        )
        .absolute()
        .inset_0();
        let picture = div()
            .id("annotate-image")
            .relative()
            .flex_none()
            .w(px(dw))
            .h(px(dh))
            .cursor_crosshair()
            .child(img(a.image.clone()).size_full())
            .child(tracker)
            .children(marks)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, ev: &MouseDownEvent, window, cx| {
                    let Some(a) = this.extras.annotate.as_mut() else { return };
                    let at = Self::image_point(a, ev.position);
                    match a.tool {
                        Tool::Pin => this.add_mark(Shape::Pin { x: at.0, y: at.1 }, window, cx),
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
            .on_mouse_up(MouseButton::Left, cx.listener(|this, _, window, cx| this.end_box(window, cx)))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|this, _, window, cx| this.end_box(window, cx)));
        let tool = |id: &'static str, which: Tool, icon: IconName, label: String, cx: &mut Context<Self>| {
            let on = a.tool == which;
            chip(id, label, Some(icon), if on { ChipKind::Outline } else { ChipKind::Ghost }, cx).when(on, |d| d.bg(pal(cx).active)).on_click(cx.listener(move |this, _, _, cx| {
                if let Some(a) = this.extras.annotate.as_mut() {
                    a.tool = which;
                }
                cx.notify();
            }))
        };
        let inputs: Vec<Entity<InputState>> = a.marks.iter().map(|(_, input)| input.clone()).collect();
        let notes: Vec<AnyElement> = inputs.iter().enumerate().map(|(i, input)| {
            row()
                .gap(px(8.))
                .child(div().size(px(20.)).flex_none().rounded_full().bg(red).flex().items_center().justify_center().text_size(px(11.)).font_weight(FontWeight::BOLD).text_color(white).child((i + 1).to_string()))
                .child(div().flex_1().min_w_0().child(Input::new(input)))
                .child(icon_button_sized(("mark-remove", i), IconName::X, t("common.delete"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(a) = this.extras.annotate.as_mut()
                        && i < a.marks.len()
                    {
                        a.marks.remove(i);
                    }
                    cx.notify();
                })))
                .into_any_element()
        }).collect();
        let close = icon_button_sized("annotate-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
            this.extras.annotate = None;
            cx.notify();
        }));
        let saving = a.saving;
        let body = modal(cx)
            .w(px(AREA.0 + 48.))
            .max_h(px(760.))
            .child(modal_header(t("chat.annotate_title"), Some(ico(IconName::Pencil, 16., p.fg3).into_any_element()), None, close, cx))
            .child(
                col()
                    .id("annotate-body")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scrollbar()
                    .p(px(20.))
                    .gap(px(12.))
                    .child(row().gap(px(6.)).child(tool("tool-pin", Tool::Pin, IconName::MapPin, t("chat.annotate_pin"), cx)).child(tool("tool-box", Tool::Box, IconName::SquareDashed, t("chat.annotate_box"), cx)).child(div().text_size(px(12.)).text_color(p.fg3).child(t("chat.annotate_hint"))))
                    .child(div().flex().justify_center().bg(p.bg_sunk).rounded(px(8.)).p(px(8.)).child(picture))
                    .children(notes),
            )
            .child(modal_footer(
                div(),
                row()
                    .gap(px(8.))
                    .child(btn("annotate-cancel", t("common.cancel"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.extras.annotate = None;
                        cx.notify();
                    })))
                    .child(btn("annotate-done", t(if saving { "chat.annotate_saving" } else { "chat.annotate_done" }), Btn::Primary, true, cx).on_click(cx.listener(|this, _, window, cx| this.finish_annotation(window, cx)))),
                cx,
            ));
        Some(overlay(cx).justify_center().child(body).into_any_element())
    }

    fn end_box(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(a) = self.extras.annotate.as_mut() else { return };
        let Some((from, to)) = a.drag.take() else { return };
        let shape = an::box_between(from, to);
        // A click with the box tool is too small to be a box.
        if let Shape::Box { w, h, .. } = shape
            && w > 4.
            && h > 4.
        {
            self.add_mark(shape, window, cx);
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
