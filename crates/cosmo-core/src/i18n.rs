//! Localisation. All UI text goes through [`t`]; strings live in
//! `locales/<code>.json`. Adding a language = adding a file and a line in
//! [`LOCALES`]. Missing keys fall back to English, then to the key itself.
//!
//! The setting may be `system` (Settings → Appearance → Language:
//! System): the OS language when Cosmo has it, else English.

use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};

/// (code, native name, JSON source)
pub const LOCALES: &[(&str, &str, &str)] = &[("en", "English", include_str!("../locales/en.json")), ("tr", "Türkçe", include_str!("../locales/tr.json"))];

/// The setting that follows the OS language.
pub const SYSTEM: &str = "system";

struct Catalog {
    current: String,
    tables: HashMap<String, HashMap<String, String>>,
}

fn catalog() -> &'static RwLock<Catalog> {
    static CATALOG: OnceLock<RwLock<Catalog>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        let tables = LOCALES
            .iter()
            .map(|(code, _, src)| {
                let table: HashMap<String, String> = serde_json::from_str(src).unwrap_or_default();
                (code.to_string(), table)
            })
            .collect();
        RwLock::new(Catalog { current: "en".into(), tables })
    })
}

/// The language a setting means: a known code as is; `system` (or an
/// unknown code) the OS language (`tr-TR` → `tr`) when Cosmo has it, else
/// English.
pub fn resolve(setting: &str, system: Option<&str>) -> String {
    let known = |code: &str| LOCALES.iter().any(|(c, _, _)| *c == code);
    let s = setting.trim().to_ascii_lowercase();
    if s != SYSTEM && known(&s) {
        return s;
    }
    if s == SYSTEM {
        let lang = system.unwrap_or("").split(['-', '_', '.']).next().unwrap_or("").to_ascii_lowercase();
        if known(&lang) {
            return lang;
        }
    }
    "en".into()
}

/// The OS language (`tr-TR`), if it can be read.
pub fn system_locale() -> Option<String> {
    sys_locale::get_locale()
}

/// Use a language setting (a code or `system`).
pub fn set_locale(setting: &str) {
    let code = resolve(setting, system_locale().as_deref());
    if let Ok(mut c) = catalog().write()
        && c.tables.contains_key(&code)
    {
        c.current = code;
    }
}

pub fn locale() -> String {
    catalog().read().map(|c| c.current.clone()).unwrap_or_else(|_| "en".into())
}

/// Translate a key.
pub fn t(key: &str) -> String {
    let Ok(c) = catalog().read() else { return key.to_string() };
    c.tables
        .get(&c.current)
        .and_then(|tb| tb.get(key))
        .or_else(|| c.tables.get("en").and_then(|tb| tb.get(key)))
        .cloned()
        .unwrap_or_else(|| key.to_string())
}

/// Translate and substitute `{name}` placeholders.
pub fn tf(key: &str, args: &[(&str, &str)]) -> String {
    let mut s = t(key);
    for (k, v) in args {
        s = s.replace(&format!("{{{k}}}"), v);
    }
    s
}

/// The `{name}` placeholders of a string, sorted, each once.
pub fn placeholders(s: &str) -> Vec<String> {
    let mut out = vec![];
    let mut rest = s;
    while let Some(i) = rest.find('{') {
        rest = &rest[i + 1..];
        let Some(j) = rest.find('}') else { break };
        let name = &rest[..j];
        if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            out.push(name.to_string());
        }
        rest = &rest[j + 1..];
    }
    out.sort();
    out.dedup();
    out
}

/// Problems of a translation against English: keys English lacks, blank
/// values, placeholders that differ. Missing keys are fine (English is used).
pub fn parity_problems(en: &str, other: &str) -> Vec<String> {
    let en: HashMap<String, String> = serde_json::from_str(en).expect("en.json");
    let other: HashMap<String, String> = serde_json::from_str(other).expect("translation json");
    let mut problems = vec![];
    for (k, v) in &other {
        match en.get(k) {
            None => problems.push(format!("{k}: not in en.json")),
            Some(e) => {
                if v.trim().is_empty() {
                    problems.push(format!("{k}: blank"));
                } else if placeholders(e) != placeholders(v) {
                    problems.push(format!("{k}: placeholders {:?} vs {:?}", placeholders(e), placeholders(v)));
                }
            }
        }
    }
    problems.sort();
    problems
}

#[cfg(test)]
mod tests {
    #[test]
    fn english_catalog_parses_and_falls_back() {
        assert_eq!(super::t("nav.inbox"), "Inbox");
        assert_eq!(super::t("no.such.key"), "no.such.key");
        assert_eq!(super::tf("tasks.count", &[("n", "3")]), "3 tasks");
    }

    #[test]
    fn system_setting_follows_the_os_language() {
        use super::resolve;
        assert_eq!(resolve("system", Some("tr-TR")), "tr");
        assert_eq!(resolve("system", Some("tr_TR.UTF-8")), "tr");
        assert_eq!(resolve("system", Some("de-DE")), "en");
        assert_eq!(resolve("system", None), "en");
        assert_eq!(resolve("tr", Some("en-US")), "tr");
        assert_eq!(resolve("en", Some("tr-TR")), "en");
        assert_eq!(resolve("xx", Some("tr-TR")), "en");
    }

    #[test]
    fn placeholders_are_found() {
        assert_eq!(super::placeholders("{n} of {total} — {n}"), ["n", "total"]);
        assert!(super::placeholders("a {b c} {}").is_empty());
    }

    /// Every Turkish key exists in English, none is blank, and the
    /// placeholders match.
    #[test]
    fn turkish_matches_english() {
        let p = super::parity_problems(include_str!("../locales/en.json"), include_str!("../locales/tr.json"));
        assert!(p.is_empty(), "tr.json:\n{}", p.join("\n"));
    }
}
