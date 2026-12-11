//! UI text. Every string on screen goes through [`t`]. The app's own keys
//! live in `locales/<code>.json` of this crate and are looked up first; all
//! other keys come from `cosmo_core::i18n` (same locale, English fallback).
//! A new language adds one file here and one in core.

use std::collections::HashMap;
use std::sync::OnceLock;

/// (code, JSON source) — same codes as `cosmo_core::i18n::LOCALES`.
const LOCALES: &[(&str, &str)] = &[("en", include_str!("../locales/en.json")), ("tr", include_str!("../locales/tr.json"))];

/// Use the language setting (`system` or a code). Tests always run in
/// English, whatever the machine's language.
pub fn apply(setting: &str) {
    cosmo_core::i18n::set_locale(if cfg!(test) { "en" } else { setting });
}

fn tables() -> &'static HashMap<&'static str, HashMap<String, String>> {
    static TABLES: OnceLock<HashMap<&'static str, HashMap<String, String>>> = OnceLock::new();
    TABLES.get_or_init(|| LOCALES.iter().map(|(code, src)| (*code, serde_json::from_str(src).unwrap_or_default())).collect())
}

fn own(key: &str) -> Option<String> {
    let current = cosmo_core::i18n::locale();
    let t = tables();
    t.get(current.as_str()).and_then(|tb| tb.get(key)).or_else(|| t.get("en").and_then(|tb| tb.get(key))).cloned()
}

/// Translate a key.
pub fn t(key: &str) -> String {
    own(key).unwrap_or_else(|| cosmo_core::i18n::t(key))
}

/// Translate and substitute `{name}` placeholders.
pub fn tf(key: &str, args: &[(&str, &str)]) -> String {
    let mut s = t(key);
    for (k, v) in args {
        s = s.replace(&format!("{{{k}}}"), v);
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_catalog_parses_and_has_no_blank_values() {
        let en = tables().get("en").expect("en");
        assert!(en.len() > 50);
        for (k, v) in en {
            assert!(!v.trim().is_empty(), "{k} is blank");
        }
    }

    /// Every Turkish key of the app exists in English, none is blank, and
    /// the placeholders match.
    #[test]
    fn turkish_matches_english() {
        let p = cosmo_core::i18n::parity_problems(include_str!("../locales/en.json"), include_str!("../locales/tr.json"));
        assert!(p.is_empty(), "tr.json:\n{}", p.join("\n"));
    }

    /// Every literal key passed to `t(...)` / `tf(...)` in this crate resolves
    /// in the app catalogue or in core's, so no raw key reaches the screen.
    #[test]
    fn every_used_key_exists() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut missing = Vec::new();
        let mut stack = vec![root];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).expect("src dir").flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                    continue;
                }
                let src = std::fs::read_to_string(&path).unwrap_or_default();
                for pat in ["t(\"", "tf(\""] {
                    for (ix, _) in src.match_indices(pat) {
                        // Skip identifiers that merely end in `t` (e.g. `hint("`).
                        let prev = src[..ix].chars().last().unwrap_or(' ');
                        if prev.is_alphanumeric() || prev == '_' {
                            continue;
                        }
                        let rest = &src[ix + pat.len()..];
                        let Some(end) = rest.find('"') else { continue };
                        let key = &rest[..end];
                        if key.contains('{') || !key.contains('.') {
                            continue;
                        }
                        if t(key) == key {
                            missing.push(format!("{}: {key}", path.file_name().unwrap_or_default().to_string_lossy()));
                        }
                    }
                }
            }
        }
        missing.sort();
        missing.dedup();
        assert!(missing.is_empty(), "missing keys:\n{}", missing.join("\n"));
    }
}
