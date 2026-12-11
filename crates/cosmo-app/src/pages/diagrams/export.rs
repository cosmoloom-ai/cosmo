//! Export: PNG and SVG of the drawing (or the selection) in the current
//! theme, and Mermaid text (a file or the clipboard). The SVG is the same
//! display list the canvas paints, with every icon inlined; the PNG is that
//! SVG rasterised at 2× (resvg).

use super::{DiagramsPage, ws};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::diagrams::layout::Rect;
use cosmo_core::diagrams::scene::Icon;
use cosmo_core::diagrams::svg::{Palette, to_svg};
use cosmo_core::diagrams::{icons, mermaid};
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::path::PathBuf;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Format {
    Png,
    Svg,
    Mermaid,
}

type Bytes = Box<dyn FnOnce() -> anyhow::Result<Vec<u8>> + Send>;

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if c.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if c.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// An icon's markup for the SVG file (recoloured where the canvas tints it).
fn icon_markup(icon: &Icon, color: u32) -> Option<String> {
    match icon {
        Icon::Lucide(name) => {
            let bytes = gpui_kit::assets::AllAssets.load(&format!("icons/{name}.svg")).ok().flatten()?;
            Some(String::from_utf8_lossy(&bytes).replace("currentColor", &format!("#{color:06x}")))
        }
        Icon::Tech(slug, hex) => {
            let (_, bytes) = crate::tech_assets::TECH_SVGS.iter().find(|(p, _)| *p == format!("tech/{slug}.svg"))?;
            let s = String::from_utf8_lossy(bytes).to_string();
            Some(s.replacen("<svg ", &format!("<svg fill=\"#{hex:06x}\" "), 1))
        }
        Icon::File(path) => {
            if std::fs::metadata(path).ok()?.len() > icons::Limits::ICON_BYTES {
                return None;
            }
            let bytes = std::fs::read(path).ok()?;
            if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png")) {
                icons::png_size(&bytes)?;
                Some(format!("data:image/png;base64,{}", base64(&bytes)))
            } else {
                icons::sanitize_svg(&String::from_utf8_lossy(&bytes))
            }
        }
    }
}

/// SVG → PNG at `scale` (fonts: the bundled Inter / JetBrains Mono, then the system's).
fn rasterize(svg: &str, scale: f32) -> anyhow::Result<Vec<u8>> {
    let mut opt = resvg::usvg::Options::default();
    {
        let db = opt.fontdb_mut();
        for f in crate::fonts::FILES {
            db.load_font_data(f.to_vec());
        }
        db.load_system_fonts();
    }
    let tree = resvg::usvg::Tree::from_str(svg, &opt)?;
    let size = tree.size();
    let (w, h) = ((size.width() * scale).ceil() as u32, (size.height() * scale).ceil() as u32);
    // stay within a texture a viewer can open
    let s = scale.min(16384. / size.width().max(1.)).min(16384. / size.height().max(1.));
    let (w, h) = (w.min((size.width() * s).ceil() as u32).max(1), h.min((size.height() * s).ceil() as u32).max(1));
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w, h).ok_or_else(|| anyhow::anyhow!("the picture is too large"))?;
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(s, s), &mut pixmap.as_mut());
    Ok(pixmap.encode_png()?)
}

impl DiagramsPage {
    /// The region to export: the selection's boxes, else everything.
    fn export_region(&self) -> Option<Rect> {
        let boxes: Vec<Rect> = self.sel.nodes.iter().filter_map(|id| self.scene.box_of(id)).collect();
        boxes.into_iter().reduce(|a, b| a.union(&b)).map(|r| r.inflate(24.))
    }

    fn export(&mut self, format: Format, cx: &mut Context<Self>) {
        self.menu = None;
        let Some(doc) = self.doc.clone() else { return };
        let name = cosmo_core::model::slug(&doc.title);
        let (ext, contents): (&str, Bytes) = match format {
            Format::Mermaid => {
                let text = mermaid::to_mermaid(&doc) + "\n";
                ("mmd", Box::new(move || Ok(text.into_bytes())))
            }
            Format::Svg | Format::Png => {
                let palette = if pal(cx).dark { Palette::dark() } else { Palette::light() };
                let (svg, _, _) = to_svg(&self.scene, &palette, &doc.title, self.export_region(), &icon_markup);
                if format == Format::Svg { ("svg", Box::new(move || Ok(svg.into_bytes()))) } else { ("png", Box::new(move || rasterize(&svg, 2.))) }
            }
        };
        let dir: PathBuf = ws(&self.state, cx).map(|w| if w.root.join("docs").is_dir() { w.root.join("docs") } else { w.root.clone() }).unwrap_or_else(std::env::temp_dir);
        let rx = cx.prompt_for_new_path(&dir, Some(&format!("{name}.{ext}")));
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(path))) = rx.await else { return };
            let job = cx.update(|cx| {
                blocking(cx, move || -> anyhow::Result<PathBuf> {
                    let bytes = contents()?;
                    std::fs::write(&path, bytes)?;
                    Ok(path)
                })
            });
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.state.update(cx, |s, cx| {
                    match res {
                        Ok(p) => s.toast(tf("diagrams.exported", &[("path", &p.display().to_string())]), false),
                        Err(e) => s.toast(format!("{e}"), true),
                    }
                    cx.notify();
                });
            });
        })
        .detach();
    }

    fn copy_mermaid(&mut self, cx: &mut Context<Self>) {
        self.menu = None;
        let Some(doc) = &self.doc else { return };
        cx.write_to_clipboard(ClipboardItem::new_string(mermaid::to_mermaid(doc)));
        self.state.update(cx, |s, cx| {
            s.toast(t("diagrams.mermaid_copied"), false);
            cx.notify();
        });
    }

    pub(super) fn export_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let lead = |i: IconName| Some(ico(i, 14., p.fg3).into_any_element());
        let scope = if self.sel.nodes.is_empty() { t("diagrams.export_all") } else { t("diagrams.export_selection") };
        let native = self.doc.as_ref().is_some_and(|d| mermaid::native(d.kind()));
        let items = vec![
            menu_label(scope, cx),
            menu_row("x-png", lead(IconName::Image), "PNG", None, false, cx).on_click(cx.listener(|this, _, _, cx| this.export(Format::Png, cx))).into_any_element(),
            menu_row("x-svg", lead(IconName::FileCode), "SVG", None, false, cx).on_click(cx.listener(|this, _, _, cx| this.export(Format::Svg, cx))).into_any_element(),
            menu_sep(cx),
            menu_row("x-mmd", lead(IconName::FileText), if native { t("diagrams.mermaid_file") } else { t("diagrams.mermaid_flowchart") }, None, false, cx)
                .on_click(cx.listener(|this, _, _, cx| this.export(Format::Mermaid, cx)))
                .into_any_element(),
            menu_row("x-mmd-copy", lead(IconName::Copy), t("diagrams.mermaid_copy"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.copy_mermaid(cx))).into_any_element(),
        ];
        menu_w(items, 220., Self::close_menu(cx), cx).into_any_element()
    }
}
