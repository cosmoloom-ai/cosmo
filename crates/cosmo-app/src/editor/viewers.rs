//! File viewers of the Code place (editing/viewers and Markdown
//! preview): Markdown (GFM, GitHub callouts, YAML front matter shown or
//! hidden, a table of contents; Mermaid blocks stay code), images (fit and
//! zoom), CSV/TSV as a table (delimiter Auto/Comma/Semicolon/Tab, sort by
//! a column without rewriting the file, large files as a paged preview).

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::theme::pal;
use crate::ui::*;
use gpui_kit::assets::IconName;
use gpui_kit::component::text::{FrontmatterPlugin, MarkdownExtensions, TextView, TextViewState};
use gpui_kit::*;
use std::ops::Range;
use std::sync::Arc;

// ---- Markdown ---------------------------------------------------------------------

/// A heading of the table of contents: level, text, its byte range in the
/// source.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Heading {
    pub level: usize,
    pub text: String,
    pub range: Range<usize>,
}

/// The YAML (`---`) or TOML (`+++`) front matter at the top: its byte length.
pub fn front_matter_len(src: &str) -> Option<usize> {
    let fence = if src.starts_with("---\n") || src.starts_with("---\r\n") {
        "---"
    } else if src.starts_with("+++\n") || src.starts_with("+++\r\n") {
        "+++"
    } else {
        return None;
    };
    let mut at = src.find('\n')? + 1;
    while at < src.len() {
        let end = src[at..].find('\n').map_or(src.len(), |e| at + e + 1);
        if src[at..end].trim_end() == fence {
            return Some(end);
        }
        at = end;
    }
    None
}

/// ATX headings outside fenced code (the table of contents).
pub fn headings(src: &str) -> Vec<Heading> {
    let mut out = Vec::new();
    let mut fence: Option<&str> = None;
    let mut at = front_matter_len(src).unwrap_or(0);
    while at < src.len() {
        let end = src[at..].find('\n').map_or(src.len(), |e| at + e + 1);
        let line = src[at..end].trim_end();
        let trimmed = line.trim_start();
        if let Some(f) = fence {
            if trimmed.starts_with(f) {
                fence = None;
            }
        } else if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fence = Some(&trimmed[..3]);
        } else if line.len() - trimmed.len() < 4 && trimmed.starts_with('#') {
            let level = trimmed.chars().take_while(|c| *c == '#').count();
            let rest = &trimmed[level..];
            if level <= 6 && (rest.is_empty() || rest.starts_with(' ')) {
                let text = rest.trim().trim_end_matches('#').trim().to_string();
                if !text.is_empty() {
                    out.push(Heading { level, text, range: at..at + line.len() });
                }
            }
        }
        at = end;
    }
    out
}

/// The Markdown extensions of the preview: front matter and GitHub callouts.
pub fn extensions() -> MarkdownExtensions {
    let mut ext = MarkdownExtensions::default().frontmatter().plugin(FrontmatterPlugin::new());
    for (name, icon, key) in [
        ("note", IconName::Info, "md.note"),
        ("tip", IconName::CircleCheck, "md.tip"),
        ("important", IconName::MessageSquare, "md.important"),
        ("warning", IconName::TriangleAlert, "md.warning"),
        ("caution", IconName::CircleAlert, "md.caution"),
    ] {
        ext = ext.block_surface(name, move |_window, cx| {
            let p = pal(cx);
            let color = match name {
                "note" => p.t_blue,
                "tip" => p.add,
                "important" => p.t_violet,
                "warning" => p.st_wait,
                _ => p.st_err,
            };
            col()
                .gap(px(4.))
                .pl(px(12.))
                .py(px(4.))
                .border_l_2()
                .border_color(color)
                .child(row().gap(px(6.)).text_color(color).font_weight(FontWeight::SEMIBOLD).text_size(px(13.)).child(ico(icon, 14., color)).child(t(key)))
        });
    }
    ext
}

/// The rendered Markdown: the document and, beside it, its headings.
pub fn markdown_view(state: &Entity<TextViewState>, toc: &[Heading], on_heading: impl Fn(usize, &mut Window, &mut App) + 'static, cx: &App) -> AnyElement {
    let p = pal(cx);
    let doc = div().flex_1().min_w_0().h_full().child(TextView::new(state).markdown_extensions(extensions()).scrollable(true).selectable(true).size_full().px(px(32.)).py(px(20.)));
    if toc.len() < 2 {
        return doc.into_any_element();
    }
    let on_heading = std::rc::Rc::new(on_heading);
    let min = toc.iter().map(|h| h.level).min().unwrap_or(1);
    let mut list = col().p(px(8.)).gap(px(1.)).child(div().px(px(8.)).pb(px(6.)).child(section_label(t("md.contents"), cx)));
    for (i, h) in toc.iter().enumerate() {
        let f = on_heading.clone();
        list = list.child(
            div()
                .id(("toc", i))
                .h(px(24.))
                .pl(px(8. + (h.level - min) as f32 * 12.))
                .pr(px(8.))
                .flex()
                .items_center()
                .rounded(px(4.))
                .cursor_pointer()
                .text_size(px(12.))
                .text_color(p.fg2)
                .whitespace_nowrap()
                .hover(|s| s.bg(p.hover).text_color(p.fg))
                .child(div().truncate().child(h.text.clone()))
                .on_click(move |_, w, cx| f(i, w, cx)),
        );
    }
    row()
        .size_full()
        .child(doc)
        .child(div().id("md-toc").w(px(220.)).h_full().flex_none().border_l_1().border_color(p.sheet_line).overflow_y_scrollbar().child(list))
        .into_any_element()
}

// ---- images ------------------------------------------------------------------------

pub fn image_format(path: &str) -> Option<ImageFormat> {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    Some(match ext.as_str() {
        "png" => ImageFormat::Png,
        "jpg" | "jpeg" => ImageFormat::Jpeg,
        "gif" => ImageFormat::Gif,
        "webp" => ImageFormat::Webp,
        "svg" => ImageFormat::Svg,
        "bmp" => ImageFormat::Bmp,
        "ico" => ImageFormat::Ico,
        "tif" | "tiff" => ImageFormat::Tiff,
        _ => return None,
    })
}

/// An image, fitted (`zoom` = `None`) or at a scale, on a checkerboard-free
/// sunk background; scrolls when larger than the view.
pub fn image_view(image: &Arc<Image>, zoom: Option<f32>, size: Option<(u32, u32)>, cx: &App) -> AnyElement {
    let p = pal(cx);
    match (zoom, size) {
        (Some(z), Some((w, h))) => div()
            .id("image-view")
            .size_full()
            .bg(p.bg_sunk)
            .overflow_scroll()
            .child(div().p(px(24.)).child(img(image.clone()).w(px(w as f32 * z)).h(px(h as f32 * z))))
            .into_any_element(),
        // Fit: never larger than the view, never blown up past 100 %.
        _ => div()
            .id("image-view")
            .size_full()
            .bg(p.bg_sunk)
            .p(px(24.))
            .child(img(image.clone()).size_full().object_fit(ObjectFit::ScaleDown))
            .into_any_element(),
    }
}

/// The pixel size of a PNG / GIF / JPEG / WebP / BMP header (for zoom).
pub fn image_size(bytes: &[u8]) -> Option<(u32, u32)> {
    let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]);
    let le16 = |b: &[u8]| u16::from_le_bytes([b[0], b[1]]) as u32;
    if bytes.len() > 24 && bytes.starts_with(b"\x89PNG") {
        return Some((be32(&bytes[16..20]), be32(&bytes[20..24])));
    }
    if bytes.len() > 10 && bytes.starts_with(b"GIF") {
        return Some((le16(&bytes[6..8]), le16(&bytes[8..10])));
    }
    if bytes.len() > 26 && bytes.starts_with(b"BM") {
        return Some((u32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]), u32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]])));
    }
    if bytes.len() > 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => return Some((1 + (bytes[24] as u32 | (bytes[25] as u32) << 8 | (bytes[26] as u32) << 16), 1 + (bytes[27] as u32 | (bytes[28] as u32) << 8 | (bytes[29] as u32) << 16))),
            b"VP8 " => return Some((le16(&bytes[26..28]) & 0x3fff, le16(&bytes[28..30]) & 0x3fff)),
            b"VP8L" => {
                let b = &bytes[21..25];
                let w = 1 + (((b[1] as u32 & 0x3f) << 8) | b[0] as u32);
                let h = 1 + (((b[3] as u32 & 0xf) << 10) | ((b[2] as u32) << 2) | ((b[1] as u32 & 0xc0) >> 6));
                return Some((w, h));
            }
            _ => {}
        }
    }
    if bytes.len() > 4 && bytes.starts_with(&[0xff, 0xd8]) {
        let mut i = 2;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            let len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if (0xc0..=0xcf).contains(&marker) && marker != 0xc4 && marker != 0xc8 && marker != 0xcc {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                return Some((w, h));
            }
            i += 2 + len;
        }
    }
    None
}

// ---- CSV / TSV ----------------------------------------------------------------------

/// Delimiter picker.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Delimiter {
    #[default]
    Auto,
    Comma,
    Semicolon,
    Tab,
}

impl Delimiter {
    pub const ALL: [Delimiter; 4] = [Delimiter::Auto, Delimiter::Comma, Delimiter::Semicolon, Delimiter::Tab];

    pub fn key(self) -> &'static str {
        match self {
            Delimiter::Auto => "csv.auto",
            Delimiter::Comma => "csv.comma",
            Delimiter::Semicolon => "csv.semicolon",
            Delimiter::Tab => "csv.tab",
        }
    }

    /// The character: `.tsv` is tab; otherwise the most frequent of `, ; tab`
    /// on the first line (comma on a tie).
    pub fn resolve(self, path: &str, text: &str) -> char {
        match self {
            Delimiter::Comma => ',',
            Delimiter::Semicolon => ';',
            Delimiter::Tab => '\t',
            Delimiter::Auto if path.to_ascii_lowercase().ends_with(".tsv") => '\t',
            Delimiter::Auto => {
                let first = text.lines().next().unwrap_or("");
                let count = |c: char| first.chars().filter(|x| *x == c).count();
                let (comma, semi, tab) = (count(','), count(';'), count('\t'));
                if tab > comma && tab >= semi {
                    '\t'
                } else if semi > comma {
                    ';'
                } else {
                    ','
                }
            }
        }
    }
}

/// Files at least this large open as a read-only paged preview (1 MiB).
pub const CSV_PREVIEW_BYTES: usize = 1024 * 1024;
/// Rows shown in the preview.
pub const CSV_PREVIEW_ROWS: usize = 5000;

/// Parse delimited text (RFC 4180 quoting: `""` inside quotes is a quote;
/// line breaks inside quotes stay in the cell). At most `max_rows` rows.
pub fn parse_csv(text: &str, delim: char, max_rows: usize) -> (Vec<Vec<String>>, bool) {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    let mut started = false;
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    cell.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                cell.push(c);
            }
            continue;
        }
        match c {
            '"' if cell.is_empty() => {
                quoted = true;
                started = true;
            }
            c if c == delim => {
                row.push(std::mem::take(&mut cell));
                started = true;
            }
            '\r' => {}
            '\n' => {
                row.push(std::mem::take(&mut cell));
                rows.push(std::mem::take(&mut row));
                started = false;
                if rows.len() >= max_rows {
                    return (rows, chars.peek().is_some());
                }
            }
            c => {
                cell.push(c);
                started = true;
            }
        }
    }
    if started || !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        rows.push(row);
    }
    (rows, false)
}

/// Row order for a sort by `col` (numbers as numbers), header row kept first.
pub fn sorted_order(rows: &[Vec<String>], col: usize, desc: bool) -> Vec<usize> {
    let mut idx: Vec<usize> = (1..rows.len()).collect();
    let key = |i: usize| rows[i].get(col).map(String::as_str).unwrap_or("");
    idx.sort_by(|a, b| {
        let (x, y) = (key(*a), key(*b));
        let ord = match (x.trim().parse::<f64>(), y.trim().parse::<f64>()) {
            (Ok(m), Ok(n)) => m.partial_cmp(&n).unwrap_or(std::cmp::Ordering::Equal),
            _ => cosmo_core::files::natural_cmp(x, y),
        };
        if desc { ord.reverse() } else { ord }
    });
    let mut out = Vec::with_capacity(rows.len());
    if !rows.is_empty() {
        out.push(0);
    }
    out.extend(idx);
    out
}

#[cfg(test)]
mod tests {
    use super::{Delimiter, front_matter_len, headings, image_format, image_size, parse_csv, sorted_order};
    use gpui_kit::ImageFormat;

    #[test]
    fn csv_parsing_handles_quotes_and_line_breaks() {
        let (rows, more) = parse_csv("a,b\n\"x, y\",\"say \"\"hi\"\"\"\n\"multi\nline\",2\n", ',', 100);
        assert!(!more);
        assert_eq!(rows, vec![vec!["a", "b"], vec!["x, y", "say \"hi\""], vec!["multi\nline", "2"]]);
        let (rows, more) = parse_csv("1\n2\n3\n", ',', 2);
        assert_eq!((rows.len(), more), (2, true));
        assert_eq!(parse_csv("a;b", ';', 10).0, vec![vec!["a", "b"]]);
    }

    #[test]
    fn delimiter_detection() {
        assert_eq!(Delimiter::Auto.resolve("x.tsv", "a,b"), '\t');
        assert_eq!(Delimiter::Auto.resolve("x.csv", "a;b;c\n"), ';');
        assert_eq!(Delimiter::Auto.resolve("x.csv", "a,b\n"), ',');
        assert_eq!(Delimiter::Semicolon.resolve("x.csv", "a,b"), ';');
    }

    #[test]
    fn sorting_keeps_the_header_and_numbers() {
        let rows: Vec<Vec<String>> = [["n"], ["10"], ["9"], ["100"]].iter().map(|r| r.iter().map(|s| s.to_string()).collect()).collect();
        assert_eq!(sorted_order(&rows, 0, false), vec![0, 2, 1, 3]);
        assert_eq!(sorted_order(&rows, 0, true), vec![0, 3, 1, 2]);
    }

    #[test]
    fn markdown_headings_and_front_matter() {
        let src = "---\ntitle: x\n---\n# Top\n\n```\n# not\n```\n## Sub ##\n#nope\n";
        assert_eq!(front_matter_len(src), Some(17));
        let h = headings(src);
        assert_eq!(h.iter().map(|h| (h.level, h.text.as_str())).collect::<Vec<_>>(), vec![(1, "Top"), (2, "Sub")]);
        assert_eq!(&src[h[0].range.clone()], "# Top");
        assert_eq!(front_matter_len("# a\n---\n"), None);
    }

    #[test]
    fn image_sizes_from_headers() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&[0, 0, 1, 0, 0, 0, 0, 200, 8, 6, 0, 0, 0]);
        assert_eq!(image_size(&png), Some((256, 200)));
        let gif = b"GIF89a\x10\x00\x20\x00\0\0\0";
        assert_eq!(image_size(gif), Some((16, 32)));
        assert_eq!(image_format("a.JPG"), Some(ImageFormat::Jpeg));
        assert_eq!(image_format("a.txt"), None);
    }
}
