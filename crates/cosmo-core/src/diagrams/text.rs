//! Text metrics without a font system: an approximation of Inter and
//! JetBrains Mono advance widths, good enough to size boxes, wrap and
//! truncate the same way on screen and in the SVG export.

/// Advance of one character in ems (Inter).
fn em(c: char) -> f32 {
    match c {
        'i' | 'l' | 'j' | '.' | ',' | ':' | ';' | '\'' | '|' | '!' | '`' | 'I' => 0.27,
        ' ' => 0.28,
        'f' | 't' | 'r' | '(' | ')' | '[' | ']' | '{' | '}' | '/' | '\\' | '-' | '"' => 0.36,
        'm' | 'w' => 0.82,
        'M' | 'W' => 0.9,
        '@' | '%' | '&' => 0.8,
        '0'..='9' => 0.6,
        'A'..='Z' => 0.68,
        'a'..='z' => 0.55,
        '·' | '•' => 0.3,
        '«' | '»' => 0.5,
        c if c.is_ascii() => 0.55,
        _ => 0.62,
    }
}

/// Width of `s` at `size` px.
pub fn width(s: &str, size: f32, mono: bool, bold: bool) -> f32 {
    if mono {
        return s.chars().count() as f32 * size * 0.6;
    }
    let w: f32 = s.chars().map(em).sum::<f32>() * size;
    if bold { w * 1.05 } else { w }
}

/// `s` cut with an ellipsis to fit `max` px.
pub fn truncate(s: &str, size: f32, mono: bool, bold: bool, max: f32) -> String {
    if width(s, size, mono, bold) <= max {
        return s.to_string();
    }
    let ell = width("…", size, mono, bold);
    let mut out = String::new();
    let mut w = 0.;
    for c in s.chars() {
        let cw = if mono { size * 0.6 } else { em(c) * size * if bold { 1.05 } else { 1. } };
        if w + cw + ell > max {
            break;
        }
        w += cw;
        out.push(c);
    }
    out.trim_end().to_string() + "…"
}

/// Lines of `s` wrapped at word boundaries to `max` px (long words are
/// broken); at most `max_lines`, the last truncated with an ellipsis.
pub fn wrap(s: &str, size: f32, mono: bool, bold: bool, max: f32, max_lines: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for para in s.split('\n') {
        let mut line = String::new();
        for word in para.split(' ') {
            let candidate = if line.is_empty() { word.to_string() } else { format!("{line} {word}") };
            if width(&candidate, size, mono, bold) <= max || line.is_empty() && width(word, size, mono, bold) <= max {
                line = candidate;
                continue;
            }
            if !line.is_empty() {
                out.push(std::mem::take(&mut line));
            }
            // a word wider than the line is broken
            let mut piece = String::new();
            for c in word.chars() {
                piece.push(c);
                if width(&piece, size, mono, bold) > max && piece.chars().count() > 1 {
                    let last = piece.pop().unwrap_or(' ');
                    out.push(std::mem::take(&mut piece));
                    piece.push(last);
                }
            }
            line = piece;
        }
        out.push(line);
        if out.len() > max_lines {
            break;
        }
    }
    if out.len() > max_lines {
        out.truncate(max_lines);
        if let Some(last) = out.last_mut() {
            *last = truncate(&format!("{last} …"), size, mono, bold, max);
            if !last.ends_with('…') {
                last.push('…');
            }
        }
    }
    out
}

/// Number of lines `s` takes in a box `max` px wide.
pub fn line_count(s: &str, size: f32, max: f32) -> usize {
    if s.is_empty() { 0 } else { wrap(s, size, false, false, max, 200).len() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wraps_and_truncates() {
        let lines = wrap("Workspace, terminals, review, memory, crews and a long tail of other things", 11., false, false, 120., 2);
        assert_eq!(lines.len(), 2);
        assert!(lines[1].ends_with('…'));
        assert!(width(&truncate("a very long label indeed", 12., false, true, 60.), 12., false, true) <= 60.);
    }
}
