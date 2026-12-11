//! Small shared value types.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// Seconds since the Unix epoch.
pub fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or_default()
}

/// A short, sortable, unique-enough id: `<prefix>-<base36 time><counter>`.
pub fn new_id(prefix: &str) -> String {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed) % 1296;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default();
    format!("{prefix}-{}{:0>2}", base36(millis), base36(n as u64))
}

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// "now", "5m", "3h", "2d" (Turkish: "şimdi", "5 dk", ...) — compact
/// relative time for dense lists.
pub fn ago(ts: i64) -> String {
    let d = (now() - ts).max(0);
    // Short, in the language the app shows ("5m", "5 dk").
    let n = |v: i64| v.to_string();
    match d {
        0..=44 => crate::i18n::t("ago.now"),
        45..=3599 => crate::i18n::tf("ago.minutes", &[("n", &n((d / 60).max(1)))]),
        3600..=86_399 => crate::i18n::tf("ago.hours", &[("n", &n(d / 3600))]),
        _ => crate::i18n::tf("ago.days", &[("n", &n(d / 86_400))]),
    }
}

/// Lower-case, dash separated, ASCII only.
pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for ch in s.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "untitled".into() } else { out }
}

/// A file name (without extension) for a name in any language: like
/// [`slug`], but letters and digits of every script are kept (`Kararlar ş` →
/// `kararlar-ş`, `Öğrenilenler` → `öğrenilenler`), so names written in
/// Turkish, German or Japanese do not all become `untitled`. Everything else,
/// which covers every character Windows, macOS or Linux refuses in a file name
/// (`<>:"/\|?*`, control characters, trailing dots and spaces), becomes a
/// dash; Windows device names (`con`, `nul`, `com1`…) get a suffix.
pub fn file_slug(s: &str) -> String {
    let mut out = String::new();
    for ch in s.trim().chars() {
        // Combining accents (a name typed or pasted in decomposed form) belong to the letter before them.
        let accent = ('\u{300}'..='\u{36f}').contains(&ch) && !out.is_empty() && !out.ends_with('-');
        if ch == '\u{130}' {
            out.push('i'); // Turkish İ; `to_lowercase` would add a combining dot.
        } else if ch.is_alphanumeric() || accent {
            out.extend(ch.to_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-');
    const RESERVED: [&str; 22] = [
        "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6",
        "lpt7", "lpt8", "lpt9",
    ];
    match out {
        "" => "untitled".into(),
        r if RESERVED.contains(&r) => format!("{r}-note"),
        _ => out.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_slug_keeps_every_script() {
        assert_eq!(file_slug("  Hello, World! "), "hello-world", "ASCII names keep their old file names");
        assert_eq!(file_slug("Kararlar ş"), "kararlar-ş");
        assert_eq!(file_slug("Öğrenilenler"), "öğrenilenler");
        assert_eq!(file_slug("Çalışma Düzeni"), "çalışma-düzeni");
        assert_eq!(file_slug("İstanbul"), "istanbul");
        assert_eq!(file_slug("日本語のメモ"), "日本語のメモ");
        assert_ne!(file_slug("Öneriler"), file_slug("Görevler"), "two Turkish names never share a file");
        assert_eq!(file_slug("s\u{327}ifre"), "s\u{327}ifre", "a decomposed ş keeps its cedilla");
        assert_eq!(file_slug("a<b>c:d\"e/f\\g|h?i*j"), "a-b-c-d-e-f-g-h-i-j");
        assert_eq!(file_slug("notes. "), "notes");
        assert_eq!(file_slug("\u{7}tab\tname\n"), "tab-name");
        assert_eq!(file_slug("CON"), "con-note");
        assert_eq!(file_slug("lpt1"), "lpt1-note");
        assert_eq!(file_slug("***"), "untitled");
    }

    #[test]
    fn slug_is_clean() {
        assert_eq!(slug("  Hello, World! "), "hello-world");
        assert_eq!(slug("***"), "untitled");
    }

    #[test]
    fn ids_are_unique() {
        assert_ne!(new_id("t"), new_id("t"));
    }
}
