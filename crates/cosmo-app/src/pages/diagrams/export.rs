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

/// SVG → PNG at `scale` (fonts: the bundled Inter / JetBrains Mono, then the
/// system's, loaded once for the app). The picture stays within a texture a
/// viewer can open (16384 px a side) and within 64 M pixels in all: a wide,
/// tall diagram at 2× would otherwise take a gigabyte to draw.
fn rasterize(svg: &str, scale: f32) -> anyhow::Result<Vec<u8>> {
    let opt = resvg::usvg::Options { fontdb: crate::editor::mermaid::system_fonts(), ..Default::default() };
    let tree = resvg::usvg::Tree::from_str(svg, &opt)?;
    let size = tree.size();
    let s = fit_scale(size.width(), size.height(), scale);
    let (pw, ph) = (((size.width().max(1.) * s).ceil() as u32).max(1), ((size.height().max(1.) * s).ceil() as u32).max(1));
    let mut pixmap = resvg::tiny_skia::Pixmap::new(pw, ph).ok_or_else(|| anyhow::anyhow!("the picture is too large"))?;
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(s, s), &mut pixmap.as_mut());
    Ok(pixmap.encode_png()?)
}

/// The scale for a `w`×`h` picture asked at `scale`, made smaller when the
/// result would pass the size limits above.
fn fit_scale(w: f32, h: f32, scale: f32) -> f32 {
    const MAX_SIDE: f32 = 16384.;
    const MAX_PIXELS: f32 = 64. * 1024. * 1024.;
    let (w, h) = (w.max(1.), h.max(1.));
    scale.min(MAX_SIDE / w).min(MAX_SIDE / h).min((MAX_PIXELS / (w * h)).sqrt())
}

impl DiagramsPage {
    /// The region to export: the selection's boxes, else everything.
    fn export_region(&self) -> Option<Rect> {
        let boxes: Vec<Rect> = self.sel.nodes.iter().filter_map(|id| self.scene.box_of(id)).collect();
        boxes.into_iter().reduce(|a, b| a.union(&b)).map(|r| r.inflate(24.))
    }

    pub(super) fn export(&mut self, format: Format, cx: &mut Context<Self>) {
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

    pub(super) fn copy_mermaid(&mut self, cx: &mut Context<Self>) {
        let Some(doc) = &self.doc else { return };
        cx.write_to_clipboard(ClipboardItem::new_string(mermaid::to_mermaid(doc)));
        self.state.update(cx, |s, cx| {
            s.toast(t("diagrams.mermaid_copied"), false);
            cx.notify();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::fit_scale;

    #[test]
    fn exports_stay_within_the_size_limits() {
        // An ordinary diagram keeps the scale asked for.
        assert_eq!(fit_scale(1200., 800., 2.), 2.);
        // A very long one is held to 16384 px on its long side.
        assert!(20_000. * fit_scale(20_000., 300., 2.) <= 16384.);
        // A large square one to 64 M pixels in all, not a gigabyte.
        let s = fit_scale(6000., 6000., 2.);
        assert!((6000. * s).powi(2) <= 64. * 1024. * 1024. * 1.001, "{s}");
    }
}
