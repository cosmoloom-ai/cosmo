//! Drawn size of every node type, and the text layout of a box card that
//! both the size and the drawing use (`scene`), so boxes grow with their
//! descriptions instead of overlapping.

use super::text::{wrap, width};
use super::{Node, Size, hw, nn};

pub const FRAME_PAD: f32 = 28.;
pub const FRAME_TOP: f32 = 40.;
pub const LAYER_W: f32 = 240.;

pub const TITLE: f32 = 12.5;
pub const TITLE_LH: f32 = 17.;
pub const SUB: f32 = 10.;
pub const SUB_LH: f32 = 14.;
pub const BODY: f32 = 11.;
pub const BODY_LH: f32 = 15.;
pub const PAD: f32 = 10.;
pub const GLYPH_H: f32 = 34.;
pub const BADGE_H: f32 = 24.;

/// The texts of a box card, wrapped to its width.
#[derive(Clone, Debug, Default)]
pub struct CardText {
    pub title: Vec<String>,
    pub sub: Option<String>,
    pub body: Vec<String>,
    pub glyph: bool,
    pub badges: bool,
}

impl CardText {
    pub fn height(&self) -> f32 {
        PAD * 2.
            + self.title.len() as f32 * TITLE_LH
            + if self.sub.is_some() { SUB_LH + 2. } else { 0. }
            + if self.body.is_empty() { 0. } else { 6. + self.body.len() as f32 * BODY_LH }
            + if self.glyph { GLYPH_H } else { 0. }
            + if self.badges { BADGE_H } else { 0. }
    }
}

/// "Container · Rust, GPUI" — the type and technology line of a card.
pub fn sub_of(n: &Node, type_name: &str) -> Option<String> {
    let tech = n.data.technology.as_deref().filter(|t| !t.is_empty());
    match (n.node_type.as_str(), tech) {
        ("person" | "actor", None) => None,
        (_, Some(t)) => Some(format!("{type_name} · {t}")),
        ("system" | "container" | "component" | "external-system" | "database" | "queue" | "service" | "node" | "artifact" | "client", None) => Some(type_name.to_string()),
        _ => None,
    }
}

pub fn has_glyph(n: &Node) -> bool {
    n.data.provider.is_some() || n.data.tech.is_some() || n.data.ml_role.is_some()
}

pub fn has_badges(n: &Node) -> bool {
    n.data.security.as_ref().is_some_and(|s| !s.is_empty()) || n.data.standards.as_ref().is_some_and(|s| !s.is_empty()) || n.data.code.as_ref().is_some_and(|c| !c.is_empty())
}

/// Card text of a box `w` wide.
pub fn card_text(n: &Node, w: f32, type_name: &str) -> CardText {
    let inner = w - PAD * 2.;
    let mut body = vec![];
    if let Some(d) = n.description.as_deref().filter(|d| !d.trim().is_empty()) {
        body.extend(wrap(d.trim(), BODY, false, false, inner, 4));
    }
    for r in n.data.responsibilities.iter().flatten().take(4) {
        body.extend(wrap(&format!("· {r}"), BODY, false, false, inner, 2));
    }
    CardText {
        title: wrap(&n.label, TITLE, false, true, inner, 2),
        sub: sub_of(n, type_name).map(|s| super::text::truncate(&s, SUB, true, false, inner)),
        body,
        glyph: has_glyph(n),
        badges: has_badges(n),
    }
}

/// Type name shown on a card (the app's catalogue is not reachable here:
/// English names, the same as the en catalogue).
pub fn type_name(t: &str) -> String {
    let s = crate::i18n::t(&format!("dnode.{t}"));
    if s.starts_with("dnode.") { t.replace('-', " ") } else { s }
}

fn card_h(n: &Node, w: f32, min: f32) -> f32 {
    card_text(n, w, &type_name(&n.node_type)).height().max(min).round()
}

/// Width a box needs for its widest line (clamped).
fn fit_w(lines: impl Iterator<Item = (String, f32, bool)>, min: f32, max: f32) -> f32 {
    let w = lines.map(|(s, size, mono)| width(&s, size, mono, false)).fold(0., f32::max) + PAD * 2. + 8.;
    w.clamp(min, max).round()
}

/// The drawing a free canvas's shape borrows (a rounded box is drawn as a
/// state, an ellipse as a use case, a diamond as a decision).
pub fn shape_of(node_type: &str) -> &str {
    match node_type {
        "rounded" => "state",
        "ellipse" => "usecase",
        "diamond" => "decision",
        t => t,
    }
}

/// Approximate drawn size of a node in diagram units.
pub fn node_size(n: &Node) -> Size {
    let d = &n.data;
    let s = |w: f32, h: f32| Size { w, h };
    match shape_of(&n.node_type) {
        "text" => {
            let lines = wrap(&n.label, TITLE, false, true, 240., 4).len().max(1) as f32;
            s((width(&n.label, TITLE, false, true) + 16.).clamp(60., 256.), 8. + lines * TITLE_LH)
        }
        "class" | "interface" | "enum" => {
            let attrs: Vec<String> = d.attributes.iter().flatten().map(|m| super::members_to_text(std::slice::from_ref(m), false)).collect();
            let methods: Vec<String> = d.methods.iter().flatten().map(|m| super::members_to_text(std::slice::from_ref(m), true)).collect();
            let values = d.values.clone().unwrap_or_default();
            let w = fit_w(attrs.iter().chain(methods.iter()).chain(values.iter()).map(|l| (l.clone(), BODY, true)).chain(std::iter::once((n.label.clone(), TITLE, false))), 200., 340.);
            let stereo = n.node_type != "class" || d.stereotype.is_some();
            let rows = if n.node_type == "enum" { values.len() } else { attrs.len().max(1) + methods.len().max(1) };
            let comps = if n.node_type == "enum" { 1. } else { 2. };
            s(w, 32. + if stereo { 13. } else { 0. } + rows as f32 * 18. + comps * 8. + if has_badges(n) { BADGE_H } else { 0. })
        }
        "entity" => {
            let cols = d.columns.as_deref().unwrap_or_default();
            let w = fit_w(cols.iter().map(|c| (format!("PK {} {}", c.name, c.ty), BODY, true)).chain(std::iter::once((n.label.clone(), TITLE, false))), 220., 360.);
            s(w, 34. + 20. * cols.len().max(1) as f32 + 6. + if has_badges(n) { BADGE_H } else { 0. })
        }
        "screen" => {
            let wide = !is_mobile(d.platform.as_deref());
            s(if wide { 260. } else { 200. }, 52. + 26. * d.elements.as_ref().map(|e| e.len()).unwrap_or(0).max(1) as f32 + 16.)
        }
        "initial" | "final" => s(28., 28.),
        "fork" | "join" => s(160., 8.),
        "merge" => s(40., 40.),
        "usecase" => {
            let lines = wrap(&n.label, TITLE, false, true, 150., 3).len() as f32;
            s(200., (44. + lines * 16.).max(64.))
        }
        "choice" | "decision" => s(150., 84.),
        "start" | "end" => s((width(&n.label, TITLE, false, true) + 40.).clamp(140., 260.), 40.),
        "person" => s(200., card_h(n, 200., 70.) + 30.),
        "actor" => s((width(&n.label, TITLE, false, true) + 16.).clamp(90., 200.), 92.),
        "state" => {
            let lines = wrap(&n.label, TITLE, false, true, 180., 3).len() as f32;
            let acts = d.entry.is_some() as u8 + d.exit.is_some() as u8;
            s(200., (24. + lines * TITLE_LH + if acts > 0 { 10. + 16. * acts as f32 } else { 0. }).max(56.))
        }
        "note" => {
            let text = match n.description.as_deref() {
                Some(desc) if !desc.is_empty() => format!("{}\n{}", n.label, desc),
                _ => n.label.clone(),
            };
            s(200., (26. + BODY_LH * wrap(&text, BODY, false, false, 170., 12).len() as f32).max(56.))
        }
        "zone" | "trust-boundary" => d.size.unwrap_or(Size { w: 420., h: 260. }),
        "system" if super::is_container(n) => d.size.unwrap_or(Size { w: 420., h: 260. }),
        "package" if super::is_container(n) => d.size.unwrap_or(Size { w: 420., h: 260. }),
        "block" if super::is_container(n) => d.size.unwrap_or(Size { w: 420., h: 260. }),
        "package" => s(210., 22. + 40. + 18. * d.elements.as_ref().map(|e| e.len().min(8)).unwrap_or(0) as f32),
        "process" => s(150., 150.),
        "datastore" => s(220., 52.),
        "external-entity" => s(180., 76.),
        "api-gateway" => s(220., 76.),
        "broker" => {
            let topics = d.elements.as_ref().map(|e| e.len()).unwrap_or(0);
            s(240., card_h(n, 240., 80.) + if topics > 0 { 8. + 22. * topics.div_ceil(3) as f32 } else { 0. })
        }
        "database" => s(220., card_h(n, 220., 80.) + 22.),
        "queue" => s(230., card_h(n, 200., 64.)),
        "node" => s(230., card_h(n, 220., 90.) + 10.),
        "client" => s(200., card_h(n, 200., 84.)),
        "layer" | "block" => s(LAYER_W, layer_height(n)),
        "part" | "ip" => {
            let b = hw::pin_box(n);
            s(b.w, b.h)
        }
        _ => s(220., card_h(n, 220., 84.)),
    }
}

/// Height of a layer card: header, up to two lines of parameters, the
/// shape / count footer and the badges.
pub fn layer_height(n: &Node) -> f32 {
    let p = nn::params_text(n.data.params.as_ref(), 6);
    let lines = if p.is_empty() { 0 } else { wrap(&p, BODY, true, false, LAYER_W - 20., 2).len() };
    2. + 30. + if lines > 0 { 8. + 16. * lines as f32 } else { 0. } + if has_layer_footer(n) { 22. } else { 0. } + if has_badges(n) { BADGE_H } else { 0. }
}

pub fn has_layer_footer(n: &Node) -> bool {
    !n.data.out_shape.is_absent() || !n.data.param_count.is_absent()
}

/// Is a screen drawn as a phone? Web and desktop screens are wide; one
/// without a platform keeps the phone frame it always had (its platform
/// is not written on it, see `scene`).
pub fn is_mobile(platform: Option<&str>) -> bool {
    !matches!(platform, Some("web" | "desktop"))
}

/// Data a new node of its type starts with.
pub fn seed_data(n: &mut Node) {
    let d = &mut n.data;
    match n.node_type.as_str() {
        // No platform: the editor gives a new screen the Manifest's.
        "screen" => d.elements = Some(vec![]),
        "entity" => d.columns = Some(vec![super::Column { name: "id".into(), ty: "uuid".into(), pk: true, ..Default::default() }]),
        "zone" | "trust-boundary" => {
            d.contains = Some(vec![]);
        }
        "part" => {
            d.part = Some("other".into());
            d.part_number = super::Tri::Null;
            d.pins = Some(vec![]);
        }
        "ip" => {
            d.ip_type = Some("module".into());
            d.ports = Some(vec![]);
        }
        "layer" => d.layer = Some("Linear".into()),
        _ => {}
    }
}
