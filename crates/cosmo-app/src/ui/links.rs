//! Web addresses in text the app shows (a chat message, a selection), for
//! the menus that open them in the system's browser.

/// Whether `text` is a web address (`http://…`, `https://…`).
pub fn web_address(text: &str) -> bool {
    let lower = text.trim().to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// The web addresses in `text`, in order, each once (trailing punctuation
/// and a Markdown link's closing bracket left off).
pub fn web_links(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in text.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '`' | '(' | '[')) {
        if !web_address(word) {
            continue;
        }
        let url = word.trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']', '}', '*', '_']);
        if url.len() > "https://".len() && !out.iter().any(|u| u == url) {
            out.push(url.to_string());
        }
    }
    out
}

/// A web address short enough for a menu row: no scheme, at most 48
/// characters.
pub fn short_url(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r).trim_end_matches('/');
    if rest.chars().count() <= 48 {
        return rest.to_string();
    }
    let mut s: String = rest.chars().take(47).collect();
    s.push('\u{2026}');
    s
}

#[cfg(test)]
mod tests {
    #[test]
    fn links_are_found_in_messages() {
        let text = "Running at http://localhost:5173/. See [the docs](https://example.com/docs), or <https://example.com/docs>. ftp://x is not one.";
        assert_eq!(super::web_links(text), ["http://localhost:5173/", "https://example.com/docs"]);
        assert_eq!(super::short_url("https://example.com/"), "example.com");
        assert_eq!(super::short_url(&format!("https://example.com/{}", "a".repeat(60))).chars().count(), 48);
        assert!(super::web_address(" HTTPS://example.com "));
        assert!(!super::web_address("file:///etc/passwd") && !super::web_address("mailto:a@b.c"));
    }
}
