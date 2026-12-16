//! A scene as a standalone SVG document (also the source of the PNG
//! export). Colours come from a palette (light or dark); icons are inlined
//! by the caller's resolver, so nothing outside the file is referenced.

use super::layout::Rect;
use super::scene::{Align, Icon, Ink, Paint, Prim, Scene, Seg, Stroke, Weight};
use std::fmt::Write as _;

/// Hex colours of the theme tokens (`#rrggbb`).
#[derive(Clone, Debug)]
pub struct Palette {
    pub colors: Vec<(Ink, u32)>,
    pub background: Option<u32>,
    pub dark: bool,
}

impl Palette {
    pub fn light() -> Self {
        Palette {
            colors: vec![
                (Ink::Fg, 0x111111),
                (Ink::Fg2, 0x524f4c),
                (Ink::Fg3, 0x6d6863),
                (Ink::Fg4, 0xa19e9a),
                (Ink::Bg, 0xffffff),
                (Ink::Card, 0xffffff),
                (Ink::Sunk, 0xf3f2ef),
                (Ink::Line, 0xe7e5e2),
                (Ink::LineStrong, 0xd9d6d1),
                (Ink::Accent, 0xbb4000),
                (Ink::AccentText, 0xa43800),
                (Ink::Ok, 0x2e8b4e),
                (Ink::Warn, 0xc2620a),
                (Ink::Danger, 0xc42b36),
                (Ink::Blue, 0x2f7fd1),
                (Ink::Orange, 0xb44d27),
                (Ink::Violet, 0x6d5bd0),
                (Ink::Rose, 0xc2457a),
                (Ink::Edge, 0x827d77),
                (Ink::Note, 0xd99a0a),
            ],
            background: Some(0xffffff),
            dark: false,
        }
    }

    pub fn dark() -> Self {
        Palette {
            colors: vec![
                (Ink::Fg, 0xf7f4ed),
                (Ink::Fg2, 0xbdbbb7),
                (Ink::Fg3, 0x989693),
                (Ink::Fg4, 0x696865),
                (Ink::Bg, 0x141414),
                (Ink::Card, 0x1b1b1b),
                (Ink::Sunk, 0x101010),
                (Ink::Line, 0x292929),
                (Ink::LineStrong, 0x383838),
                (Ink::Accent, 0xff621c),
                (Ink::AccentText, 0xff894f),
                (Ink::Ok, 0x4cb36b),
                (Ink::Warn, 0xf0a33a),
                (Ink::Danger, 0xf06b6b),
                (Ink::Blue, 0x6fb3ff),
                (Ink::Orange, 0xe58a5c),
                (Ink::Violet, 0xa596f0),
                (Ink::Rose, 0xe57aa6),
                (Ink::Edge, 0x989693),
                (Ink::Note, 0xf0b44a),
            ],
            background: Some(0x141414),
            dark: true,
        }
    }

    pub fn hex(&self, ink: Ink) -> u32 {
        self.colors.iter().find(|c| c.0 == ink).map(|c| c.1).unwrap_or(0x888888)
    }
}

/// `s` as XML text: escaped, and without the control characters XML does
/// not allow (a label pasted from a terminal), which would make the whole
/// document unreadable.
fn esc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => out.push(ch),
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

fn color(p: &Palette, paint: Paint) -> String {
    format!("#{:06x}", p.hex(paint.ink))
}

fn paint_attrs(p: &Palette, fill: Option<Paint>, stroke: Option<Stroke>) -> String {
    let mut s = String::new();
    match fill {
        Some(f) => {
            let _ = write!(s, " fill=\"{}\"", color(p, f));
            if f.alpha < 1. {
                let _ = write!(s, " fill-opacity=\"{:.3}\"", f.alpha);
            }
        }
        None => s.push_str(" fill=\"none\""),
    }
    if let Some(st) = stroke {
        let _ = write!(s, " stroke=\"{}\" stroke-width=\"{:.2}\"", color(p, st.paint), st.width);
        if st.paint.alpha < 1. {
            let _ = write!(s, " stroke-opacity=\"{:.3}\"", st.paint.alpha);
        }
        if let Some((a, b)) = st.dash {
            let _ = write!(s, " stroke-dasharray=\"{a} {b}\"");
        }
        s.push_str(" stroke-linejoin=\"round\" stroke-linecap=\"round\"");
    }
    s
}

fn f(v: f32) -> String {
    let s = format!("{v:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// The scene as SVG. `icon_svg` returns an icon's markup (a whole `<svg>`
/// document, sanitised) or a PNG as `data:` URL prefixed with `data:`.
pub fn to_svg(scene: &Scene, p: &Palette, title: &str, only: Option<Rect>, icon_svg: &dyn Fn(&Icon, u32) -> Option<String>) -> (String, f32, f32) {
    let ext = only.unwrap_or(scene.extent).inflate(24.);
    let (w, h) = (ext.w.ceil(), ext.h.ceil());
    let mut out = String::new();
    let _ = write!(
        out,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" width=\"{}\" height=\"{}\" viewBox=\"{} {} {} {}\" font-family=\"Inter, Segoe UI, Helvetica, Arial, sans-serif\">\n<title>{}</title>\n",
        f(w),
        f(h),
        f(ext.x),
        f(ext.y),
        f(w),
        f(h),
        esc(title)
    );
    if let Some(bg) = p.background {
        let _ = writeln!(out, "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"#{bg:06x}\"/>", f(ext.x), f(ext.y), f(w), f(h));
    }
    for item in &scene.items {
        match item {
            Prim::Rect { r, radius, fill, stroke } => {
                let _ = writeln!(out, "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" rx=\"{}\"{}/>", f(r.x), f(r.y), f(r.w), f(r.h), f(*radius), paint_attrs(p, *fill, *stroke));
            }
            Prim::Ellipse { r, fill, stroke } => {
                let _ = writeln!(out, "<ellipse cx=\"{}\" cy=\"{}\" rx=\"{}\" ry=\"{}\"{}/>", f(r.x + r.w / 2.), f(r.y + r.h / 2.), f(r.w / 2.), f(r.h / 2.), paint_attrs(p, *fill, *stroke));
            }
            Prim::Path { segs, fill, stroke } => {
                let mut d = String::new();
                for s in segs {
                    match s {
                        Seg::Move(a) => {
                            let _ = write!(d, "M{} {} ", f(a.0), f(a.1));
                        }
                        Seg::Line(a) => {
                            let _ = write!(d, "L{} {} ", f(a.0), f(a.1));
                        }
                        Seg::Quad(c, a) => {
                            let _ = write!(d, "Q{} {} {} {} ", f(c.0), f(c.1), f(a.0), f(a.1));
                        }
                        Seg::Cubic(c1, c2, a) => {
                            let _ = write!(d, "C{} {} {} {} {} {} ", f(c1.0), f(c1.1), f(c2.0), f(c2.1), f(a.0), f(a.1));
                        }
                        Seg::Close => d.push_str("Z "),
                    }
                }
                let _ = writeln!(out, "<path d=\"{}\"{}/>", d.trim_end(), paint_attrs(p, *fill, *stroke));
            }
            Prim::Text { x, y, w, text, size, weight, mono, italic, paint, align } => {
                let (tx, anchor) = match align {
                    Align::Left => (*x, "start"),
                    Align::Center => (x + w / 2., "middle"),
                    Align::Right => (x + w, "end"),
                };
                let baseline = y + size * 1.1;
                let weight = match weight {
                    Weight::Normal => 400,
                    Weight::Medium => 500,
                    Weight::Bold => 600,
                };
                let family = if *mono { " font-family=\"JetBrains Mono, Consolas, monospace\"" } else { "" };
                let style = if *italic { " font-style=\"italic\"" } else { "" };
                let op = if paint.alpha < 1. { format!(" fill-opacity=\"{:.3}\"", paint.alpha) } else { String::new() };
                let _ = writeln!(
                    out,
                    "<text x=\"{}\" y=\"{}\" font-size=\"{}\" font-weight=\"{weight}\" text-anchor=\"{anchor}\" fill=\"{}\"{op}{family}{style}>{}</text>",
                    f(tx),
                    f(baseline),
                    f(*size),
                    color(p, *paint),
                    esc(text)
                );
            }
            Prim::Icon { r, icon, paint } => {
                if let Some(markup) = icon_svg(icon, p.hex(paint.ink)) {
                    if let Some(url) = markup.strip_prefix("data:") {
                        let _ = writeln!(out, "<image x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" href=\"data:{}\"/>", f(r.x), f(r.y), f(r.w), f(r.h), esc(url));
                    } else {
                        let _ = writeln!(out, "{}", nest(&markup, r));
                    }
                }
            }
        }
    }
    out.push_str("</svg>\n");
    (out, w, h)
}

/// An SVG document placed into `r` (its outer `<svg>` gets x, y, width, height).
fn nest(markup: &str, r: &Rect) -> String {
    let s = markup.trim();
    let Some(start) = s.find("<svg") else { return String::new() };
    let s = &s[start..];
    let Some(end) = s.find('>') else { return String::new() };
    let head = &s[4..end];
    // drop the root's own size and position, keep everything else (viewBox, fill …)
    let mut attrs = String::new();
    static ATTR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r#"([\w:-]+)\s*=\s*("[^"]*"|'[^']*')"#).expect("attr regex"));
    for c in ATTR.captures_iter(head) {
        let k = &c[1];
        if matches!(k, "x" | "y" | "width" | "height" | "class" | "style") {
            continue;
        }
        let _ = write!(attrs, " {}={}", k, &c[2]);
    }
    if !attrs.contains("viewBox") {
        attrs.push_str(" viewBox=\"0 0 24 24\"");
    }
    format!("<svg x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\"{}{}", f(r.x), f(r.y), f(r.w), f(r.h), attrs, &s[end..])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagrams::{Diagram, Edge, Node, layout, scene};

    #[test]
    fn writes_a_standalone_document() {
        let mut d = Diagram { kind: "c4-container".into(), title: "A & B".into(), ..Default::default() };
        d.nodes = vec![
            Node { id: "a".into(), node_type: "container".into(), label: "Web <app>".into(), ..Default::default() },
            Node { id: "b".into(), node_type: "database".into(), label: "DB".into(), ..Default::default() },
        ];
        d.edges = vec![Edge { id: "e".into(), source: "a".into(), target: "b".into(), edge_type: "uses".into(), label: Some("reads".into()), ..Default::default() }];
        let d = layout::arrange_all(&d);
        let s = scene::build(&d, &scene::Opts { fast: false, pack_icon: &|_| None });
        let (svg, w, h) = to_svg(&s, &Palette::light(), &d.title, None, &|_, _| None);
        assert!(svg.starts_with("<svg") && svg.trim_end().ends_with("</svg>"));
        assert!(svg.contains("Web &lt;app&gt;") && svg.contains("A &amp; B"));
        assert!(w > 100. && h > 100.);
    }
}
