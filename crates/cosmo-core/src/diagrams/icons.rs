//! Cloud icon packs (AWS, Azure, Google Cloud, OCI, Huawei, Alibaba) the
//! user downloaded from the vendor and imports, and the match from a node's
//! `data.provider` / `data.service` / `data.icon` to an icon of a pack.
//! Cosmo ships no vendor icons.
//!
//! The ZIP (or folder) is untrusted input:
//! - the ZIP is read here (central directory, stored / deflate entries
//!   inflated with an output limit), every size checked before anything is
//!   decompressed;
//! - only .svg and .png entries are taken; symlinks, directories,
//!   `__MACOSX`, dot files and any absolute, drive-letter, `..`, NUL or too
//!   deep name are skipped;
//! - names from the pack are never used as paths: icons are stored as
//!   `icons/000001.svg` … under `<data>/<provider>/<pack id>/`;
//! - the ZIP size, entry count, icon size, icon count and total size are
//!   capped;
//! - SVGs are sanitised (no DOCTYPE / entities, scripts, foreignObject,
//!   event handlers, external references) and must be `<svg>` documents;
//!   PNGs must carry the PNG signature. Nothing from a pack is executed.
//!
//! Packs imported by the earlier app (same folder layout and `index.json`)
//! are read as they are.

use super::icon_aliases::ALIASES;
use super::{Node, is_container};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

pub const PROVIDERS: &[&str] = &["aws", "azure", "gcp", "oci", "huawei", "alibaba"];

pub struct Limits;
impl Limits {
    pub const ZIP_BYTES: u64 = 256 * 1024 * 1024;
    pub const ENTRIES: usize = 40_000;
    pub const ICON_BYTES: u64 = 2 * 1024 * 1024;
    pub const ICONS: usize = 12_000;
    pub const TOTAL_BYTES: u64 = 200 * 1024 * 1024;
    pub const DEPTH: usize = 12;
    pub const NAME_LENGTH: usize = 512;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IconError {
    NotZip(String),
    TooBig(String),
    TooManyEntries(String),
    NoIcons,
    ProviderUnknown,
    Io(String),
}

impl std::fmt::Display for IconError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            IconError::NotZip(d) => write!(f, "not a readable ZIP ({d})"),
            IconError::TooBig(d) => write!(f, "too large ({d})"),
            IconError::TooManyEntries(d) => write!(f, "too many entries ({d})"),
            IconError::NoIcons => write!(f, "no SVG or PNG icons found"),
            IconError::ProviderUnknown => write!(f, "the provider could not be recognised"),
            IconError::Io(d) => write!(f, "{d}"),
        }
    }
}
impl std::error::Error for IconError {}

// ---- ZIP -------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ZipEntry {
    pub name: String,
    pub method: u16,
    pub compressed: u64,
    pub size: u64,
    pub offset: u64,
    pub symlink: bool,
    pub directory: bool,
    pub encrypted: bool,
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    b.get(i..i + 2).map(|s| u16::from_le_bytes([s[0], s[1]]))
}
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    b.get(i..i + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}
fn u64_at(b: &[u8], i: usize) -> Option<u64> {
    b.get(i..i + 8).map(|s| u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}

/// Central directory of a ZIP (ZIP64 included).
pub fn list_zip(buf: &[u8]) -> Result<Vec<ZipEntry>, IconError> {
    let bad = |w: &str| IconError::NotZip(w.into());
    if buf.len() < 22 {
        return Err(bad("too short"));
    }
    let lo = buf.len().saturating_sub(22 + 65535);
    let e = (lo..=buf.len() - 22).rev().find(|&i| u32_at(buf, i) == Some(0x0605_4b50)).ok_or_else(|| bad("no end of central directory"))?;
    let mut count = u16_at(buf, e + 10).ok_or_else(|| bad("eocd"))? as u64;
    let mut cd = u32_at(buf, e + 16).ok_or_else(|| bad("eocd"))? as u64;
    if e >= 20 && u32_at(buf, e - 20) == Some(0x0706_4b50) {
        let z = u64_at(buf, e - 12).ok_or_else(|| bad("zip64"))? as usize;
        if z.checked_add(56).is_none_or(|end| end > buf.len()) || u32_at(buf, z) != Some(0x0606_4b50) {
            return Err(bad("bad zip64 record"));
        }
        count = u64_at(buf, z + 32).ok_or_else(|| bad("zip64"))?;
        cd = u64_at(buf, z + 48).ok_or_else(|| bad("zip64"))?;
    }
    if count as usize > Limits::ENTRIES {
        return Err(IconError::TooManyEntries(count.to_string()));
    }
    let mut out = vec![];
    let mut p = cd as usize;
    for _ in 0..count {
        if u32_at(buf, p) != Some(0x0201_4b50) {
            return Err(bad("bad central directory"));
        }
        let rd16 = |o: usize| u16_at(buf, p + o).ok_or_else(|| bad("truncated"));
        let rd32 = |o: usize| u32_at(buf, p + o).ok_or_else(|| bad("truncated"));
        let made_by = rd16(4)? >> 8;
        let flags = rd16(8)?;
        let method = rd16(10)?;
        let mut compressed = rd32(20)? as u64;
        let mut size = rd32(24)? as u64;
        let name_len = rd16(28)? as usize;
        let extra_len = rd16(30)? as usize;
        let comment_len = rd16(32)? as usize;
        let external = rd32(38)?;
        let mut offset = rd32(42)? as u64;
        let end = p + 46 + name_len + extra_len + comment_len;
        if end > buf.len() {
            return Err(bad("truncated central directory"));
        }
        let raw = &buf[p + 46..p + 46 + name_len];
        let name = if flags & 0x800 != 0 { String::from_utf8_lossy(raw).to_string() } else { raw.iter().map(|&c| c as char).collect() };
        if size == 0xffff_ffff || compressed == 0xffff_ffff || offset == 0xffff_ffff {
            let mut x = p + 46 + name_len;
            let xend = x + extra_len;
            while x + 4 <= xend {
                let id = u16_at(buf, x).unwrap_or(0);
                let len = u16_at(buf, x + 2).unwrap_or(0) as usize;
                if id == 1 {
                    let mut q = x + 4;
                    let lim = x + 4 + len;
                    if size == 0xffff_ffff && q + 8 <= lim {
                        size = u64_at(buf, q).unwrap_or(u64::MAX);
                        q += 8;
                    }
                    if compressed == 0xffff_ffff && q + 8 <= lim {
                        compressed = u64_at(buf, q).unwrap_or(u64::MAX);
                        q += 8;
                    }
                    if offset == 0xffff_ffff && q + 8 <= lim {
                        offset = u64_at(buf, q).unwrap_or(u64::MAX);
                    }
                }
                x += 4 + len;
            }
        }
        let mode = if made_by == 3 { external >> 16 } else { 0 };
        out.push(ZipEntry {
            directory: name.ends_with('/') || mode & 0o170000 == 0o040000 || external & 0x10 != 0,
            name,
            method,
            compressed,
            size,
            offset,
            symlink: mode & 0o170000 == 0o120000,
            encrypted: flags & 1 != 0,
        });
        p = end;
    }
    Ok(out)
}

/// Decompressed bytes of one entry; never more than `max` bytes.
pub fn read_entry(buf: &[u8], e: &ZipEntry, max: u64) -> Result<Vec<u8>, IconError> {
    if e.encrypted {
        return Err(IconError::NotZip(format!("encrypted: {}", e.name)));
    }
    if e.size > max {
        return Err(IconError::TooBig(e.name.clone()));
    }
    let off = e.offset as usize;
    if u32_at(buf, off) != Some(0x0403_4b50) {
        return Err(IconError::NotZip(format!("bad local header: {}", e.name)));
    }
    let start = off + 30 + u16_at(buf, off + 26).unwrap_or(0) as usize + u16_at(buf, off + 28).unwrap_or(0) as usize;
    let end = start.checked_add(e.compressed as usize).filter(|&x| x <= buf.len()).ok_or_else(|| IconError::NotZip(format!("truncated: {}", e.name)))?;
    let data = &buf[start..end];
    let out = match e.method {
        0 => data.to_vec(),
        8 => miniz_oxide::inflate::decompress_to_vec_with_limit(data, max as usize).map_err(|_| IconError::TooBig(e.name.clone()))?,
        m => return Err(IconError::NotZip(format!("compression {m}: {}", e.name))),
    };
    if out.len() as u64 != e.size {
        return Err(IconError::NotZip(format!("size mismatch: {}", e.name)));
    }
    Ok(out)
}

// ---- names and variants ----------------------------------------------------

/// Why an entry name is refused, or None for a plain relative path.
pub fn unsafe_name(name: &str) -> Option<&'static str> {
    if name.is_empty() || name.len() > Limits::NAME_LENGTH {
        return Some("length");
    }
    if name.contains('\0') {
        return Some("nul");
    }
    let n = name.replace('\\', "/");
    let b = n.as_bytes();
    if n.starts_with('/') || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':') {
        return Some("absolute");
    }
    let parts: Vec<&str> = n.split('/').filter(|p| !p.is_empty()).collect();
    if parts.iter().any(|p| *p == ".." || *p == ".") {
        return Some("dot-segment");
    }
    if parts.len() > Limits::DEPTH {
        return Some("depth");
    }
    None
}

fn is_junk(name: &str) -> bool {
    name.replace('\\', "/").split('/').any(|p| p == "__MACOSX" || (p.starts_with('.') && p != ".." && p != "."))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IconKind {
    Service,
    Resource,
    Group,
    Category,
}

impl IconKind {
    fn rank(&self) -> u8 {
        match self {
            IconKind::Service => 0,
            IconKind::Resource => 1,
            IconKind::Group => 2,
            IconKind::Category => 3,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct IconEntry {
    pub name: String,
    pub stem: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alt: Vec<String>,
    pub kind: IconKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub file: String,
    pub format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<f32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackIndex {
    pub version: u32,
    pub provider: String,
    pub pack_id: String,
    pub name: String,
    pub source: String,
    pub imported_at: String,
    pub bytes: u64,
    pub icons: Vec<IconEntry>,
}

fn re(s: &str) -> Regex {
    Regex::new(s).expect("icon regex")
}

/// Display name of a pack file from its stem: vendor prefixes and size / colour suffixes removed.
pub fn icon_name_from_stem(stem: &str) -> String {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    let rs = R.get_or_init(|| {
        vec![
            re(r"(?i)^(Arch-Category|Arch|Res)_"),
            re(r"(?i)^\d+-icon-service-"),
            re(r"(?i)@\d+x$"),
            re(r"(?i)[-_](light|dark)$"),
            re(r"(?i)-\d{2,4}-color(-rgb)?$"),
            re(r"(?i)[-_](color|rgb|colou?r)$"),
            re(r"(?i)[-_]\d{2,3}(px)?$"),
            re(r"(?i)[-_](light|dark)$"),
        ]
    });
    let mut s = stem.to_string();
    for r in rs {
        s = r.replace(&s, "").to_string();
    }
    s.replace(['_', '-'], " ").split_whitespace().collect::<Vec<_>>().join(" ")
}

pub struct Described {
    pub stem: String,
    pub name: String,
    pub kind: IconKind,
    pub category: Option<String>,
    pub alt: Vec<String>,
    pub format: String,
}

/// Kind, category and alternate names of a pack file from its path.
pub fn describe_path(path: &str) -> Option<Described> {
    let norm = path.replace('\\', "/");
    let parts: Vec<&str> = norm.split('/').filter(|p| !p.is_empty()).collect();
    let file = parts.last()?;
    let (stem, ext) = file.rsplit_once('.')?;
    let format = ext.to_ascii_lowercase();
    if format != "svg" && format != "png" {
        return None;
    }
    let dirs = &parts[..parts.len() - 1];
    let lower: Vec<String> = dirs.iter().map(|d| d.to_ascii_lowercase()).collect();
    let stem_l = stem.to_ascii_lowercase();
    let kind = if stem_l.starts_with("arch-category_") || lower.iter().any(|d| d.starts_with("category-icons")) {
        IconKind::Category
    } else if lower.iter().any(|d| d.starts_with("architecture-group-icons")) {
        IconKind::Group
    } else if stem_l.starts_with("res_") || lower.iter().any(|d| d.starts_with("resource-icons")) {
        IconKind::Resource
    } else {
        IconKind::Service
    };
    let category = if let Some(aws) = dirs.iter().find(|d| d.starts_with("Arch_") || d.starts_with("Res_")) {
        Some(aws.trim_start_matches("Arch_").trim_start_matches("Res_").replace(['-', '_'], " "))
    } else {
        lower.iter().rposition(|d| d == "icons").and_then(|i| dirs.get(i + 1)).filter(|_| true).map(|s| s.to_string()).filter(|_| lower.len() > 1)
    };
    let name = icon_name_from_stem(stem);
    if name.is_empty() {
        return None;
    }
    let mut alt = vec![];
    let fmt_dir = dirs.len() >= 2 && matches!(lower[lower.len() - 1].as_str(), "svg" | "png");
    if fmt_dir {
        alt.push(dirs[dirs.len() - 2].to_string());
    } else if let Some(last) = dirs.last()
        && !last.chars().all(|c| c.is_ascii_digit())
        && icon_name_from_stem(last).eq_ignore_ascii_case(&name)
    {
        alt.push(last.to_string());
    }
    alt.retain(|a| *a != name);
    Some(Described { stem: stem.to_string(), name, kind, category, alt, format })
}

/// Preference among variants of one icon: SVG, 64 / 48 px, light, not @5x.
pub fn variant_score(path: &str, format: &str) -> i32 {
    static SIZE: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (a, b) = SIZE.get_or_init(|| (re(r"(?i)[-_](\d{2,3})(?:@\d+x)?(?:[-_](?:light|dark))?\.(svg|png)$"), re(r"/(\d{2,3})/[^/]*$")));
    let norm = path.replace('\\', "/");
    let file = norm.rsplit('/').next().unwrap_or("");
    let mut s = if format == "svg" { 100 } else { 0 };
    let px: u32 = a.captures(file).or_else(|| b.captures(&norm)).and_then(|c| c[1].parse().ok()).unwrap_or(0);
    s += match px {
        64 => 30,
        48 => 28,
        32 => 20,
        16 => 5,
        _ => 10,
    };
    let lf = file.to_ascii_lowercase();
    if lf.contains("@") && lf.rsplit_once('.').is_some_and(|(st, _)| st.rsplit('@').next().is_some_and(|x| x.ends_with('x') && x[..x.len() - 1].chars().all(|c| c.is_ascii_digit()))) {
        s -= 50;
    }
    if lf.ends_with("-dark.svg") || lf.ends_with("_dark.svg") || lf.ends_with("-dark.png") || lf.ends_with("_dark.png") {
        s -= 20;
    }
    s
}

// ---- provider detection ----------------------------------------------------

/// The provider an icon pack belongs to, from its paths, or None when unclear.
pub fn detect_provider(paths: &[String], zip_name: &str) -> Option<&'static str> {
    static R: OnceLock<[Regex; 6]> = OnceLock::new();
    let [aws3, aws1, azure, gcp, oci, _] = R.get_or_init(|| {
        [
            re(r"(^|/)(architecture-service-icons|architecture-group-icons|resource-icons|category-icons)_|(^|/)(arch|res)_(amazon|aws)[-_]"),
            re(r"(^|/)(arch|res)_"),
            re(r"azure_public_service_icons|/\d+-icon-service-|^\d+-icon-service-"),
            re(r"google[-_ ]?cloud|\bgcp\b"),
            re(r"\boci\b|oracle"),
            re(r"x"),
        ]
    });
    const GCP: &[&str] = &["bigquery", "cloud run", "cloudrun", "compute engine", "computeengine", "gke", "kubernetes engine", "cloud storage", "pubsub", "pub sub", "cloud sql", "cloudsql", "vertex", "spanner", "looker", "apigee", "anthos", "alloydb", "dataflow", "dataproc", "firestore"];
    let mut score: HashMap<&str, i32> = PROVIDERS.iter().map(|p| (*p, 0)).collect();
    for raw in std::iter::once(zip_name).chain(paths.iter().take(20_000).map(String::as_str)) {
        let p = raw.to_ascii_lowercase().replace('\\', "/");
        let last = p.rsplit('/').next().unwrap_or("");
        if aws3.is_match(&p) {
            *score.get_mut("aws").expect("aws") += 3;
        } else if aws1.is_match(&p) {
            *score.get_mut("aws").expect("aws") += 1;
        }
        if azure.is_match(&p) || azure.is_match(last) {
            *score.get_mut("azure").expect("azure") += 3;
        }
        if gcp.is_match(&p) {
            *score.get_mut("gcp").expect("gcp") += 2;
        }
        let flat = p.replace(['_', '-'], " ");
        if GCP.iter().any(|g| flat.contains(&format!("{g}/")) || flat.contains(&format!("/{g}.")) || flat.starts_with(&format!("{g}/"))) {
            *score.get_mut("gcp").expect("gcp") += 1;
        }
        if oci.is_match(&flat) {
            *score.get_mut("oci").expect("oci") += 2;
        }
        if p.contains("huawei") {
            *score.get_mut("huawei").expect("huawei") += 3;
        }
        if p.contains("alibaba") || p.contains("aliyun") {
            *score.get_mut("alibaba").expect("alibaba") += 3;
        }
    }
    let mut ranked: Vec<(&str, i32)> = score.into_iter().collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let (top, second) = (ranked[0], ranked[1]);
    if top.1 < 3 || second.1 * 2 > top.1 {
        return None;
    }
    PROVIDERS.iter().find(|p| **p == top.0).copied()
}

// ---- SVG / PNG checks ------------------------------------------------------

/// A sanitised SVG document, or None when the text is not an SVG.
pub fn sanitize_svg(text: &str) -> Option<String> {
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    let rs = R.get_or_init(|| {
        vec![
            re(r"(?s)<\?.*?\?>"),
            re(r"(?is)<!DOCTYPE(?:[^\[>]|\[.*?\])*>"),
            re(r"(?is)<!ENTITY.*?>"),
            re(r"(?s)<!--.*?-->"),
        ]
    });
    let mut s = text.trim_start_matches('\u{feff}').to_string();
    for r in rs {
        s = r.replace_all(&s, "").to_string();
    }
    let s = s.trim().to_string();
    static OPEN: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (open, close) = OPEN.get_or_init(|| (re(r"(?i)^<svg[\s>]"), re(r"(?i)</svg\s*>\s*$")));
    if !open.is_match(&s) || !close.is_match(&s) {
        return None;
    }
    static TAGS: OnceLock<Vec<(Regex, Regex)>> = OnceLock::new();
    let tags = TAGS.get_or_init(|| {
        ["script", "foreignObject", "iframe", "embed", "object", "audio", "video", "handler", "listener"]
            .iter()
            .map(|t| (re(&format!(r"(?is)<{t}\b.*?</{t}\s*>")), re(&format!(r"(?is)<{t}\b[^>]*/?>"))))
            .collect()
    });
    let mut s = s;
    for (a, b) in tags {
        s = a.replace_all(&s, "").to_string();
        s = b.replace_all(&s, "").to_string();
    }
    static ATTRS: OnceLock<(Regex, Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (on, href, import, url, js) = ATTRS.get_or_init(|| {
        (
            re(r#"(?i)\s(on[a-z0-9_-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)"#),
            re(r#"(?i)\s((?:xlink:)?href|src)\s*=\s*("([^"]*)"|'([^']*)')"#),
            re(r"(?i)@import[^;]*;?"),
            re(r#"(?i)url\(\s*['"]?([^)'"]*)['"]?\s*\)"#),
            re(r"(?i)javascript:"),
        )
    });
    s = on.replace_all(&s, "").to_string();
    static DATA: OnceLock<Regex> = OnceLock::new();
    let data = DATA.get_or_init(|| re(r"(?i)^data:image/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$"));
    s = href
        .replace_all(&s, |c: &regex::Captures| {
            let v = c.get(3).or(c.get(4)).map(|m| m.as_str().trim()).unwrap_or("");
            if v.starts_with('#') || data.is_match(v) { c[0].to_string() } else { String::new() }
        })
        .to_string();
    s = import.replace_all(&s, "").to_string();
    s = url
        .replace_all(&s, |c: &regex::Captures| if c[1].trim().starts_with('#') { c[0].to_string() } else { "none".to_string() })
        .to_string();
    s = js.replace_all(&s, "").to_string();
    Some(s)
}

/// Width / height of an SVG from its viewBox (or width / height attributes).
pub fn svg_size(svg: &str) -> Option<(f32, f32)> {
    static R: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (head, vb, w, h) = R.get_or_init(|| {
        (
            re(r"(?is)<svg\b[^>]*>"),
            re(r#"(?i)viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)"#),
            re(r#"(?i)\swidth\s*=\s*["']?([\d.]+)"#),
            re(r#"(?i)\sheight\s*=\s*["']?([\d.]+)"#),
        )
    });
    let head = head.find(svg)?.as_str();
    if let Some(c) = vb.captures(head) {
        return Some((c[1].parse().ok()?, c[2].parse().ok()?));
    }
    Some((w.captures(head)?[1].parse().ok()?, h.captures(head)?[1].parse().ok()?))
}

/// PNG size from IHDR, or None when the bytes are not a PNG.
pub fn png_size(b: &[u8]) -> Option<(u32, u32)> {
    const SIG: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if b.len() < 24 || b[..8] != SIG || &b[12..16] != b"IHDR" {
        return None;
    }
    Some((u32::from_be_bytes([b[16], b[17], b[18], b[19]]), u32::from_be_bytes([b[20], b[21], b[22], b[23]])))
}

/// "2026-12-09T10:11:12Z" (UTC), for the pack index.
fn iso_now() -> String {
    let secs = crate::model::now();
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil date from days since 1970-01-01 (Howard Hinnant's algorithm)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

fn fnv64(b: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &x in b {
        h ^= x as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

fn pack_id_ok(id: &str) -> bool {
    !id.is_empty() && id.len() <= 81 && id.chars().next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit()) && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// "Icon-package_07312026.zip" + content hash → "icon-package-07312026-1a2b3c4d".
pub fn pack_id_of(name: &str, hash: u64) -> String {
    let base: String = name.trim_end_matches(".zip").trim_end_matches(".ZIP").to_ascii_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let base = base.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-");
    let base: String = base.chars().take(60).collect();
    format!("{}-{:08x}", if base.is_empty() { "pack".into() } else { base }, (hash & 0xffff_ffff) as u32)
}

// ---- import ----------------------------------------------------------------

struct Planned {
    source: usize,
    d: Described,
    score: i32,
}

/// One variant per (kind, name): the best by `variant_score`.
fn plan(names: &[(String, u64, bool)]) -> (Vec<Planned>, usize) {
    let mut best: HashMap<(u8, String), Planned> = HashMap::new();
    let mut skipped = 0;
    for (i, (name, size, ok)) in names.iter().enumerate() {
        if is_junk(name) {
            continue;
        }
        let Some(d) = describe_path(name) else { continue };
        if !ok || unsafe_name(name).is_some() || *size > Limits::ICON_BYTES || *size == 0 {
            skipped += 1;
            continue;
        }
        let key = (d.kind.rank(), d.name.to_lowercase());
        let score = variant_score(name, &d.format);
        if best.get(&key).is_none_or(|c| score > c.score) {
            best.insert(key, Planned { source: i, d, score });
        }
    }
    let mut v: Vec<Planned> = best.into_values().collect();
    v.sort_by(|a, b| a.d.kind.rank().cmp(&b.d.kind.rank()).then(a.d.name.cmp(&b.d.name)));
    (v, skipped)
}

pub struct Imported {
    pub index: PackIndex,
    pub skipped: usize,
}

/// Write the planned icons of a pack into `<data>/<provider>/<pack id>/`.
fn store(data_dir: &Path, provider: &str, pack_id: String, name: &str, source: &str, planned: Vec<Planned>, read: &mut dyn FnMut(usize) -> Result<Vec<u8>, IconError>) -> Result<Imported, IconError> {
    let io = |e: std::io::Error| IconError::Io(e.to_string());
    let prov_dir = data_dir.join(provider);
    let tmp = prov_dir.join(format!(".tmp-{:x}", fnv64(format!("{pack_id}{:?}", std::time::SystemTime::now()).as_bytes())));
    fs::create_dir_all(tmp.join("icons")).map_err(io)?;
    let result = (|| {
        let mut icons = vec![];
        let mut bytes: u64 = 0;
        let mut bad = 0;
        for p in planned {
            let data = match read(p.source) {
                Ok(d) => d,
                Err(IconError::NotZip(m)) if m.starts_with("bad local") || m.starts_with("truncated") => return Err(IconError::NotZip(m)),
                Err(_) => {
                    bad += 1;
                    continue;
                }
            };
            let (data, size) = if p.d.format == "svg" {
                match sanitize_svg(&String::from_utf8_lossy(&data)) {
                    Some(clean) => {
                        let s = svg_size(&clean);
                        (clean.into_bytes(), s)
                    }
                    None => {
                        bad += 1;
                        continue;
                    }
                }
            } else {
                match png_size(&data) {
                    Some((w, h)) => (data, Some((w as f32, h as f32))),
                    None => {
                        bad += 1;
                        continue;
                    }
                }
            };
            bytes += data.len() as u64;
            if bytes > Limits::TOTAL_BYTES {
                return Err(IconError::TooBig(format!("{bytes} bytes")));
            }
            let file = format!("icons/{:06}.{}", icons.len() + 1, p.d.format);
            fs::write(tmp.join(&file), &data).map_err(io)?;
            icons.push(IconEntry {
                name: p.d.name,
                stem: p.d.stem,
                alt: p.d.alt,
                kind: p.d.kind,
                category: p.d.category,
                file,
                format: p.d.format,
                w: size.map(|s| (s.0 * 100.).round() / 100.),
                h: size.map(|s| (s.1 * 100.).round() / 100.),
            });
        }
        if icons.is_empty() {
            return Err(IconError::NoIcons);
        }
        let index = PackIndex {
            version: 1,
            provider: provider.into(),
            pack_id: pack_id.clone(),
            name: name.chars().take(120).collect(),
            source: source.chars().take(200).collect(),
            imported_at: iso_now(),
            bytes,
            icons,
        };
        fs::write(tmp.join("index.json"), serde_json::to_vec(&index).map_err(|e| IconError::Io(e.to_string()))?).map_err(io)?;
        let fin = prov_dir.join(&pack_id);
        let _ = fs::remove_dir_all(&fin);
        fs::rename(&tmp, &fin).map_err(io)?;
        Ok(Imported { index, skipped: bad })
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&tmp);
    }
    result
}

/// Import a vendor ZIP into `data_dir`. `provider` when the user chose it;
/// `ProviderUnknown` asks the caller to choose.
pub fn import_zip(zip: &Path, data_dir: &Path, provider: Option<&str>) -> Result<Imported, IconError> {
    let meta = fs::metadata(zip).map_err(|e| IconError::Io(e.to_string()))?;
    if !meta.is_file() {
        return Err(IconError::Io("not a file".into()));
    }
    if meta.len() > Limits::ZIP_BYTES {
        return Err(IconError::TooBig(format!("{} bytes", meta.len())));
    }
    let buf = fs::read(zip).map_err(|e| IconError::Io(e.to_string()))?;
    let entries = list_zip(&buf)?;
    let zip_name = zip.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_default();
    let names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
    let provider = match provider {
        Some(p) if PROVIDERS.contains(&p) => p,
        _ => detect_provider(&names, &zip_name).ok_or(IconError::ProviderUnknown)?,
    };
    let list: Vec<(String, u64, bool)> = entries
        .iter()
        .map(|e| (e.name.clone(), e.size, !e.directory && !e.symlink && !e.encrypted && (e.method == 0 || e.method == 8)))
        .filter(|(n, _, _)| !n.ends_with('/'))
        .collect();
    let index_of: Vec<usize> = entries.iter().enumerate().filter(|(_, e)| !e.name.ends_with('/')).map(|(i, _)| i).collect();
    let (planned, skipped) = plan(&list);
    if planned.is_empty() {
        return Err(IconError::NoIcons);
    }
    if planned.len() > Limits::ICONS {
        return Err(IconError::TooManyEntries(format!("{} icons", planned.len())));
    }
    let declared: u64 = planned.iter().map(|p| list[p.source].1).sum();
    if declared > Limits::TOTAL_BYTES {
        return Err(IconError::TooBig(format!("{declared} bytes")));
    }
    let pack_id = pack_id_of(&zip_name, fnv64(&buf));
    let mut read = |i: usize| read_entry(&buf, &entries[index_of[i]], Limits::ICON_BYTES);
    let mut out = store(data_dir, provider, pack_id, zip_name.trim_end_matches(".zip"), &zip_name, planned, &mut read)?;
    out.skipped += skipped;
    Ok(out)
}

/// Import from a folder: an unpacked vendor pack, a pack folder of the
/// earlier app (`index.json`), or a `cloud-icons` folder holding several.
pub fn import_folder(dir: &Path, data_dir: &Path, provider: Option<&str>) -> Result<Vec<Imported>, IconError> {
    let io = |e: std::io::Error| IconError::Io(e.to_string());
    if dir.join("index.json").is_file() {
        return Ok(vec![copy_pack(dir, data_dir)?]);
    }
    // a cloud-icons root: <provider>/<pack>/index.json
    let mut copied = vec![];
    for p in PROVIDERS {
        for entry in fs::read_dir(dir.join(p)).into_iter().flatten().flatten() {
            if entry.path().join("index.json").is_file() {
                copied.push(copy_pack(&entry.path(), data_dir)?);
            }
        }
    }
    if !copied.is_empty() {
        return Ok(copied);
    }
    // an unpacked vendor pack: walk it (no links followed, bounded)
    let mut files: Vec<(String, PathBuf, u64)> = vec![];
    let mut stack = vec![(dir.to_path_buf(), 0usize)];
    while let Some((d, depth)) = stack.pop() {
        if depth > Limits::DEPTH {
            continue;
        }
        for e in fs::read_dir(&d).map_err(io)?.flatten() {
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            let path = e.path();
            if ft.is_dir() {
                stack.push((path, depth + 1));
            } else if ft.is_file() {
                let rel = path.strip_prefix(dir).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let size = e.metadata().map(|m| m.len()).unwrap_or(0);
                files.push((rel, path, size));
                if files.len() > Limits::ENTRIES {
                    return Err(IconError::TooManyEntries(files.len().to_string()));
                }
            }
        }
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let names: Vec<String> = files.iter().map(|f| f.0.clone()).collect();
    let folder_name = dir.file_name().map(|f| f.to_string_lossy().to_string()).unwrap_or_else(|| "pack".into());
    let provider = match provider {
        Some(p) if PROVIDERS.contains(&p) => p,
        _ => detect_provider(&names, &folder_name).ok_or(IconError::ProviderUnknown)?,
    };
    let list: Vec<(String, u64, bool)> = files.iter().map(|f| (f.0.clone(), f.2, true)).collect();
    let (planned, skipped) = plan(&list);
    if planned.is_empty() {
        return Err(IconError::NoIcons);
    }
    if planned.len() > Limits::ICONS {
        return Err(IconError::TooManyEntries(format!("{} icons", planned.len())));
    }
    let hash = fnv64(names.join("\n").as_bytes());
    let pack_id = pack_id_of(&folder_name, hash);
    let mut read = |i: usize| -> Result<Vec<u8>, IconError> {
        let (_, path, size) = &files[i];
        if *size > Limits::ICON_BYTES {
            return Err(IconError::TooBig(path.display().to_string()));
        }
        fs::read(path).map_err(|e| IconError::Io(e.to_string()))
    };
    let mut out = store(data_dir, provider, pack_id, &folder_name, &folder_name, planned, &mut read)?;
    out.skipped += skipped;
    Ok(vec![out])
}

/// A pack folder of the earlier app, checked and re-sanitised into `data_dir`.
fn copy_pack(dir: &Path, data_dir: &Path) -> Result<Imported, IconError> {
    let index = load_index(dir).ok_or_else(|| IconError::NotZip("bad index.json".into()))?;
    if dir.parent().and_then(|p| p.parent()).map(|p| p.canonicalize().ok()) == Some(data_dir.canonicalize().ok()) && data_dir.exists() {
        // already in place
        return Ok(Imported { index, skipped: 0 });
    }
    let planned: Vec<Planned> = index
        .icons
        .iter()
        .enumerate()
        .map(|(i, e)| Planned { source: i, d: Described { stem: e.stem.clone(), name: e.name.clone(), kind: e.kind.clone(), category: e.category.clone(), alt: e.alt.clone(), format: e.format.clone() }, score: 0 })
        .collect();
    let mut read = |i: usize| -> Result<Vec<u8>, IconError> {
        let p = dir.join(&index.icons[i].file);
        let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(u64::MAX);
        if size > Limits::ICON_BYTES {
            return Err(IconError::TooBig(index.icons[i].file.clone()));
        }
        fs::read(p).map_err(|e| IconError::Io(e.to_string()))
    };
    store(data_dir, &index.provider.clone(), index.pack_id.clone(), &index.name.clone(), &index.source.clone(), planned, &mut read)
}

fn load_index(dir: &Path) -> Option<PackIndex> {
    let text = fs::read_to_string(dir.join("index.json")).ok()?;
    let mut x: PackIndex = serde_json::from_str(&text).ok()?;
    if x.version != 1 || !PROVIDERS.contains(&x.provider.as_str()) || !pack_id_ok(&x.pack_id) {
        return None;
    }
    static FILE: OnceLock<Regex> = OnceLock::new();
    let f = FILE.get_or_init(|| re(r"^icons/\d{6}\.(svg|png)$"));
    x.icons.retain(|e| f.is_match(&e.file));
    Some(x)
}

// ---- the installed packs ---------------------------------------------------

pub struct Pack {
    pub index: PackIndex,
    pub dir: PathBuf,
    prepared: Prepared,
}

impl Pack {
    pub fn path_of(&self, e: &IconEntry) -> PathBuf {
        self.dir.join(&e.file)
    }
}

/// Every installed pack, newest first.
pub fn list_packs(data_dir: &Path) -> Vec<Pack> {
    let mut out = vec![];
    for p in PROVIDERS {
        for entry in fs::read_dir(data_dir.join(p)).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !pack_id_ok(&name) {
                continue;
            }
            if let Some(index) = load_index(&entry.path())
                && index.provider == *p
                && index.pack_id == name
            {
                let prepared = prepare(&index.icons);
                out.push(Pack { index, dir: entry.path(), prepared });
            }
        }
    }
    out.sort_by(|a, b| b.index.imported_at.cmp(&a.index.imported_at));
    out
}

pub fn remove_pack(data_dir: &Path, provider: &str, pack_id: &str) -> bool {
    if !PROVIDERS.contains(&provider) || !pack_id_ok(pack_id) {
        return false;
    }
    fs::remove_dir_all(data_dir.join(provider).join(pack_id)).is_ok()
}

/// The pack icon of a node (provider + service / icon), from the newest pack that has one.
pub fn resolve(packs: &[Pack], n: &Node) -> Option<PathBuf> {
    let provider = n.data.provider.as_deref()?;
    let req = Request { provider, service: n.data.service.as_deref(), icon: n.data.icon.as_deref(), frame: is_container(n), scope: n.data.scope.as_deref(), exposure: n.data.exposure.as_deref() };
    for p in packs.iter().filter(|p| p.index.provider == provider) {
        if let Some(e) = match_icon(&p.prepared, &p.index.icons, &req) {
            return Some(p.path_of(e));
        }
    }
    None
}

// ---- names and matching ----------------------------------------------------

const VENDOR_PREFIXES: &[&[&str]] = &[
    &["amazon", "web", "services"],
    &["microsoft", "azure"],
    &["google", "cloud", "platform"],
    &["google", "cloud"],
    &["oracle", "cloud", "infrastructure"],
    &["oracle", "cloud"],
    &["huawei", "cloud"],
    &["alibaba", "cloud"],
    &["amazon"],
    &["aws"],
    &["azure"],
    &["microsoft"],
    &["google"],
    &["gcp"],
    &["oracle"],
    &["oci"],
    &["huawei"],
    &["alibaba"],
    &["aliyun"],
];

const STOP: &[&str] = &["for", "and", "of", "the", "on", "with"];
/// Aliases too vague to name one product ("Azure SQL" is "SQL" without its vendor).
const VAGUE: &[&str] = &["sql", "nosql", "db"];
const GENERIC: &[&str] = &["database", "storage", "service", "gateway", "server", "network", "cloud", "compute", "data", "instance", "app", "apps"];

fn singular(t: &str) -> String {
    if t.len() <= 3 {
        return t.to_string();
    }
    if let Some(s) = t.strip_suffix("ies") {
        return format!("{s}y");
    }
    if t.ends_with("sses") {
        return t[..t.len() - 2].to_string();
    }
    if t.ends_with('s') && !t.ends_with("ss") && !t.ends_with("us") && !t.ends_with("is") {
        return t[..t.len() - 1].to_string();
    }
    t.to_string()
}

fn fold(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' => 'a',
        'é' | 'è' | 'ê' | 'ë' => 'e',
        'í' | 'ì' | 'î' | 'ï' | 'ı' => 'i',
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' => 'o',
        'ú' | 'ù' | 'û' | 'ü' => 'u',
        'ç' => 'c',
        'ş' => 's',
        'ğ' => 'g',
        'ñ' => 'n',
        c => c,
    }
}

/// Lower-case word tokens: diacritics, punctuation and camel case split off.
pub fn tokens(s: &str) -> Vec<String> {
    let chars: Vec<char> = s.chars().map(fold).collect();
    let mut spaced = String::new();
    for i in 0..chars.len() {
        let c = chars[i];
        if i > 0 {
            let p = chars[i - 1];
            let next_lower = chars.get(i + 1).is_some_and(|n| n.is_lowercase());
            if (p.is_lowercase() && c.is_uppercase()) || (p.is_uppercase() && c.is_uppercase() && next_lower) {
                spaced.push(' ');
            }
        }
        if c == '&' {
            spaced.push_str(" and ");
        } else {
            spaced.push(c);
        }
    }
    spaced.to_lowercase().split(|c: char| !c.is_ascii_alphanumeric()).filter(|t| !t.is_empty()).map(str::to_string).collect()
}

fn strip_vendor(mut ts: Vec<String>) -> Vec<String> {
    loop {
        let mut again = false;
        if ts.len() > 1 {
            for p in VENDOR_PREFIXES {
                if ts.len() > p.len() && p.iter().enumerate().all(|(i, w)| ts[i] == *w) {
                    ts.drain(..p.len());
                    again = true;
                    break;
                }
            }
        }
        if !again {
            return ts;
        }
    }
}

fn key_tokens(s: &str) -> Vec<String> {
    strip_vendor(tokens(s)).into_iter().filter(|t| !STOP.contains(&t.as_str())).map(|t| singular(&t)).collect()
}

/// Comparable key of a name ("Amazon Route 53" → "route53").
pub fn name_key(s: &str) -> String {
    key_tokens(s).join("")
}

fn expand_keys(provider: &str, name: &str) -> Vec<String> {
    let k = name_key(name);
    if k.is_empty() {
        return vec![];
    }
    let mut out = vec![k.clone()];
    if let Some((_, groups)) = ALIASES.iter().find(|(p, _)| *p == provider) {
        for g in groups.iter() {
            let keys: Vec<String> = g.iter().map(|x| name_key(x)).collect();
            if keys.contains(&k) {
                for x in keys {
                    if !out.contains(&x) {
                        out.push(x);
                    }
                }
            }
        }
    }
    out
}

/// The names a service may be written as, best first.
pub fn service_candidates(service: &str) -> (Vec<String>, Vec<String>) {
    let s = service.trim();
    let mut exact: Vec<String> = vec![];
    let mut loose: Vec<String> = vec![];
    let add = |list: &mut Vec<String>, v: &str| {
        let x = v.trim();
        if !x.is_empty() && !list.iter().any(|e| e == x) {
            list.push(x.to_string());
        }
    };
    add(&mut exact, s);
    static R: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (paren, inner_split, outer_split, before) =
        R.get_or_init(|| (re(r"\(([^)]*)\)"), re(r"[,;]| / "), re(r"[,;+]| / | & | and "), re(r"(?i)\s+(?:for|on|with)\s+")));
    let outside = paren.replace_all(s, " ").split_whitespace().collect::<Vec<_>>().join(" ");
    add(&mut exact, &outside);
    for c in paren.captures_iter(s) {
        for part in inner_split.split(&c[1]) {
            add(&mut exact, part);
        }
    }
    for part in outer_split.split(&outside) {
        add(&mut exact, part);
    }
    for c in exact.clone() {
        let b = before.split(&c).next().unwrap_or(&c).to_string();
        if b != c {
            add(&mut loose, &b);
        }
    }
    (exact, loose)
}

struct Prepared {
    by_stem: HashMap<String, usize>,
    by_key: HashMap<String, Vec<usize>>,
    toks: Vec<Vec<Vec<String>>>,
}

fn prepare(icons: &[IconEntry]) -> Prepared {
    let mut by_stem = HashMap::new();
    let mut by_key: HashMap<String, Vec<usize>> = HashMap::new();
    let mut toks = vec![];
    for (i, e) in icons.iter().enumerate() {
        by_stem.entry(e.stem.to_lowercase()).or_insert(i);
        let names: Vec<&String> = std::iter::once(&e.name).chain(e.alt.iter()).collect();
        let mut keys: Vec<String> = names.iter().map(|n| name_key(n)).filter(|k| !k.is_empty()).collect();
        keys.dedup();
        for k in keys {
            by_key.entry(k).or_default().push(i);
        }
        toks.push(names.iter().map(|n| key_tokens(n)).collect());
    }
    for list in by_key.values_mut() {
        list.sort_by_key(|&i| icons[i].kind.rank());
    }
    Prepared { by_stem, by_key, toks }
}

struct Request<'a> {
    provider: &'a str,
    service: Option<&'a str>,
    icon: Option<&'a str>,
    frame: bool,
    scope: Option<&'a str>,
    exposure: Option<&'a str>,
}

fn group_names(provider: &str, scope: Option<&str>, exposure: Option<&str>) -> &'static [&'static str] {
    if provider != "aws" {
        return &[];
    }
    match scope {
        Some("cloud") => &["AWS Cloud logo", "AWS Cloud"],
        Some("account") => &["AWS Account"],
        Some("region") => &["Region"],
        Some("vpc") => &["Virtual private cloud VPC"],
        Some("subnet") if exposure == Some("public") => &["Public subnet"],
        Some("subnet") => &["Private subnet"],
        Some("on-prem") => &["Corporate data center"],
        _ => &[],
    }
}

fn match_icon<'a>(p: &Prepared, icons: &'a [IconEntry], req: &Request) -> Option<&'a IconEntry> {
    let pick = |list: Option<&Vec<usize>>| -> Option<&'a IconEntry> {
        let list = list?;
        if list.is_empty() {
            return None;
        }
        if req.frame {
            return list.iter().map(|&i| &icons[i]).find(|e| e.kind == IconKind::Group).or(Some(&icons[list[0]]));
        }
        Some(&icons[list[0]])
    };
    if let Some(icon) = req.icon {
        let raw = icon.trim().trim_end_matches(".svg").trim_end_matches(".png");
        if let Some(&i) = p.by_stem.get(&raw.to_lowercase()) {
            return Some(&icons[i]);
        }
        if let Some(e) = pick(p.by_key.get(&name_key(&icon_name_from_stem(raw)))) {
            return Some(e);
        }
    }
    if req.frame {
        for g in group_names(req.provider, req.scope, req.exposure) {
            if let Some(e) = p.by_key.get(&name_key(g)).and_then(|l| l.iter().map(|&i| &icons[i]).find(|e| e.kind == IconKind::Group)) {
                return Some(e);
            }
        }
    }
    let service = req.service.filter(|s| !s.trim().is_empty())?;
    let (exact, loose) = service_candidates(service);
    let by_key = |name: &str| -> Option<&'a IconEntry> {
        for k in expand_keys(req.provider, name) {
            if GENERIC.contains(&k.as_str()) {
                continue;
            }
            if let Some(e) = pick(p.by_key.get(&k)) {
                return Some(e);
            }
        }
        None
    };
    for c in exact.iter().chain(loose.iter()) {
        if let Some(e) = by_key(c) {
            return Some(e);
        }
    }
    for c in &exact {
        let ws: Vec<&str> = c.split_whitespace().collect();
        for n in (1..ws.len()).rev() {
            let head = ws[..n].join(" ");
            if key_tokens(&head).iter().all(|t| GENERIC.contains(&t.as_str())) {
                break;
            }
            if let Some(e) = by_key(&head) {
                return Some(e);
            }
        }
    }
    for c in &exact {
        let want = key_tokens(c);
        if want.is_empty() || want.iter().all(|t| GENERIC.contains(&t.as_str()) || t.len() < 3) {
            continue;
        }
        let mut best: Option<(&IconEntry, f32)> = None;
        for (i, e) in icons.iter().enumerate() {
            if e.kind == IconKind::Category {
                continue;
            }
            for have in &p.toks[i] {
                let mut extra = if want.iter().all(|t| have.contains(t)) {
                    have.len() as f32 - want.len() as f32
                } else if have.len() >= 2 && have.iter().any(|t| !GENERIC.contains(&t.as_str())) && have.iter().all(|t| want.contains(t)) {
                    2. * (want.len() as f32 - have.len() as f32) + 1.
                } else {
                    continue;
                };
                extra += e.kind.rank() as f32 * 0.5;
                if best.is_none_or(|b| extra < b.1) {
                    best = Some((e, extra));
                }
            }
        }
        if let Some((e, _)) = best {
            return Some(e);
        }
    }
    None
}

/// The bundled logo slug for a technology name ("torch" → pytorch, "sklearn" → scikitlearn).
pub fn match_tech(name: &str) -> Option<&'static str> {
    if name.trim().is_empty() {
        return None;
    }
    let by_key = &*TECH_KEYS;
    let (exact, loose) = service_candidates(name);
    let find = |n: &str| expand_keys("tech", n).into_iter().find_map(|k| by_key.get(&k).copied());
    for c in exact.iter().chain(loose.iter()) {
        if let Some(s) = find(c) {
            return Some(s);
        }
    }
    for c in &exact {
        let ws: Vec<&str> = c.split_whitespace().collect();
        for n in (1..ws.len()).rev() {
            if let Some(s) = find(&ws[..n].join(" ")) {
                return Some(s);
            }
        }
    }
    None
}

/// Every technology's names as keys ([`match_tech`]): made once.
static TECH_KEYS: std::sync::LazyLock<HashMap<String, &'static str>> = std::sync::LazyLock::new(|| {
    let mut by_key: HashMap<String, &'static str> = HashMap::new();
    for (slug, title, _) in crate::tech::TECH {
        // "Oracle Database" without its vendor is just "database": not a name of its own.
        for k in [name_key(title), name_key(slug)] {
            if !k.is_empty() && !GENERIC.contains(&k.as_str()) {
                by_key.entry(k).or_insert(slug);
            }
        }
    }
    // A managed service also goes by its vendor's other names ("Cloud Spanner", "RDS").
    for (slug, title, _) in crate::tech::TECH {
        let Some(provider) = [("amazon", "aws"), ("azure", "azure"), ("google", "gcp")].iter().find(|(p, _)| slug.starts_with(p)).map(|v| v.1) else { continue };
        for k in expand_keys(provider, title).into_iter().skip(1) {
            if !GENERIC.contains(&k.as_str()) && !VAGUE.contains(&k.as_str()) {
                by_key.entry(k).or_insert(slug);
            }
        }
    }
    by_key
});

#[cfg(test)]
mod tests {
    use super::*;

    fn zip_with(entries: &[(&str, &[u8])]) -> Vec<u8> {
        // stored entries only
        let mut out = vec![];
        let mut cd = vec![];
        for (name, data) in entries {
            let off = out.len() as u32;
            out.extend(0x0403_4b50u32.to_le_bytes());
            out.extend([20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            out.extend(0u32.to_le_bytes()); // crc (not checked)
            out.extend((data.len() as u32).to_le_bytes());
            out.extend((data.len() as u32).to_le_bytes());
            out.extend((name.len() as u16).to_le_bytes());
            out.extend(0u16.to_le_bytes());
            out.extend(name.as_bytes());
            out.extend(*data);
            cd.extend(0x0201_4b50u32.to_le_bytes());
            cd.extend([20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
            cd.extend(0u32.to_le_bytes());
            cd.extend((data.len() as u32).to_le_bytes());
            cd.extend((data.len() as u32).to_le_bytes());
            cd.extend((name.len() as u16).to_le_bytes());
            cd.extend([0, 0, 0, 0, 0, 0, 0, 0]);
            cd.extend(0u32.to_le_bytes());
            cd.extend(off.to_le_bytes());
            cd.extend(name.as_bytes());
        }
        let cd_off = out.len() as u32;
        out.extend(&cd);
        out.extend(0x0605_4b50u32.to_le_bytes());
        out.extend([0, 0, 0, 0]);
        out.extend((entries.len() as u16).to_le_bytes());
        out.extend((entries.len() as u16).to_le_bytes());
        out.extend((cd.len() as u32).to_le_bytes());
        out.extend(cd_off.to_le_bytes());
        out.extend([0, 0]);
        out
    }

    #[test]
    fn hostile_entries_are_skipped_and_svgs_sanitised() {
        let svg: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" onload="x()"><script>alert(1)</script><image href="http://evil/x.png"/><path d="M0 0h64v64z"/></svg>"#;
        let zip = zip_with(&[
            ("Architecture-Service-Icons_07312026/Arch_Compute/64/Arch_Amazon-EC2_64.svg", svg),
            ("../../evil/Arch_Amazon-S3_64.svg", svg),
            ("Architecture-Service-Icons_07312026/__MACOSX/._Arch_X_64.svg", svg),
            ("Architecture-Service-Icons_07312026/Arch_Compute/64/not-a-png_64.png", b"nope"),
        ]);
        let dir = std::env::temp_dir().join(format!("cosmo-icons-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let zp = dir.join("aws-icons.zip");
        fs::write(&zp, &zip).unwrap();
        let data = dir.join("data");
        let out = import_zip(&zp, &data, None).unwrap();
        assert_eq!(out.index.provider, "aws");
        assert_eq!(out.index.icons.len(), 1, "only the safe SVG");
        let stored = fs::read_to_string(data.join("aws").join(&out.index.pack_id).join(&out.index.icons[0].file)).unwrap();
        assert!(!stored.contains("script") && !stored.contains("onload") && !stored.contains("evil"));
        let packs = list_packs(&data);
        let n = Node { node_type: "service".into(), data: crate::diagrams::NodeData { provider: Some("aws".into()), service: Some("Amazon EC2".into()), ..Default::default() }, ..Default::default() };
        assert!(resolve(&packs, &n).is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_and_tech() {
        assert_eq!(name_key("Amazon Route 53"), "route53");
        assert_eq!(icon_name_from_stem("Arch_Amazon-EC2_64"), "Amazon EC2");
        assert_eq!(match_tech("torch"), Some("pytorch"));
        assert_eq!(match_tech("PostgreSQL 16"), Some("postgresql"));
        // managed databases by the names they are written as
        assert_eq!(match_tech("DynamoDB"), Some("amazondynamodb"));
        assert_eq!(match_tech("AWS DynamoDB"), Some("amazondynamodb"));
        assert_eq!(match_tech("Cosmos DB"), Some("azurecosmosdb"));
        assert_eq!(match_tech("ElastiCache for Redis"), Some("amazonelasticache"));
        assert_eq!(match_tech("Google Cloud Firestore"), Some("googlefirestore"));
        assert_eq!(match_tech("Cloud Spanner"), Some("googlespanner"));
        assert_eq!(match_tech("SQL Server 2022"), Some("microsoftsqlserver"));
        assert_eq!(match_tech("Redis"), Some("redis"));
        assert_eq!(match_tech("Database"), None);
        assert_eq!(match_tech("SQL"), None);
        assert_eq!(match_tech("Amazon Relational Database Service"), Some("amazonrds"));
        assert_eq!(match_tech("MySQL"), Some("mysql"));
        assert_eq!(match_tech("PostgreSQL"), Some("postgresql"));
        assert!(unsafe_name("C:/x.svg").is_some() && unsafe_name("a/../b.svg").is_some() && unsafe_name("a/b.svg").is_none());
    }
}
