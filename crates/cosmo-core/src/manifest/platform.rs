//! The platform the Manifest fixes (Web, Mobile, Desktop) and the checks
//! that keep generated artefacts on it.
//!
//! Agents guess a platform when nobody tells them, and a guess of "mobile"
//! for a web product spreads into every diagram and screen. So every
//! generation prompt carries [`brief`], and what comes back is checked:
//! [`fit_diagram`] puts the platform on screen and client nodes and names
//! words of another platform, [`check_html`] does the same for a screen.
//! Nothing is refused: a mismatch is fixed where it is a field and reported
//! where it is prose.

use super::{Manifest, Preset, Scope};
use crate::diagrams::Diagram;
use crate::screens::Device;
use crate::store::Store;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Platform {
    Web,
    Mobile,
    Desktop,
}

impl Platform {
    pub const ALL: [Platform; 3] = [Platform::Web, Platform::Mobile, Platform::Desktop];

    /// The preset that chooses a platform; other presets (CLI, library,
    /// firmware…) have no user interface to put on one.
    pub fn of(preset: Preset) -> Option<Platform> {
        match preset {
            Preset::Web => Some(Platform::Web),
            Preset::Mobile => Some(Platform::Mobile),
            Preset::Desktop => Some(Platform::Desktop),
            _ => None,
        }
    }

    /// The value of a diagram node's `data.platform`.
    pub fn id(self) -> &'static str {
        match self {
            Platform::Web => "web",
            Platform::Mobile => "mobile",
            Platform::Desktop => "desktop",
        }
    }

    pub fn from_id(id: &str) -> Option<Platform> {
        Platform::ALL.into_iter().find(|p| p.id() == id.trim().to_ascii_lowercase())
    }

    /// Display name (`preset.*`).
    pub fn key(self) -> &'static str {
        match self {
            Platform::Web => "preset.web",
            Platform::Mobile => "preset.mobile",
            Platform::Desktop => "preset.desktop",
        }
    }

    /// What the platform means, for a prompt.
    fn meaning(self) -> &'static str {
        match self {
            Platform::Web => "a web application used in the browser (desktop and responsive layouts)",
            Platform::Mobile => "a native mobile app on phones and tablets (iOS and Android)",
            Platform::Desktop => "a desktop application installed on Windows, macOS or Linux",
        }
    }

    /// Words that name this platform, in English and Turkish. `true`: a
    /// suffix may follow (Turkish endings: "mobil uygulamada").
    fn terms(self) -> &'static [(&'static str, bool)] {
        match self {
            Platform::Web => &[
                ("web app", true),
                ("web application", true),
                ("web uygulama", true),
                ("web page", true),
                ("web sayfa", true),
                ("website", false),
                ("web site", true),
                ("browser", false),
                ("tarayıcı", true),
            ],
            Platform::Mobile => &[
                ("mobile app", true),
                ("mobile application", true),
                ("mobil uygulama", true),
                ("mobil cihaz", true),
                ("native app", true),
                ("app store", true),
                ("play store", true),
                ("google play", true),
                ("akıllı telefon", true),
                ("smartphone", false),
                ("iphone", false),
                ("ios", false),
                ("android", false),
            ],
            Platform::Desktop => &[("desktop app", true), ("desktop application", true), ("masaüstü uygulama", true)],
        }
    }
}

impl Manifest {
    /// The platforms of some scopes, in [`Platform::ALL`] order.
    pub fn platforms_in(&self, scopes: &[Scope]) -> Vec<Platform> {
        let mut out: Vec<Platform> = scopes.iter().flat_map(|s| self.scope_presets(*s)).filter_map(|p| Platform::of(*p)).collect();
        out.sort();
        out.dedup();
        out
    }

    /// Every platform the workspace and its projects are built for.
    pub fn platforms(&self) -> Vec<Platform> {
        let scopes: Vec<Scope> = std::iter::once(None).chain((0..self.projects.len()).map(Some)).collect();
        self.platforms_in(&scopes)
    }
}

/// The workspace's platforms (none without a manifest).
pub fn platforms(store: &Store) -> Vec<Platform> {
    super::load(store).platforms()
}

fn names(platforms: &[Platform]) -> String {
    platforms.iter().map(|p| crate::i18n::t(p.key())).collect::<Vec<_>>().join(" + ")
}

/// The prompt section that fixes the platform; empty when the Manifest
/// names none (the agent then follows the intent, see [`NO_GUESS`]).
pub fn brief(platforms: &[Platform]) -> String {
    let Some(first) = platforms.first() else { return String::new() };
    let list: Vec<String> = platforms.iter().map(|p| format!("**{}** — {}", label(*p), p.meaning())).collect();
    let ids: Vec<String> = platforms.iter().map(|p| format!("\"{}\"", p.id())).collect();
    let mut s = format!("## Target platform\nThe Manifest fixes the platform: {}.\n", list.join("; "));
    if platforms.len() == 1 {
        let others: Vec<&str> = Platform::ALL.iter().filter(|p| **p != *first).map(|p| label(*p)).collect();
        s.push_str(&format!(
            "Design, describe and plan everything for {} only: every screen, user flow, diagram, requirement and task. Never call the product a {} product \
and add no steps, screens or clients for another platform unless the requirements name one. In diagrams set `data.platform` to \"{}\" on every \
`screen` and `client` node.\n",
            label(*first),
            others.join(" or "),
            first.id()
        ));
    } else {
        s.push_str(&format!(
            "Design for exactly these platforms and say which one each screen, flow and client is for. In diagrams set `data.platform` ({}) on every \
`screen` and `client` node.\n",
            ids.join(", ")
        ));
    }
    s
}

/// For prompts without a Manifest platform.
pub const NO_GUESS: &str = "Do not assume a platform (web, mobile or desktop) the intent and requirements do not name.";

/// English names, for prompts (the user's language is not the agent's).
fn label(p: Platform) -> &'static str {
    match p {
        Platform::Web => "Web",
        Platform::Mobile => "Mobile",
        Platform::Desktop => "Desktop",
    }
}

/// Does lower-case `text` name `term` (at a word start; whole word unless
/// a suffix is allowed; an English plural `s` is fine)?
fn names_term(text: &str, term: &str, suffix: bool) -> bool {
    let is_word = |c: char| c.is_alphanumeric() || c == '_';
    text.match_indices(term).any(|(i, _)| {
        if text[..i].chars().next_back().is_some_and(is_word) {
            return false;
        }
        let rest = &text[i + term.len()..];
        let mut after = rest.chars();
        suffix
            || match after.next() {
                None => true,
                Some('s') => after.next().is_none_or(|c| !is_word(c)),
                Some(c) => !is_word(c),
            }
    })
}

/// Words in `text` that name a platform the Manifest did not choose.
/// Nothing when it chose none.
pub fn conflicts(text: &str, platforms: &[Platform]) -> Vec<&'static str> {
    if platforms.is_empty() {
        return vec![];
    }
    let text = text.to_lowercase();
    let mut out = vec![];
    for p in Platform::ALL.iter().filter(|p| !platforms.contains(p)) {
        for (term, suffix) in p.terms() {
            if names_term(&text, term, *suffix) && !out.contains(term) {
                out.push(*term);
            }
        }
    }
    out
}

/// What [`fit_diagram`] did and found.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Fit {
    /// Screen and client nodes without a platform that got the Manifest's.
    pub filled: usize,
    /// Nodes marked for another platform, set to the Manifest's.
    pub changed: usize,
    /// Words in the diagram's text that name another platform.
    pub conflicts: Vec<&'static str>,
}

impl Fit {
    /// The notice for the user, when something needs their eye.
    pub fn warning(&self, platforms: &[Platform]) -> Option<String> {
        warning(self.changed, &self.conflicts, platforms)
    }
}

fn warning(changed: usize, conflicts: &[&str], platforms: &[Platform]) -> Option<String> {
    let mut parts = vec![];
    if changed > 0 {
        parts.push(crate::i18n::tf("platform.changed", &[("n", &changed.to_string()), ("platform", &names(platforms))]));
    }
    if !conflicts.is_empty() {
        let words: Vec<String> = conflicts.iter().map(|w| format!("\"{w}\"")).collect();
        parts.push(crate::i18n::tf("platform.conflict", &[("words", &words.join(", ")), ("platform", &names(platforms))]));
    }
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// The nodes that run on a platform.
fn has_platform(node_type: &str) -> bool {
    matches!(node_type, "screen" | "client")
}

/// A platform named by a diagram's file name (`ux/checkout-mobile.cosmo.json`).
pub fn from_key(key: &str) -> Option<Platform> {
    let stem = key.rsplit('/').next()?.split('.').next()?;
    Platform::ALL.into_iter().find(|p| stem.ends_with(&format!("-{}", p.id())))
}

/// The platform a node without one gets: the file's own when it is one
/// of the Manifest's, else the Manifest's only one.
fn default_for(platforms: &[Platform], hint: Option<Platform>) -> Option<Platform> {
    hint.filter(|h| platforms.contains(h)).or((platforms.len() == 1).then(|| platforms[0]))
}

/// Give screen and client nodes without a platform the Manifest's (what a
/// diagram shows when it is read); a platform someone set stays. Returns
/// how many were filled.
pub fn fill_missing(d: &mut Diagram, platforms: &[Platform], hint: Option<Platform>) -> usize {
    let Some(p) = default_for(platforms, hint) else { return 0 };
    let mut n = 0;
    for node in d.nodes.iter_mut().filter(|x| has_platform(&x.node_type) && x.data.platform.is_none()) {
        node.data.platform = Some(p.id().into());
        n += 1;
    }
    n
}

/// Keep a diagram on the Manifest's platforms: nodes without a platform get
/// the only one (or `hint`, the file's own, when it is one of them); nodes
/// on another platform move to the Manifest's; prose that names another
/// platform is reported.
pub fn fit_diagram(d: &mut Diagram, platforms: &[Platform], hint: Option<Platform>) -> Fit {
    let mut fit = Fit::default();
    if platforms.is_empty() {
        return fit;
    }
    let default = default_for(platforms, hint);
    // Another platform's screen goes to the nearest chosen one (web and
    // desktop both draw a wide frame).
    let nearest = |p: Platform| match p {
        Platform::Mobile => platforms[0],
        _ if platforms.contains(&Platform::Web) => Platform::Web,
        _ if platforms.contains(&Platform::Desktop) => Platform::Desktop,
        _ => platforms[0],
    };
    let mut text = format!("{}\n{}\n", d.title, d.description.clone().unwrap_or_default());
    for n in d.nodes.iter_mut() {
        text.push_str(&format!("{}\n{}\n", n.label, n.description.clone().unwrap_or_default()));
        for e in n.data.elements.iter().flatten() {
            text.push_str(e);
            text.push('\n');
        }
        if !has_platform(&n.node_type) {
            continue;
        }
        match n.data.platform.as_deref().map(Platform::from_id) {
            None => {
                if let Some(p) = default {
                    n.data.platform = Some(p.id().into());
                    fit.filled += 1;
                }
            }
            Some(Some(p)) if platforms.contains(&p) => {}
            Some(other) => {
                n.data.platform = Some(nearest(other.unwrap_or(Platform::Web)).id().into());
                fit.changed += 1;
            }
        }
    }
    for e in &d.edges {
        text.push_str(&format!("{}\n", e.label.clone().unwrap_or_default()));
    }
    fit.conflicts = conflicts(&text, platforms);
    fit
}

/// The device to design a screen at: the one asked when it suits the
/// platforms, else the platforms' own.
pub fn device_for(asked: Device, platforms: &[Platform]) -> Device {
    let fits = match asked {
        Device::Mobile => platforms.contains(&Platform::Mobile),
        Device::Web | Device::Desktop => platforms.iter().any(|p| *p != Platform::Mobile),
        Device::Tablet => true,
    };
    if platforms.is_empty() || fits {
        asked
    } else if platforms == [Platform::Mobile] {
        Device::Mobile
    } else if platforms.contains(&Platform::Web) {
        Device::Web
    } else {
        Device::Desktop
    }
}

/// The visible text of an HTML screen (tags, scripts and styles dropped).
fn visible_text(html: &str) -> String {
    let lower = html.to_lowercase();
    let mut out = String::new();
    let mut i = 0;
    while let Some(off) = lower[i..].find('<') {
        out.push_str(&lower[i..i + off]);
        let start = i + off;
        let skip_to = ["<script", "<style"].iter().find(|t| lower[start..].starts_with(**t)).map(|t| format!("</{}", &t[1..]));
        let end = match skip_to {
            Some(close) => lower[start..].find(&close).map(|e| start + e + close.len()),
            None => Some(start + 1),
        };
        let Some(end) = end.and_then(|e| lower[e..].find('>').map(|g| e + g + 1)) else { return out };
        out.push(' ');
        i = end;
    }
    out.push_str(&lower[i..]);
    out
}

/// Report a screen that names another platform or is laid out for one.
pub fn check_html(html: &str, device: Device, platforms: &[Platform]) -> Option<String> {
    let changed = usize::from(device_for(device, platforms) != device);
    warning(changed, &conflicts(&visible_text(html), platforms), platforms)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagrams::{Edge, Node};

    fn screen(id: &str, label: &str, platform: Option<&str>) -> Node {
        let mut n = Node { id: id.into(), node_type: "screen".into(), label: label.into(), ..Default::default() };
        n.data.platform = platform.map(str::to_string);
        n
    }

    #[test]
    fn platforms_come_from_the_presets_of_every_scope() {
        let mut m = Manifest::from_presets(&[Preset::Web, Preset::Library]);
        assert_eq!(m.platforms(), vec![Platform::Web]);
        m.projects.push(super::super::Project::new("App", "app", vec![Preset::Mobile], &[]));
        assert_eq!(m.platforms(), vec![Platform::Web, Platform::Mobile]);
        assert_eq!(m.platforms_in(&[None]), vec![Platform::Web]);
        assert!(Manifest::from_presets(&[Preset::Cli]).platforms().is_empty());
    }

    #[test]
    fn the_brief_fixes_one_platform() {
        let b = brief(&[Platform::Web]);
        assert!(b.contains("**Web**") && b.contains("`data.platform` to \"web\""));
        assert!(b.contains("Never call the product a Mobile or Desktop product"));
        let both = brief(&[Platform::Web, Platform::Mobile]);
        assert!(both.contains("\"web\", \"mobile\""));
        assert!(brief(&[]).is_empty());
    }

    #[test]
    fn words_of_another_platform_are_found() {
        let web = [Platform::Web];
        assert_eq!(conflicts("Kullanıcı mobil uygulamayı açar ve App Store'dan indirir.", &web), vec!["mobil uygulama", "app store"]);
        assert_eq!(conflicts("Runs on iOS and Android.", &web), vec!["ios", "android"]);
        // Words inside others are not names: "Bios", "mobileMenu", "studios".
        assert!(conflicts("Kullanıcı React web uygulamasını tarayıcıda açar. Bios, mobileMenu, studios.", &web).is_empty());
        assert_eq!(conflicts("Open the website in a browser", &[Platform::Mobile]), vec!["website", "browser"]);
        assert!(conflicts("a mobile app", &[Platform::Web, Platform::Mobile]).is_empty());
        assert!(conflicts("a mobile app", &[]).is_empty(), "no manifest platform, nothing to check");
    }

    /// The real case: a web manifest, a UX flow whose screens had no
    /// platform (drawn as "mobile"), one screen marked mobile.
    #[test]
    fn a_web_flow_gets_web_screens() {
        let mut d = Diagram { kind: "ux-flow".into(), title: "Tüm Sistem Kullanıcı Akışı".into(), ..Default::default() };
        d.nodes = vec![screen("Login", "Giriş", None), screen("Dash", "Ana Panel", Some("mobile")), screen("Web", "Rapor", Some("web"))];
        d.nodes.push(Node { id: "Start".into(), node_type: "start".into(), label: "Uygulamayı aç".into(), description: Some("Kullanıcı React web uygulamasını tarayıcıda açar.".into()), ..Default::default() });
        d.edges.push(Edge { id: "e".into(), source: "Login".into(), target: "Dash".into(), ..Default::default() });
        let fit = fit_diagram(&mut d, &[Platform::Web], None);
        assert_eq!((fit.filled, fit.changed), (1, 1));
        assert!(fit.conflicts.is_empty());
        assert!(d.nodes.iter().filter(|n| n.node_type == "screen").all(|n| n.data.platform.as_deref() == Some("web")));
        assert!(fit.warning(&[Platform::Web]).is_some(), "a screen marked mobile is reported");

        let mut m = Diagram { kind: "ux-flow".into(), title: "Checkout".into(), nodes: vec![screen("Pay", "Pay in the mobile app", None)], ..Default::default() };
        let fit = fit_diagram(&mut m, &[Platform::Web], None);
        assert_eq!(fit.conflicts, vec!["mobile app"]);
        assert!(fit.warning(&[Platform::Web]).unwrap().contains("mobile app"));
    }

    #[test]
    fn several_platforms_fill_only_from_the_file_name() {
        let both = [Platform::Web, Platform::Mobile];
        let mut d = Diagram { kind: "ux-flow".into(), nodes: vec![screen("A", "A", None), screen("B", "B", Some("desktop"))], ..Default::default() };
        let fit = fit_diagram(&mut d.clone(), &both, None);
        assert_eq!((fit.filled, fit.changed), (0, 1), "no guess between two platforms");
        let fit = fit_diagram(&mut d, &both, from_key("ux/checkout-mobile.cosmo.json"));
        assert_eq!(fit.filled, 1);
        assert_eq!(d.nodes[0].data.platform.as_deref(), Some("mobile"));
        assert_eq!(d.nodes[1].data.platform.as_deref(), Some("web"));
        assert_eq!(from_key(".cosmo/diagrams/ux-flow.json"), None);
    }

    #[test]
    fn screens_are_laid_out_for_the_platform() {
        assert_eq!(device_for(Device::Mobile, &[Platform::Web]), Device::Web);
        assert_eq!(device_for(Device::Mobile, &[Platform::Desktop]), Device::Desktop);
        assert_eq!(device_for(Device::Web, &[Platform::Mobile]), Device::Mobile);
        assert_eq!(device_for(Device::Desktop, &[Platform::Mobile]), Device::Mobile);
        assert_eq!(device_for(Device::Mobile, &[Platform::Web, Platform::Mobile]), Device::Mobile);
        assert_eq!(device_for(Device::Mobile, &[]), Device::Mobile);
        let html = "<!DOCTYPE html><html><head><style>.ios{}</style><script>const android = 1;</script></head><body class=\"md:flex\"><h1>Get the mobile app</h1><p>Panel</p></body></html>";
        let w = check_html(html, Device::Desktop, &[Platform::Web]).unwrap();
        assert!(w.contains("mobile app") && !w.contains("android") && !w.contains("\"ios\""));
        assert!(check_html("<html><body><p>Panel</p></body></html>", Device::Desktop, &[Platform::Web]).is_none());
        assert!(check_html("<html><body><p>Panel</p></body></html>", Device::Mobile, &[Platform::Web]).is_some(), "a phone layout for a web product");
    }
}
