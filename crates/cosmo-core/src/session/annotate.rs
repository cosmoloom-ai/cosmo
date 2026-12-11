//! Annotate an image before sending (native chat §Composer: "Open
//! a chat image and choose Annotate to place numbered pins or draw boxes
//! and add notes. Close the viewer to add the marked image and notes to
//! your draft").
//!
//! The marks are drawn over the image as an SVG ([`svg`], rasterized by
//! the app), saved as a new PNG next to the session's files, and the draft
//! gets that image and the numbered notes ([`draft_text`]).

use std::path::Path;

/// A numbered pin at a point, or a box; coordinates in image pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Shape {
    Pin { x: f32, y: f32 },
    Box { x: f32, y: f32, w: f32, h: f32 },
}

#[derive(Clone, Debug, PartialEq)]
pub struct Mark {
    pub shape: Shape,
    pub note: String,
}

/// Image files the composer can show and annotate.
pub const IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "bmp"];

pub fn is_image(path: &str) -> bool {
    Path::new(path).extension().and_then(|e| e.to_str()).is_some_and(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Image files the draft names with `@path` (attached or pasted), in order.
pub fn draft_images(draft: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in draft.split_whitespace() {
        if let Some(p) = word.strip_prefix('@')
            && is_image(p)
            && !out.iter().any(|o| o == p)
        {
            out.push(p.to_string());
        }
    }
    out
}

/// A box drawn from one corner to the other (any direction).
pub fn box_between(a: (f32, f32), b: (f32, f32)) -> Shape {
    Shape::Box { x: a.0.min(b.0), y: a.1.min(b.1), w: (a.0 - b.0).abs(), h: (a.1 - b.1).abs() }
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// The image with its marks drawn on it: red boxes and numbered red pins
/// (numbers count every mark in order). `href` is the image's file name
/// (resolved against the image's folder when rasterized).
pub fn svg(href: &str, size: (u32, u32), marks: &[Mark]) -> String {
    let (w, h) = (size.0.max(1) as f32, size.1.max(1) as f32);
    // Marks scale with the picture, so they read on small and large images.
    let unit = (w.max(h) / 800.).clamp(0.75, 4.);
    let (stroke, r, font) = (3. * unit, 13. * unit, 15. * unit);
    let mut out = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="{w}" height="{h}" viewBox="0 0 {w} {h}"><image x="0" y="0" width="{w}" height="{h}" xlink:href="{}"/>"#, esc(href));
    for (i, m) in marks.iter().enumerate() {
        let n = i + 1;
        let (cx, cy) = match m.shape {
            Shape::Box { x, y, w: bw, h: bh } => {
                out.push_str(&format!(r##"<rect x="{x}" y="{y}" width="{bw}" height="{bh}" fill="none" stroke="#ff3b30" stroke-width="{stroke}" rx="{}"/>"##, 2. * unit));
                (x, y)
            }
            Shape::Pin { x, y } => (x, y),
        };
        out.push_str(&format!(r##"<circle cx="{cx}" cy="{cy}" r="{r}" fill="#ff3b30" stroke="#ffffff" stroke-width="{}"/>"##, 2. * unit));
        out.push_str(&format!(
            r##"<text x="{cx}" y="{}" font-family="Inter, Segoe UI, Arial, sans-serif" font-size="{font}" font-weight="700" fill="#ffffff" text-anchor="middle">{n}</text>"##,
            cy + font * 0.35
        ));
    }
    out.push_str("</svg>");
    out
}

/// What the draft gets for an annotated image: the marked image and the
/// notes by number, on one line.
pub fn draft_text(image: &Path, marks: &[Mark]) -> String {
    let mut out = format!("@{}", image.display());
    let notes: Vec<String> = marks
        .iter()
        .enumerate()
        .map(|(i, m)| {
            let what = match m.shape {
                Shape::Pin { .. } => "pin",
                Shape::Box { .. } => "box",
            };
            let note = m.note.trim();
            if note.is_empty() { format!("{}. ({what})", i + 1) } else { format!("{}. ({what}) {note}", i + 1) }
        })
        .collect();
    // One line: the composer is a one-line field.
    if !notes.is_empty() {
        out.push_str(&format!(" (notes on the marked image: {})", notes.join("; ")));
    }
    out
}

/// The draft with `@original` replaced by the annotated image and notes.
pub fn replace_in_draft(draft: &str, original: &str, annotated: &str) -> String {
    let token = format!("@{original}");
    match draft.find(&token) {
        Some(at) => format!("{}{annotated}{}", &draft[..at], &draft[at + token.len()..]),
        None if draft.trim().is_empty() => annotated.to_string(),
        None => format!("{} {annotated}", draft.trim_end()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_images_in_the_draft() {
        assert_eq!(draft_images("look @C:/s/shot.PNG and @src/a.rs @x.jpg @C:/s/shot.PNG"), vec!["C:/s/shot.PNG", "x.jpg"]);
        assert!(draft_images("no images @readme.md").is_empty());
    }

    #[test]
    fn marks_become_svg_and_notes() {
        let marks = vec![
            Mark { shape: Shape::Pin { x: 10., y: 20. }, note: "this button".into() },
            Mark { shape: box_between((50., 60.), (30., 10.)), note: " ".into() },
        ];
        assert_eq!(marks[1].shape, Shape::Box { x: 30., y: 10., w: 20., h: 50. });
        let s = svg("shot.png", (400, 300), &marks);
        assert!(s.contains(r#"xlink:href="shot.png""#));
        assert!(s.contains("<rect x=\"30\" y=\"10\" width=\"20\" height=\"50\""));
        assert!(s.contains(">1</text>") && s.contains(">2</text>"));
        let text = draft_text(Path::new("/r/a.png"), &marks);
        assert_eq!(text, "@/r/a.png (notes on the marked image: 1. (pin) this button; 2. (box))");
        assert_eq!(replace_in_draft("fix @/s/x.png please", "/s/x.png", "@/r/a.png"), "fix @/r/a.png please");
        assert_eq!(replace_in_draft("", "/s/x.png", "@/r/a.png"), "@/r/a.png");
        assert_eq!(replace_in_draft("hi", "/s/x.png", "@/r/a.png"), "hi @/r/a.png");
    }
}
