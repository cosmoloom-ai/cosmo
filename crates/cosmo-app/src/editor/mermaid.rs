//! Standalone Mermaid files (`.mmd` viewer): the text is read into
//! a Cosmo diagram (`cosmo_core::mermaid_parse`), laid out and drawn by
//! the diagram renderer, and shown as a picture with fit and zoom.
//! Notations Cosmo cannot read stay as code.

use cosmo_core::diagrams::layout;
use cosmo_core::diagrams::scene::{self, Icon};
use cosmo_core::diagrams::svg::{Palette, to_svg};
use gpui_kit::*;
use std::sync::{Arc, LazyLock};

/// Scale of the raster (sharp on high-DPI screens and when zoomed).
const SCALE: f32 = 2.;

/// Lucide icons as the diagram page draws them (node glyphs).
fn icon_markup(icon: &Icon, color: u32) -> Option<String> {
    match icon {
        Icon::Lucide(name) => {
            let bytes = gpui_kit::assets::AllAssets.load(&format!("icons/{name}.svg")).ok().flatten()?;
            Some(String::from_utf8_lossy(&bytes).replace("currentColor", &format!("#{color:06x}")))
        }
        _ => None,
    }
}

/// Cosmo's own fonts and the system's, for drawing SVG text (Mermaid
/// previews, diagram export, annotated screenshots). Loaded once and shared:
/// scanning the system fonts takes tens to hundreds of milliseconds, too
/// slow to repeat for every picture.
pub fn system_fonts() -> Arc<resvg::usvg::fontdb::Database> {
    static FONTS: LazyLock<Arc<resvg::usvg::fontdb::Database>> = LazyLock::new(|| {
        let mut db = resvg::usvg::fontdb::Database::new();
        for f in crate::fonts::FILES {
            db.load_font_data(f.to_vec());
        }
        db.load_system_fonts();
        Arc::new(db)
    });
    FONTS.clone()
}

fn rasterize(svg: &str) -> Option<(Vec<u8>, (u32, u32))> {
    let opt = resvg::usvg::Options { fontdb: system_fonts(), ..Default::default() };
    let tree = resvg::usvg::Tree::from_str(svg, &opt).ok()?;
    let size = tree.size();
    let s = SCALE.min(8192. / size.width().max(1.)).min(8192. / size.height().max(1.));
    let (w, h) = (((size.width() * s).ceil() as u32).max(1), ((size.height() * s).ceil() as u32).max(1));
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w, h)?;
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(s, s), &mut pixmap.as_mut());
    Some((pixmap.encode_png().ok()?, (size.width().ceil() as u32, size.height().ceil() as u32)))
}

/// The picture of a Mermaid text and its size in pixels at 100 %; `None`
/// when the notation is not one Cosmo reads. GPUI keeps every picture it
/// drew until told otherwise: the holder calls `release_asset` on the one
/// it replaces or drops.
pub fn render(text: &str, dark: bool) -> Option<(Arc<Image>, (u32, u32))> {
    let d = cosmo_core::mermaid_parse::parse(text)?;
    if d.nodes.is_empty() {
        return None;
    }
    let (arranged, _) = layout::arrange_for_view(&d);
    let scene = scene::build(&arranged, &scene::Opts { fast: false, pack_icon: &|_| None });
    let palette = if dark { Palette::dark() } else { Palette::light() };
    let (svg, _, _) = to_svg(&scene, &palette, "", None, &icon_markup);
    let (png, size) = rasterize(&svg)?;
    Some((Arc::new(Image::from_bytes(ImageFormat::Png, png)), size))
}

#[cfg(test)]
mod tests {
    #[test]
    fn flowcharts_render_and_other_text_does_not() {
        let (_, (w, h)) = super::render("flowchart LR\n  A[Start] --> B{Ok?}\n  B -->|yes| C[Done]\n", false).expect("a picture");
        assert!(w > 100 && h > 20, "{w}x{h}");
        assert!(super::render("pie title x\n", false).is_none());
    }
}
