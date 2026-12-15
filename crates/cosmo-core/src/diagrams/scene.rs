//! The drawing of a diagram as a display list in diagram units: rectangles,
//! paths, text and icons with colours named by theme token. The app paints
//! it with GPUI at any zoom; the SVG export writes the same list, so the
//! picture and the file look alike. Selection is drawn by the app on top.

use super::hw::{self, PIN_STUB, Side};
use super::layout::{Rect, box_of};
use super::nn;
use super::route::{self, EdgeSpec, Outline, P, Route};
use super::size::{self, BODY, BODY_LH, FRAME_TOP, LAYER_W, PAD, SUB, SUB_LH, TITLE, TITLE_LH};
use super::text::{truncate, width, wrap};
use super::{Diagram, Edge, Kind, Node, Tri, depth, is_container, parent_map, stereo};
use std::collections::HashMap;
use std::path::PathBuf;

/// Colours by theme token (resolved by the app or the SVG palette).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Ink {
    Fg,
    Fg2,
    Fg3,
    Fg4,
    Bg,
    Card,
    Sunk,
    Line,
    LineStrong,
    Accent,
    AccentText,
    Ok,
    Warn,
    Danger,
    Blue,
    Orange,
    Violet,
    Rose,
    /// Edges and arrow heads.
    Edge,
    /// Sticky notes.
    Note,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Paint {
    pub ink: Ink,
    pub alpha: f32,
}

pub const fn ink(ink: Ink) -> Paint {
    Paint { ink, alpha: 1. }
}
pub const fn tint(ink: Ink, alpha: f32) -> Paint {
    Paint { ink, alpha }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stroke {
    pub paint: Paint,
    pub width: f32,
    pub dash: Option<(f32, f32)>,
}

pub fn line(p: Paint, w: f32) -> Stroke {
    Stroke { paint: p, width: w, dash: None }
}
pub fn dashed(p: Paint, w: f32, on: f32, off: f32) -> Stroke {
    Stroke { paint: p, width: w, dash: Some((on, off)) }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Seg {
    Move(P),
    Line(P),
    Quad(P, P),
    Cubic(P, P, P),
    Close,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Weight {
    Normal,
    Medium,
    Bold,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    Left,
    Center,
    Right,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Icon {
    /// A Lucide icon by file name ("cpu").
    Lucide(&'static str),
    /// A bundled Simple Icons logo (slug, brand colour).
    Tech(&'static str, u32),
    /// An icon from an imported vendor pack (SVG or PNG file).
    File(PathBuf),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Prim {
    Rect { r: Rect, radius: f32, fill: Option<Paint>, stroke: Option<Stroke> },
    Ellipse { r: Rect, fill: Option<Paint>, stroke: Option<Stroke> },
    Path { segs: Vec<Seg>, fill: Option<Paint>, stroke: Option<Stroke> },
    /// One line of text; `(x, y)` is the top-left of its line box (`w` wide for centring).
    Text { x: f32, y: f32, w: f32, text: String, size: f32, weight: Weight, mono: bool, italic: bool, paint: Paint, align: Align },
    Icon { r: Rect, icon: Icon, paint: Paint },
}

/// The display list plus what hit testing and the overlays need.
#[derive(Clone, Debug, Default)]
pub struct Scene {
    pub items: Vec<Prim>,
    /// Node id → drawn box (frames included) with its nesting depth.
    pub boxes: Vec<(String, Rect, bool, usize)>,
    /// One route per edge (same order as `Diagram::edges`).
    pub routes: Vec<Route>,
    pub extent: Rect,
}

impl Scene {
    pub fn box_of(&self, id: &str) -> Option<Rect> {
        self.boxes.iter().find(|b| b.0 == id).map(|b| b.1)
    }
}

/// How the scene is built.
pub struct Opts<'a> {
    /// Straight routes only (while dragging, for speed).
    pub fast: bool,
    /// Icon of an imported vendor pack for a node, when one matches.
    pub pack_icon: &'a dyn Fn(&Node) -> Option<PathBuf>,
}

pub struct B {
    pub items: Vec<Prim>,
}

/// A translucent accent tint over the card colour, so the grid does not show through.
fn tinted(fill: Option<Paint>) -> bool {
    fill.is_some_and(|f| f.ink == Ink::Accent && f.alpha < 1.)
}

impl B {
    pub fn rect(&mut self, r: Rect, radius: f32, fill: Option<Paint>, stroke: Option<Stroke>) {
        if tinted(fill) {
            self.items.push(Prim::Rect { r, radius, fill: Some(ink(Ink::Card)), stroke: None });
        }
        self.items.push(Prim::Rect { r, radius, fill, stroke });
    }
    pub fn ellipse(&mut self, r: Rect, fill: Option<Paint>, stroke: Option<Stroke>) {
        if tinted(fill) {
            self.items.push(Prim::Ellipse { r, fill: Some(ink(Ink::Card)), stroke: None });
        }
        self.items.push(Prim::Ellipse { r, fill, stroke });
    }
    pub fn path(&mut self, segs: Vec<Seg>, fill: Option<Paint>, stroke: Option<Stroke>) {
        if tinted(fill) {
            self.items.push(Prim::Path { segs: segs.clone(), fill: Some(ink(Ink::Card)), stroke: None });
        }
        self.items.push(Prim::Path { segs, fill, stroke });
    }
    pub fn poly(&mut self, pts: &[P], closed: bool, fill: Option<Paint>, stroke: Option<Stroke>) {
        let mut segs: Vec<Seg> = pts.iter().enumerate().map(|(i, p)| if i == 0 { Seg::Move(*p) } else { Seg::Line(*p) }).collect();
        if closed {
            segs.push(Seg::Close);
        }
        self.path(segs, fill, stroke);
    }
    pub fn seg(&mut self, a: P, b: P, s: Stroke) {
        self.path(vec![Seg::Move(a), Seg::Line(b)], None, Some(s));
    }
    #[allow(clippy::too_many_arguments)]
    pub fn text(&mut self, x: f32, y: f32, w: f32, text: impl Into<String>, size: f32, weight: Weight, mono: bool, paint: Paint, align: Align) {
        let text = text.into();
        if text.is_empty() {
            return;
        }
        self.items.push(Prim::Text { x, y, w, text, size, weight, mono, italic: false, paint, align });
    }
    pub fn italic_text(&mut self, x: f32, y: f32, w: f32, text: impl Into<String>, size: f32, weight: Weight, paint: Paint, align: Align) {
        self.items.push(Prim::Text { x, y, w, text: text.into(), size, weight, mono: false, italic: true, paint, align });
    }
    pub fn icon(&mut self, r: Rect, icon: Icon, paint: Paint) {
        self.items.push(Prim::Icon { r, icon, paint });
    }
}

fn r(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect { x, y, w, h }
}

// ---- entry ------------------------------------------------------------------

/// The whole drawing. Nodes without a position are drawn at (0, 0): the
/// editor lays a file out (`layout::arrange_for_view`) before it builds.
pub fn build(d: &Diagram, opts: &Opts) -> Scene {
    if d.kind() == Kind::UmlSequence {
        return super::sequence::build(d);
    }
    let parent = parent_map(d);
    let mut b = B { items: vec![] };
    let mut boxes: Vec<(String, Rect, bool, usize)> = d.nodes.iter().map(|n| (n.id.clone(), box_of(n), is_container(n), depth(&parent, &n.id))).collect();
    // frames below everything, outer frames below inner ones
    let mut frames: Vec<&Node> = d.nodes.iter().filter(|n| is_container(n)).collect();
    frames.sort_by_key(|n| depth(&parent, &n.id));
    for f in &frames {
        draw_frame(&mut b, d, f, box_of(f), opts);
    }
    // edges
    let crossings = hw::cdc_crossings(d);
    let styles: Vec<EdgeStyle> = d.edges.iter().map(|e| edge_style(d, e, crossings.get(&e.id))).collect();
    let by_id: HashMap<&str, &Node> = d.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    // Each part's pins laid out once, not at every edge end.
    let mut pins: HashMap<&str, hw::PinBox> = HashMap::new();
    let specs: Vec<EdgeSpec> = d.edges.iter().zip(&styles).map(|(e, s)| spec_of(&by_id, &mut pins, e, s)).collect();
    let rnodes: Vec<(String, Rect, bool)> = boxes.iter().map(|(id, r, f, _)| (id.clone(), *r, *f)).collect();
    let mut routes = route::route_edges(&rnodes, &specs, opts.fast);
    route::attach_to_outlines(&mut routes, &specs, &|id| by_id.get(id).map(|n| (box_of(n), outline(n))));
    for (i, e) in d.edges.iter().enumerate() {
        draw_edge(&mut b, e, &styles[i], &routes[i]);
    }
    // labels hide the lines under them but never a box: the router keeps
    // them off the boxes, and the boxes are drawn after them all the same
    for (i, rt) in routes.iter().enumerate() {
        draw_label(&mut b, rt, &styles[i]);
    }
    // nodes
    for n in d.nodes.iter().filter(|n| !is_container(n)) {
        draw_node(&mut b, d, n, box_of(n), opts, &parent);
    }
    // arrow heads and multiplicities last, so a box never hides where an edge ends
    for (i, rt) in routes.iter().enumerate() {
        draw_ends(&mut b, &styles[i], rt);
    }
    // a model's summary card above the drawing
    if d.kind() == Kind::NnArchitecture && (d.model.is_some() || d.nodes.iter().any(|n| matches!(n.node_type.as_str(), "layer" | "block"))) {
        let e = boxes.iter().map(|b| b.1).reduce(|a, c| a.union(&c)).unwrap_or_default();
        let card = model_card(&mut b, d, e.x, e.y);
        boxes.push(("__model".into(), card, false, 0));
    }
    let mut extent = boxes.iter().map(|b| b.1).reduce(|a, c| a.union(&c)).unwrap_or_default();
    for rt in &routes {
        for p in &rt.pts {
            extent = extent.union(&r(p.0, p.1, 1., 1.));
        }
        if let Some(c) = rt.label_at {
            extent = extent.union(&r(c.0 - rt.label_size.0 / 2., c.1 - rt.label_size.1 / 2., rt.label_size.0, rt.label_size.1));
        }
    }
    // pin labels and stubs stick out of hardware boxes
    if d.kind().is_hardware() {
        extent = extent.inflate(PIN_STUB + 14.);
    }
    boxes.retain(|b| b.0 != "__model");
    Scene { items: b.items, boxes, routes, extent }
}

// ---- edges ------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Head {
    None,
    Open,
    Filled,
    Triangle,
    Diamond,
    DiamondFilled,
    /// ER crow's foot ends.
    One,
    ZeroOne,
    Many,
    OneMany,
    ZeroMany,
}

#[derive(Clone, Debug)]
pub struct EdgeStyle {
    pub stroke: Stroke,
    pub start: Head,
    pub end: Head,
    pub label: Option<String>,
    pub src_card: Option<String>,
    pub tgt_card: Option<String>,
    pub curve: Option<Side>,
}

fn crow(c: Option<&str>) -> Head {
    let v = c.unwrap_or("1").trim().to_ascii_uppercase();
    let many = v.contains('*') || v.contains('N') || v.contains('M');
    let opt = v.starts_with('0');
    match (many, opt) {
        (true, true) => Head::ZeroMany,
        (true, false) => Head::OneMany,
        (false, true) => Head::ZeroOne,
        (false, false) => Head::One,
    }
}

/// Is this cardinality drawn as a crow's foot (no text needed)?
fn standard_card(c: &str) -> bool {
    matches!(c.trim(), "1" | "0..1" | "1..1" | "*" | "0..*" | "1..*" | "N" | "0..N" | "1..N" | "M" | "n" | "m")
}

pub fn edge_style(_d: &Diagram, e: &Edge, crossing: Option<&hw::Crossing>) -> EdgeStyle {
    let dt = &e.data;
    let base = line(ink(Ink::Edge), 1.3);
    let mut st = EdgeStyle { stroke: base, start: Head::None, end: Head::None, label: None, src_card: None, tgt_card: None, curve: None };
    match e.edge_type.as_str() {
        "net" => {
            st.stroke = line(ink(hw::bus_ink(dt.bus.as_deref(), dt.net.as_deref())), match dt.bus.as_deref() {
                Some("power") => 2.6,
                Some("GPIO") | Some("other") | None => 1.3,
                _ => 1.7,
            });
            match dt.bus.as_deref() {
                Some("SWD/JTAG") | Some("clock") => st.stroke.dash = Some((5., 3.)),
                Some("RF") => st.stroke.dash = Some((2., 3.)),
                _ => {}
            }
            st.label = hw::hw_edge_text(e);
        }
        "clock" => {
            st.stroke = dashed(ink(hw::domain_ink(dt.clock_domain.as_deref().or(dt.net.as_deref()))), 1.5, 6., 3.);
            st.end = Head::Filled;
            st.label = hw::hw_edge_text(e);
        }
        "reset" => {
            st.stroke = dashed(ink(Ink::Danger), 1.2, 2., 3.);
            st.label = hw::hw_edge_text(e);
        }
        "signal" => {
            let wide = matches!(&dt.width, Tri::Val(w) if w.num().is_some_and(|v| v >= 32.)) || dt.iface.as_deref().is_some_and(|i| i != "native");
            st.stroke = line(ink(Ink::Edge), if wide { 2. } else { 1.3 });
            st.end = Head::Filled;
            let mut label = hw::hw_edge_text(e);
            if let Some(c) = crossing {
                st.stroke = line(ink(if c.sync.is_some() { Ink::Ok } else { Ink::Danger }), 2.1);
                let cdc = match &c.sync {
                    Some(s) => format!("CDC · {s}"),
                    None => crate::i18n::t("diagrams.cdc_unsynced"),
                };
                label = Some(match label {
                    Some(l) => format!("{l} · {cdc}"),
                    None => cdc,
                });
            }
            st.label = label;
        }
        "skip" | "attention" => {
            let skip = e.edge_type == "skip";
            st.stroke = if skip { dashed(ink(Ink::Blue), 1.5, 6., 4.) } else { dashed(ink(Ink::Orange), 1.5, 2., 4.) };
            st.end = Head::Open;
            st.curve = Some(if skip { Side::R } else { Side::L });
            st.label = e.label.clone();
        }
        "relationship" => {
            st.start = crow(dt.source_cardinality.as_deref());
            st.end = crow(dt.target_cardinality.as_deref());
            st.label = e.label.clone();
            st.src_card = dt.source_cardinality.clone().filter(|c| !standard_card(c));
            st.tgt_card = dt.target_cardinality.clone().filter(|c| !standard_card(c));
        }
        t => {
            st.end = match t {
                "inheritance" | "implementation" => Head::Triangle,
                "request" | "forward" | "dataflow" => Head::Filled,
                "association" | "aggregation" | "composition" | "line" => Head::None,
                _ => Head::Open,
            };
            st.start = match t {
                "composition" => Head::DiamondFilled,
                "aggregation" => Head::Diamond,
                _ => Head::None,
            };
            let asynchronous = matches!(t, "publish" | "subscribe");
            let dash = super::DASHED_EDGES.contains(&t);
            st.stroke = Stroke {
                paint: ink(if asynchronous { Ink::Warn } else { Ink::Edge }),
                width: if matches!(t, "request" | "dataflow") { 1.6 } else { 1.3 },
                dash: dash.then_some((5., 4.)),
            };
            let parts: Vec<String> = [
                stereo(t).map(str::to_string),
                e.label.clone().or(dt.trigger.clone()),
                dt.guard.as_ref().map(|g| format!("[{}]", g.trim_matches(['[', ']']))),
                dt.technology.as_ref().map(|t| format!("[{t}]")),
            ]
            .into_iter()
            .flatten()
            .filter(|s| !s.is_empty())
            .collect();
            st.label = (!parts.is_empty()).then(|| parts.join(" "));
            st.src_card = dt.source_cardinality.clone();
            st.tgt_card = dt.target_cardinality.clone();
        }
    }
    st
}

fn spec_of<'a>(by_id: &HashMap<&str, &'a Node>, pins: &mut HashMap<&'a str, hw::PinBox>, e: &Edge, st: &EdgeStyle) -> EdgeSpec {
    let mut pin = |id: &str, name: Option<&str>| -> Option<(Side, P)> {
        let name = name?;
        let n = *by_id.get(id)?;
        if !matches!(n.node_type.as_str(), "part" | "ip") {
            return None;
        }
        let pb = pins.entry(n.id.as_str()).or_insert_with(|| hw::pin_box(n));
        let p = pb.pins.iter().find(|p| p.name == name)?;
        let at = n.position.unwrap_or_default();
        Some((p.side, (at.x + p.x, at.y + p.y)))
    };
    let (src_pin, tgt_pin) = (pin(&e.source, e.data.source_pin.as_deref()), pin(&e.target, e.data.target_pin.as_deref()));
    EdgeSpec {
        source: e.source.clone(),
        target: e.target.clone(),
        src_pin,
        tgt_pin,
        curve: st.curve,
        label: st.label.clone(),
        downward: e.edge_type == "forward",
    }
}

/// A rounded orthogonal polyline (corner radius 6).
pub fn rounded(pts: &[P], radius: f32) -> Vec<Seg> {
    let mut segs = vec![];
    if pts.is_empty() {
        return segs;
    }
    segs.push(Seg::Move(pts[0]));
    for i in 1..pts.len() {
        if i + 1 < pts.len() {
            let (a, b, c) = (pts[i - 1], pts[i], pts[i + 1]);
            let l1 = ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt();
            let l2 = ((c.0 - b.0).powi(2) + (c.1 - b.1).powi(2)).sqrt();
            let rr = radius.min(l1 / 2.).min(l2 / 2.);
            if rr < 0.5 {
                segs.push(Seg::Line(b));
                continue;
            }
            let p1 = (b.0 - (b.0 - a.0) / l1 * rr, b.1 - (b.1 - a.1) / l1 * rr);
            let p2 = (b.0 + (c.0 - b.0) / l2 * rr, b.1 + (c.1 - b.1) / l2 * rr);
            segs.push(Seg::Line(p1));
            segs.push(Seg::Quad(b, p2));
        } else {
            segs.push(Seg::Line(pts[i]));
        }
    }
    segs
}

/// The arrow head / end mark at `tip`, pointing along `dir` (unit vector into the end).
pub fn draw_head(b: &mut B, head: Head, tip: P, dir: P, st: &Stroke, bg: Paint) {
    let (ux, uy) = dir;
    let at = |along: f32, side: f32| (tip.0 - ux * along - uy * side, tip.1 - uy * along + ux * side);
    let paint = st.paint;
    let w = 1.3_f32.max(st.width.min(1.8));
    match head {
        Head::None => {}
        Head::Open => b.poly(&[at(10., 5.), tip, at(10., -5.)], false, None, Some(line(paint, w))),
        Head::Filled => b.poly(&[tip, at(10., 4.5), at(10., -4.5)], true, Some(paint), Some(line(paint, 1.))),
        Head::Triangle => b.poly(&[tip, at(13., 7.), at(13., -7.)], true, Some(bg), Some(line(paint, 1.4))),
        Head::Diamond | Head::DiamondFilled => {
            let fill = if head == Head::DiamondFilled { paint } else { bg };
            b.poly(&[tip, at(8., 5.), at(16., 0.), at(8., -5.)], true, Some(fill), Some(line(paint, 1.4)))
        }
        Head::One | Head::ZeroOne | Head::Many | Head::OneMany | Head::ZeroMany => {
            let s = line(paint, 1.3);
            // the bar / circle furthest out says "at least", the inner mark "at most"
            let many = matches!(head, Head::Many | Head::OneMany | Head::ZeroMany);
            if many {
                b.seg(at(0., 7.), at(12., 0.), s);
                b.seg(at(0., -7.), at(12., 0.), s);
            } else {
                b.seg(at(6., 6.), at(6., -6.), s);
            }
            match head {
                Head::ZeroOne | Head::ZeroMany => {
                    let c = at(19., 0.);
                    b.ellipse(r(c.0 - 4., c.1 - 4., 8., 8.), Some(bg), Some(s));
                }
                _ => b.seg(at(14., 6.), at(14., -6.), s),
            }
        }
    }
}

fn draw_edge(b: &mut B, e: &Edge, st: &EdgeStyle, rt: &Route) {
    if rt.pts.len() < 2 {
        return;
    }
    let _ = e;
    // shorten the line where a head sits so it does not poke through
    let mut pts = rt.pts.clone();
    let back = |h: Head| match h {
        Head::Triangle => 12.,
        Head::Diamond | Head::DiamondFilled => 15.,
        Head::Filled => 8.,
        _ => 0.,
    };
    if !rt.curve {
        let n = pts.len();
        let (sb, eb) = (back(st.start), back(st.end));
        if eb > 0. {
            let d = rt.end_dir(true);
            pts[n - 1] = (pts[n - 1].0 - d.0 * eb, pts[n - 1].1 - d.1 * eb);
        }
        if sb > 0. {
            let d = rt.end_dir(false);
            pts[0] = (pts[0].0 - d.0 * sb, pts[0].1 - d.1 * sb);
        }
        b.path(rounded(&pts, 7.), None, Some(st.stroke));
    } else {
        b.path(vec![Seg::Move(pts[0]), Seg::Cubic(pts[1], pts[2], pts[3])], None, Some(st.stroke));
    }
}

/// Arrow heads / end marks and the multiplicities just outside the ends.
fn draw_ends(b: &mut B, st: &EdgeStyle, rt: &Route) {
    if rt.pts.len() < 2 {
        return;
    }
    let bg = ink(Ink::Bg);
    let n = rt.pts.len();
    let end_dir = if rt.curve {
        let (a, c) = (rt.pts[2], rt.pts[3]);
        let l = ((c.0 - a.0).powi(2) + (c.1 - a.1).powi(2)).sqrt().max(0.01);
        ((c.0 - a.0) / l, (c.1 - a.1) / l)
    } else {
        rt.end_dir(true)
    };
    draw_head(b, st.end, rt.pts[n - 1], end_dir, &st.stroke, bg);
    draw_head(b, st.start, rt.pts[0], rt.end_dir(false), &st.stroke, bg);
    // multiplicities just outside the ends
    let card = |b: &mut B, text: &str, p: P, side: Option<Side>| {
        let (dx, dy) = match side {
            Some(Side::R) => (14., -10.),
            Some(Side::L) => (-14., -10.),
            Some(Side::T) => (12., -12.),
            _ => (12., 12.),
        };
        let w = width(text, 10., true, false) + 6.;
        b.text(p.0 + dx - w / 2., p.1 + dy - 7., w, text, 10., Weight::Normal, true, ink(Ink::Fg2), Align::Center);
    };
    if let Some(c) = &st.src_card {
        card(b, c, rt.pts[0], rt.src_side);
    }
    if let Some(c) = &st.tgt_card {
        card(b, c, rt.pts[n - 1], rt.tgt_side);
    }
}

fn draw_label(b: &mut B, rt: &Route, st: &EdgeStyle) {
    let (Some(text), Some(c)) = (&rt.label, rt.label_at) else { return };
    let lines = route::label_lines(text);
    let (w, h) = rt.label_size;
    let h = h.max(lines.len() as f32 * 15. + 2.);
    b.rect(r(c.0 - w / 2., c.1 - h / 2., w, h), 4., Some(ink(Ink::Bg)), None);
    let paint = if st.stroke.paint.ink == Ink::Danger || st.stroke.paint.ink == Ink::Ok { st.stroke.paint } else { ink(Ink::Fg2) };
    for (i, l) in lines.iter().enumerate() {
        b.text(c.0 - w / 2., c.1 - h / 2. + 1. + i as f32 * 15., w, l.clone(), route::LABEL_FONT, Weight::Medium, false, paint, Align::Center);
    }
}

// ---- nodes --------------------------------------------------------------------

/// The outline a node is drawn with (where edges meet it).
pub fn outline(n: &Node) -> Outline {
    match n.node_type.as_str() {
        "merge" | "choice" | "decision" => Outline::Diamond,
        "initial" | "final" | "usecase" | "process" => Outline::Ellipse,
        "start" | "end" => Outline::Pill,
        "api-gateway" => Outline::Hexagon(20.),
        _ => Outline::Rect,
    }
}

fn internal(d: &Diagram, n: &Node) -> bool {
    matches!(d.kind(), Kind::C4Context | Kind::C4Container | Kind::C4Component | Kind::HighLevel | Kind::Microservice | Kind::UmlDeployment)
        && matches!(n.node_type.as_str(), "system" | "container" | "component" | "service" | "database" | "queue")
}

fn type_label(t: &str) -> String {
    size::type_name(t)
}

/// The node's icon: a vendor pack's, a technology logo, or a neutral one.
pub fn node_glyph(n: &Node, opts: &Opts) -> Option<Icon> {
    if let Some(p) = (opts.pack_icon)(n) {
        return Some(Icon::File(p));
    }
    if let Some(t) = n.data.tech.as_deref().and_then(tech_logo) {
        return Some(t);
    }
    if let Some(role) = n.data.ml_role.as_deref() {
        return Some(Icon::Lucide(role_icon(role)));
    }
    if let Some(cat) = n.data.category.as_deref() {
        return Some(Icon::Lucide(category_icon(cat)));
    }
    if n.data.provider.as_deref() == Some("on-prem") {
        return Some(Icon::Lucide("building-2"));
    }
    if n.data.provider.is_some() {
        return Some(Icon::Lucide("cloud"));
    }
    if n.data.tech.is_some() {
        return Some(Icon::Lucide("box"));
    }
    None
}

/// A bundled technology logo for a name ("PyTorch", "torch", "postgres").
pub fn tech_logo(name: &str) -> Option<Icon> {
    let slug = crate::tech::find(name).or_else(|| super::icons::match_tech(name))?;
    let hex = crate::tech::TECH.iter().find(|t| t.0 == slug).and_then(|t| u32::from_str_radix(t.2, 16).ok()).unwrap_or(0x888888);
    Some(Icon::Tech(slug, hex))
}

pub fn role_icon(role: &str) -> &'static str {
    match role {
        "dataset" => "table-2",
        "feature-store" => "boxes",
        "training" => "dumbbell",
        "model-registry" => "library",
        "model" => "box",
        "inference" => "rocket",
        "monitoring" => "activity",
        "vector-db" => "database-zap",
        "llm" => "sparkles",
        "prompt" => "message-square-text",
        "embedding" => "binary",
        "pipeline" => "workflow",
        "notebook" => "notebook-pen",
        "experiment-tracking" => "flask-conical",
        "labeling" => "tags",
        "agent" => "bot",
        _ => "box",
    }
}

pub fn category_icon(cat: &str) -> &'static str {
    match cat {
        "compute" => "cpu",
        "containers" => "container",
        "serverless" => "zap",
        "storage" => "hard-drive",
        "data" => "database",
        "integration" => "workflow",
        "network" => "network",
        "edge" => "globe",
        "security" => "shield",
        "identity" => "key-round",
        "observability" => "activity",
        "analytics" => "chart-column",
        "ai-ml" => "brain",
        "management" => "settings-2",
        _ => "cloud",
    }
}

/// Centered card text (title, type line, body) inside `area`, from `top`.
fn card_body(b: &mut B, n: &Node, area: Rect, top: f32, opts: &Opts, sub_override: Option<String>) -> f32 {
    let tn = type_label(&n.node_type);
    let ct = size::card_text(n, area.w, &tn);
    let mut y = top + PAD;
    let inner = area.w - PAD * 2.;
    if ct.glyph
        && let Some(icon) = node_glyph(n, opts)
    {
        b.icon(r(area.x + area.w / 2. - 12., y, 24., 24.), icon, ink(Ink::Fg2));
        y += size::GLYPH_H;
    }
    for l in &ct.title {
        b.text(area.x + PAD, y, inner, l.clone(), TITLE, Weight::Bold, false, ink(Ink::Fg), Align::Center);
        y += TITLE_LH;
    }
    let sub = sub_override.or_else(|| n.data.service.clone().map(|s| truncate(&s, SUB, true, false, inner))).or(ct.sub.clone());
    if let Some(s) = sub {
        b.text(area.x + PAD, y + 1., inner, s, SUB, Weight::Normal, true, ink(Ink::Fg3), Align::Center);
        y += SUB_LH + 2.;
    }
    if !ct.body.is_empty() {
        y += 6.;
        for l in &ct.body {
            b.text(area.x + PAD, y, inner, l.clone(), BODY, Weight::Normal, false, ink(Ink::Fg2), Align::Center);
            y += BODY_LH;
        }
    }
    if ct.badges {
        badges(b, n, area.x + PAD, area.bottom() - size::BADGE_H + 2.);
    }
    y
}

fn badges(b: &mut B, n: &Node, x: f32, y: f32) {
    let mut x = x;
    let chip = |b: &mut B, x: f32, icon: &'static str, text: String, p: Ink| -> f32 {
        let w = 22. + width(&text, 10., false, false);
        b.rect(r(x, y, w, 18.), 4., Some(tint(p, 0.12)), None);
        b.icon(r(x + 4., y + 3., 12., 12.), Icon::Lucide(icon), ink(p));
        b.text(x + 18., y + 2., w - 20., text, 10., Weight::Medium, false, ink(p), Align::Left);
        w + 4.
    };
    if let Some(s) = n.data.security.as_ref().filter(|s| !s.is_empty()) {
        x += chip(b, x, "shield-check", s.len().to_string(), Ink::Ok);
    }
    for s in n.data.standards.iter().flatten().take(2) {
        x += chip(b, x, "book-check", truncate(s, 10., false, false, 90.), Ink::Accent);
    }
    if let Some(c) = n.data.code.as_ref().filter(|c| !c.is_empty()) {
        chip(b, x, "file-code", c.len().to_string(), Ink::Fg3);
    }
}

fn card(b: &mut B, d: &Diagram, n: &Node, rect: Rect, opts: &Opts, dashed_border: bool) {
    let inner = internal(d, n);
    let fill = if inner { tint(Ink::Accent, 0.09) } else { ink(Ink::Card) };
    let border = if inner { tint(Ink::Accent, 0.55) } else { ink(Ink::LineStrong) };
    let stroke = if dashed_border { dashed(border, 1., 5., 3.) } else { line(border, 1.) };
    b.rect(rect, 8., Some(fill), Some(stroke));
    card_body(b, n, rect, rect.y, opts, None);
}

fn draw_node(b: &mut B, d: &Diagram, n: &Node, rect: Rect, opts: &Opts, parent: &HashMap<String, String>) {
    let _ = parent;
    let dd = &n.data;
    let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
    let fg = ink(Ink::Fg);
    let strong = line(ink(Ink::LineStrong), 1.);
    let ty = size::shape_of(&n.node_type);
    match ty {
        "layer" | "block" => layer_card(b, n, rect, opts),
        "part" | "ip" => pin_card(b, n, rect),
        "class" | "interface" | "enum" => class_box(b, n, rect),
        "entity" => entity_box(b, n, rect),
        "screen" => screen_box(b, n, rect),
        "initial" => b.ellipse(rect, Some(fg), None),
        "final" => {
            b.ellipse(rect, Some(ink(Ink::Bg)), Some(line(fg, 2.)));
            b.ellipse(rect.inflate(-6.), Some(fg), None);
        }
        "fork" | "join" => b.rect(rect, 3., Some(fg), None),
        "merge" | "choice" | "decision" => {
            let (cx, cy) = rect.center();
            b.poly(&[(cx, y), (x + w, cy), (cx, y + h), (x, cy)], true, Some(ink(Ink::Card)), Some(strong));
            if ty == "decision" || ty == "choice" {
                let lines = wrap(&n.label, BODY, false, true, w * 0.6, 2);
                let top = cy - lines.len() as f32 * BODY_LH / 2.;
                for (i, l) in lines.iter().enumerate() {
                    b.text(x, top + i as f32 * BODY_LH, w, l.clone(), BODY, Weight::Medium, false, fg, Align::Center);
                }
            }
        }
        "usecase" => {
            b.ellipse(rect, Some(ink(Ink::Card)), Some(strong));
            let lines = wrap(&n.label, TITLE, false, true, w - 50., 3);
            let top = y + h / 2. - lines.len() as f32 * 16. / 2.;
            for (i, l) in lines.iter().enumerate() {
                b.text(x + 25., top + i as f32 * 16., w - 50., l.clone(), 12., Weight::Medium, false, fg, Align::Center);
            }
        }
        "start" | "end" => {
            let start = n.node_type == "start";
            b.rect(rect, h / 2., Some(if start { tint(Ink::Ok, 0.12) } else { ink(Ink::Sunk) }), Some(line(if start { ink(Ink::Ok) } else { ink(Ink::LineStrong) }, 1.)));
            b.text(x, y + h / 2. - 8., w, truncate(&n.label, 12., false, true, w - 20.), 12., Weight::Medium, false, if start { ink(Ink::Ok) } else { fg }, Align::Center);
        }
        "state" => {
            b.rect(rect, 14., Some(ink(Ink::Card)), Some(strong));
            let lines = wrap(&n.label, TITLE, false, true, w - 20., 3);
            let mut ty = y + 12.;
            for l in &lines {
                b.text(x + 10., ty, w - 20., l.clone(), TITLE, Weight::Bold, false, fg, Align::Center);
                ty += TITLE_LH;
            }
            if dd.entry.is_some() || dd.exit.is_some() {
                ty += 4.;
                b.seg((x, ty), (x + w, ty), line(ink(Ink::Line), 1.));
                ty += 5.;
                for (k, v) in [("entry", &dd.entry), ("exit", &dd.exit)] {
                    if let Some(v) = v {
                        b.text(x + 12., ty, w - 24., truncate(&format!("{k} / {v}"), 10.5, true, false, w - 24.), 10.5, Weight::Normal, true, ink(Ink::Fg2), Align::Left);
                        ty += 16.;
                    }
                }
            }
        }
        "note" => {
            let f = 12.;
            b.poly(&[(x, y), (x + w - f, y), (x + w, y + f), (x + w, y + h), (x, y + h)], true, Some(tint(Ink::Note, 0.16)), Some(line(tint(Ink::Note, 0.6), 1.)));
            b.poly(&[(x + w - f, y), (x + w - f, y + f), (x + w, y + f)], false, None, Some(line(tint(Ink::Note, 0.6), 1.)));
            let text = match n.description.as_deref() {
                Some(desc) if !desc.is_empty() => format!("{}\n{}", n.label, desc),
                _ => n.label.clone(),
            };
            for (i, l) in wrap(&text, BODY, false, false, w - 26., 12).iter().enumerate() {
                b.text(x + 12., y + 12. + i as f32 * BODY_LH, w - 24., l.clone(), BODY, if i == 0 { Weight::Medium } else { Weight::Normal }, false, ink(Ink::Fg2), Align::Left);
            }
        }
        "actor" => {
            let cx = x + w / 2.;
            let s = line(fg, 1.6);
            b.ellipse(r(cx - 9., y + 2., 18., 18.), Some(ink(Ink::Bg)), Some(s));
            b.seg((cx, y + 20.), (cx, y + 44.), s);
            b.seg((cx - 16., y + 28.), (cx + 16., y + 28.), s);
            b.seg((cx, y + 44.), (cx - 13., y + 62.), s);
            b.seg((cx, y + 44.), (cx + 13., y + 62.), s);
            b.text(x, y + 68., w, truncate(&n.label, 12., false, true, w), 12., Weight::Bold, false, fg, Align::Center);
        }
        "person" => {
            // C4 person: a head over a rounded body
            let cx = x + w / 2.;
            let inner = internal(d, n);
            let fill = if inner { tint(Ink::Accent, 0.09) } else { ink(Ink::Card) };
            b.ellipse(r(cx - 16., y, 32., 32.), Some(fill), Some(strong));
            let body = r(x, y + 30., w, h - 30.);
            b.rect(body, 16., Some(fill), Some(strong));
            card_body(b, n, body, body.y, opts, None);
        }
        "database" => {
            let inner = internal(d, n);
            let fill = if inner { tint(Ink::Accent, 0.09) } else { ink(Ink::Card) };
            let border = line(if inner { tint(Ink::Accent, 0.55) } else { ink(Ink::LineStrong) }, 1.);
            let e = 11.;
            b.path(
                vec![
                    Seg::Move((x, y + e)),
                    Seg::Cubic((x, y - e * 0.35), (x + w, y - e * 0.35), (x + w, y + e)),
                    Seg::Line((x + w, y + h - e)),
                    Seg::Cubic((x + w, y + h + e * 0.35), (x, y + h + e * 0.35), (x, y + h - e)),
                    Seg::Close,
                ],
                Some(fill),
                Some(border),
            );
            b.path(vec![Seg::Move((x, y + e)), Seg::Cubic((x, y + e * 2.35), (x + w, y + e * 2.35), (x + w, y + e))], None, Some(border));
            card_body(b, n, r(x, y + 14., w, h - 14.), y + 14., opts, None);
        }
        "queue" => {
            let inner = internal(d, n);
            let fill = if inner { tint(Ink::Accent, 0.09) } else { ink(Ink::Card) };
            let border = line(if inner { tint(Ink::Accent, 0.55) } else { ink(Ink::LineStrong) }, 1.);
            let e = 12.;
            b.path(
                vec![
                    Seg::Move((x + e, y)),
                    Seg::Line((x + w - e, y)),
                    Seg::Cubic((x + w + e * 0.35, y), (x + w + e * 0.35, y + h), (x + w - e, y + h)),
                    Seg::Line((x + e, y + h)),
                    Seg::Cubic((x - e * 0.35, y + h), (x - e * 0.35, y), (x + e, y)),
                    Seg::Close,
                ],
                Some(fill),
                Some(border),
            );
            b.path(vec![Seg::Move((x + w - e, y)), Seg::Cubic((x + w - e * 2.35, y), (x + w - e * 2.35, y + h), (x + w - e, y + h))], None, Some(border));
            card_body(b, n, r(x + 10., y, w - 30., h), y, opts, None);
        }
        "node" => {
            let o = 10.;
            let front = r(x, y + o, w - o, h - o);
            b.poly(&[(x, y + o), (x + o, y), (x + w, y), (x + w - o, y + o)], true, Some(ink(Ink::Sunk)), Some(strong));
            b.poly(&[(x + w - o, y + o), (x + w, y), (x + w, y + h - o), (x + w - o, y + h)], true, Some(ink(Ink::Sunk)), Some(strong));
            b.rect(front, 2., Some(ink(Ink::Card)), Some(strong));
            card_body(b, n, front, front.y, opts, None);
        }
        "artifact" | "component" => {
            card(b, d, n, rect, opts, false);
            let icon = if n.node_type == "artifact" { "file" } else { "component" };
            b.icon(r(x + w - 22., y + 8., 14., 14.), Icon::Lucide(icon), ink(Ink::Fg3));
        }
        "external-system" => {
            b.rect(rect, 8., Some(ink(Ink::Sunk)), Some(strong));
            card_body(b, n, rect, y, opts, None);
        }
        "process" => {
            b.ellipse(rect, Some(ink(Ink::Card)), Some(strong));
            let mut ty = y + h / 2. - 20.;
            if let Some(num) = &dd.number {
                b.text(x, ty - 14., w, num.clone(), 10.5, Weight::Normal, true, ink(Ink::Fg3), Align::Center);
                b.seg((x + w / 2. - 28., ty + 1.), (x + w / 2. + 28., ty + 1.), line(ink(Ink::Line), 1.));
                ty += 6.;
            }
            for l in wrap(&n.label, 12., false, true, w - 34., 3) {
                b.text(x + 17., ty, w - 34., l, 12., Weight::Bold, false, fg, Align::Center);
                ty += 16.;
            }
            if let Some(t) = &dd.technology {
                b.text(x + 17., ty, w - 34., truncate(t, 10., false, false, w - 34.), 10., Weight::Normal, false, ink(Ink::Fg3), Align::Center);
            }
        }
        "datastore" => {
            b.rect(rect, 0., Some(ink(Ink::Card)), None);
            let s = line(ink(Ink::Fg2), 1.6);
            b.seg((x, y), (x + w, y), s);
            b.seg((x, y + h), (x + w, y + h), s);
            b.seg((x + 46., y), (x + 46., y + h), line(ink(Ink::LineStrong), 1.));
            b.text(x, y + h / 2. - 8., 46., dd.number.clone().unwrap_or_else(|| "D".into()), 10.5, Weight::Normal, true, ink(Ink::Fg3), Align::Center);
            b.text(x + 54., y + h / 2. - 9., w - 60., truncate(&n.label, 12., false, true, w - 60.), 12., Weight::Bold, false, fg, Align::Left);
        }
        "external-entity" => {
            b.rect(rect, 2., Some(ink(Ink::Card)), Some(line(ink(Ink::Fg2), 2.)));
            b.icon(r(x + w / 2. - 7., y + 12., 14., 14.), Icon::Lucide("building-2"), ink(Ink::Fg3));
            for (i, l) in wrap(&n.label, 12., false, true, w - 20., 2).iter().enumerate() {
                b.text(x + 10., y + 32. + i as f32 * 16., w - 20., l.clone(), 12., Weight::Bold, false, fg, Align::Center);
            }
        }
        "api-gateway" => {
            let cy = y + h / 2.;
            b.poly(&[(x + 20., y), (x + w - 20., y), (x + w, cy), (x + w - 20., y + h), (x + 20., y + h), (x, cy)], true, Some(ink(Ink::Card)), Some(strong));
            let glyph = node_glyph(n, opts).unwrap_or(Icon::Lucide("waypoints"));
            let sub = dd.service.clone().or(dd.technology.clone()).unwrap_or_else(|| type_label("api-gateway"));
            b.icon(r(x + w / 2. - 7., y + 12., 14., 14.), glyph, ink(Ink::Fg3));
            b.text(x + 26., y + 30., w - 52., truncate(&n.label, 12.5, false, true, w - 52.), 12.5, Weight::Bold, false, fg, Align::Center);
            b.text(x + 26., y + 48., w - 52., truncate(&sub, 10., true, false, w - 52.), 10., Weight::Normal, true, ink(Ink::Fg3), Align::Center);
        }
        "broker" => {
            card(b, d, n, rect, opts, false);
            let topics = dd.elements.clone().unwrap_or_default();
            let mut ty = y + h - 8. - 22. * topics.len().div_ceil(3) as f32;
            let mut tx = x + PAD;
            for t in topics.iter() {
                let tw = (width(t, 10., true, false) + 10.).min((w - 2. * PAD) / 1.5);
                if tx + tw > x + w - PAD {
                    tx = x + PAD;
                    ty += 22.;
                }
                b.rect(r(tx, ty, tw, 18.), 4., None, Some(strong));
                b.text(tx, ty + 2., tw, truncate(t, 10., true, false, tw - 6.), 10., Weight::Normal, true, ink(Ink::Fg2), Align::Center);
                tx += tw + 4.;
            }
        }
        "client" => {
            card(b, d, n, rect, opts, false);
            let icon = if dd.platform.as_deref() == Some("mobile") { "smartphone" } else { "monitor" };
            b.icon(r(x + w - 22., y + 8., 14., 14.), Icon::Lucide(icon), ink(Ink::Fg3));
        }
        "text" => {
            // a free canvas's caption: the words alone, no box
            for (i, l) in wrap(&n.label, TITLE, false, true, w, 4).iter().enumerate() {
                b.text(x, y + 4. + i as f32 * TITLE_LH, w, l.clone(), TITLE, Weight::Medium, false, fg, Align::Center);
            }
        }
        "package" => {
            let tab_w = 90f32.min(w * 0.5);
            b.rect(r(x, y, tab_w, 20.), 4., Some(ink(Ink::Sunk)), Some(strong));
            b.icon(r(x + 7., y + 4., 12., 12.), Icon::Lucide("folder"), ink(Ink::Fg3));
            let st = dd.stereotype.as_ref().map(|s| format!("«{s}»")).unwrap_or_else(|| type_label("package"));
            b.text(x + 22., y + 3., tab_w - 26., truncate(&st, 10., false, false, tab_w - 26.), 10., Weight::Normal, false, ink(Ink::Fg3), Align::Left);
            let body = r(x, y + 19., w, h - 19.);
            b.rect(body, 6., Some(ink(Ink::Card)), Some(strong));
            b.text(x + PAD, body.y + 8., w - 2. * PAD, truncate(&n.label, TITLE, false, true, w - 20.), TITLE, Weight::Bold, false, fg, Align::Left);
            for (i, el) in dd.elements.iter().flatten().take(8).enumerate() {
                b.text(x + PAD, body.y + 30. + i as f32 * 18., w - 2. * PAD, truncate(el, 10.5, true, false, w - 20.), 10.5, Weight::Normal, true, ink(Ink::Fg2), Align::Left);
            }
        }
        _ => card(b, d, n, rect, opts, false),
    }
}

fn class_box(b: &mut B, n: &Node, rect: Rect) {
    let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
    let dd = &n.data;
    let strong = line(ink(Ink::LineStrong), 1.);
    b.rect(rect, 6., Some(ink(Ink::Card)), Some(strong));
    let stereo = match n.node_type.as_str() {
        "interface" => Some("interface".to_string()),
        "enum" => Some("enumeration".to_string()),
        _ => dd.stereotype.clone(),
    };
    let head_h = 32. + if stereo.is_some() { 13. } else { 0. };
    b.rect(r(x + 0.5, y + 0.5, w - 1., head_h - 0.5), 6., Some(ink(Ink::Sunk)), None);
    let mut ty = y + 8.;
    if let Some(s) = &stereo {
        b.text(x, ty, w, format!("«{s}»"), 10., Weight::Normal, false, ink(Ink::Fg3), Align::Center);
        ty += 13.;
    }
    let title = truncate(&n.label, TITLE, false, true, w - 16.);
    if dd.is_abstract == Some(true) {
        b.italic_text(x, ty, w, title, TITLE, Weight::Bold, ink(Ink::Fg), Align::Center);
    } else {
        b.text(x, ty, w, title, TITLE, Weight::Bold, false, ink(Ink::Fg), Align::Center);
    }
    let mut ry = y + head_h;
    b.seg((x, ry), (x + w, ry), strong);
    let rows = |b: &mut B, items: Vec<String>, ry: &mut f32| {
        *ry += 4.;
        for it in items {
            b.text(x + 10., *ry, w - 20., truncate(&it, BODY, true, false, w - 20.), BODY, Weight::Normal, true, ink(Ink::Fg), Align::Left);
            *ry += 18.;
        }
        if *ry < y + h {
            *ry += 4.;
        }
    };
    if n.node_type == "enum" {
        rows(b, dd.values.clone().unwrap_or_default(), &mut ry);
    } else {
        let attrs: Vec<String> = dd.attributes.iter().flatten().map(|m| super::members_to_text(std::slice::from_ref(m), false)).collect();
        let n_attrs = attrs.len().max(1);
        rows(b, attrs, &mut ry);
        ry = y + head_h + 8. + n_attrs as f32 * 18.;
        b.seg((x, ry), (x + w, ry), line(ink(Ink::Line), 1.));
        let methods: Vec<String> = dd.methods.iter().flatten().map(|m| super::members_to_text(std::slice::from_ref(m), true)).collect();
        rows(b, methods, &mut ry);
    }
    if size::has_badges(n) {
        badges(b, n, x + PAD, y + h - size::BADGE_H + 2.);
    }
}

fn entity_box(b: &mut B, n: &Node, rect: Rect) {
    let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
    let strong = line(ink(Ink::LineStrong), 1.);
    b.rect(rect, 6., Some(ink(Ink::Card)), Some(strong));
    b.rect(r(x + 0.5, y + 0.5, w - 1., 31.5), 6., Some(ink(Ink::Sunk)), None);
    b.icon(r(x + 10., y + 9., 14., 14.), Icon::Lucide("table-2"), ink(Ink::Fg3));
    b.text(x + 30., y + 8., w - 40., truncate(&n.label, TITLE, true, true, w - 40.), TITLE, Weight::Bold, true, ink(Ink::Fg), Align::Left);
    b.seg((x, y + 32.), (x + w, y + 32.), strong);
    let mut ry = y + 36.;
    for c in n.data.columns.iter().flatten() {
        let key = if c.pk { Some(("PK", Ink::Warn)) } else if c.fk.is_some() { Some(("FK", Ink::AccentText)) } else { None };
        if let Some((k, p)) = key {
            b.text(x + 8., ry + 2., 22., k, 9., Weight::Bold, true, ink(p), Align::Left);
        }
        let name = format!("{}{}", c.name, if c.nullable { "?" } else { "" });
        let ty_w = width(&c.ty, BODY, true, false).min(w * 0.45);
        b.text(x + 32., ry, w - 44. - ty_w, truncate(&name, BODY, true, c.pk, w - 44. - ty_w), BODY, if c.pk { Weight::Bold } else { Weight::Normal }, true, ink(Ink::Fg), Align::Left);
        b.text(x + w - 10. - ty_w, ry, ty_w, truncate(&c.ty, BODY, true, false, ty_w), BODY, Weight::Normal, true, ink(Ink::Fg3), Align::Right);
        ry += 20.;
    }
    if size::has_badges(n) {
        badges(b, n, x + PAD, y + h - size::BADGE_H + 2.);
    }
}

fn screen_box(b: &mut B, n: &Node, rect: Rect) {
    let (x, y, w, _h) = (rect.x, rect.y, rect.w, rect.h);
    let mobile = size::is_mobile(n.data.platform.as_deref());
    let strong = line(ink(Ink::LineStrong), 1.);
    b.rect(rect, if mobile { 16. } else { 8. }, Some(ink(Ink::Card)), Some(strong));
    b.text(x + 12., y + 10., w - 24., truncate(&n.label, TITLE, false, true, w - 24.), TITLE, Weight::Bold, false, ink(Ink::Fg), Align::Left);
    // Under the title: the route, else the platform the node names (never
    // a guessed one: a web product's flow once read "mobile" here).
    let route = n.data.route.clone().or_else(|| n.data.platform.clone()).unwrap_or_default();
    b.text(x + 12., y + 28., w - 24., truncate(&route, 10., true, false, w - 24.), 10., Weight::Normal, true, ink(Ink::Fg3), Align::Left);
    let mut ey = y + 52.;
    let els = n.data.elements.clone().unwrap_or_default();
    if els.is_empty() {
        b.rect(r(x + 12., ey, w - 24., 20.), 4., Some(ink(Ink::Sunk)), None);
    }
    for el in els {
        b.rect(r(x + 12., ey, w - 24., 20.), 4., Some(ink(Ink::Bg)), Some(line(ink(Ink::Line), 1.)));
        b.text(x + 18., ey + 3., w - 36., truncate(&el, 10.5, false, false, w - 36.), 10.5, Weight::Normal, false, ink(Ink::Fg2), Align::Left);
        ey += 26.;
    }
}

fn layer_card(b: &mut B, n: &Node, rect: Rect, _opts: &Opts) {
    let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
    let fam = nn::family(n);
    let fi = nn::family_ink(fam);
    let block = n.node_type == "block";
    let border = if block { dashed(ink(Ink::LineStrong), 1., 5., 3.) } else { line(ink(Ink::LineStrong), 1.) };
    b.rect(rect, 6., Some(ink(Ink::Card)), Some(border));
    b.rect(r(x, y, 3., h), 1.5, Some(ink(fi)), None);
    b.rect(r(x + 9., y + 6., 20., 20.), 4., Some(tint(fi, 0.14)), None);
    b.icon(r(x + 13., y + 10., 12., 12.), Icon::Lucide(nn::family_icon(fam)), ink(fi));
    let ty = n.data.layer.as_deref().and_then(|l| l.rsplit('.').next()).map(str::to_string).unwrap_or_else(|| type_label(&n.node_type));
    let tyw = width(&ty, 10.5, true, true).min(110.);
    b.text(x + 34., y + 9., tyw, truncate(&ty, 10.5, true, true, 110.), 10.5, Weight::Bold, true, ink(fi), Align::Left);
    let rep = nn::repeat_text(n.data.repeat.as_ref());
    let rep_w = rep.as_ref().map(|t| width(t, 10., true, false) + 12.).unwrap_or(0.);
    if n.label != ty {
        let avail = w - 34. - tyw - 10. - rep_w - 8.;
        b.text(x + 40. + tyw, y + 8., avail, truncate(&n.label, 11.5, false, true, avail), 11.5, Weight::Bold, false, ink(Ink::Fg), Align::Left);
    }
    if let Some(t) = rep {
        b.rect(r(x + w - rep_w - 8., y + 7., rep_w, 18.), 4., Some(tint(Ink::Accent, 0.12)), None);
        b.text(x + w - rep_w - 8., y + 9., rep_w, t, 10., Weight::Bold, true, ink(Ink::AccentText), Align::Center);
    }
    let mut cy = y + 32.;
    let params = nn::params_text(n.data.params.as_ref(), 6);
    if !params.is_empty() {
        b.seg((x + 3., cy), (x + w, cy), line(ink(Ink::Line), 1.));
        cy += 4.;
        for l in wrap(&params, BODY, true, false, LAYER_W - 20., 2) {
            b.text(x + 10., cy, w - 20., l, 10.5, Weight::Normal, true, ink(Ink::Fg2), Align::Left);
            cy += 16.;
        }
        cy += 4.;
    }
    if size::has_layer_footer(n) {
        b.seg((x + 3., cy), (x + w, cy), line(ink(Ink::Line), 1.));
        let shape = match &n.data.out_shape {
            Tri::Val(s) => format!("→ {s}"),
            Tri::Null => "→ ?".into(),
            Tri::Absent => String::new(),
        };
        let count = match &n.data.param_count {
            Tri::Val(c) => nn::format_count(Some(c.0)).unwrap_or_default(),
            Tri::Null => "?".into(),
            Tri::Absent => String::new(),
        };
        let cw = width(&count, 10.5, true, false);
        b.text(x + 10., cy + 4., w - 30. - cw, truncate(&shape, 10.5, true, false, w - 30. - cw), 10.5, Weight::Normal, true, ink(Ink::Fg3), Align::Left);
        b.text(x + w - 10. - cw, cy + 4., cw, count, 10.5, Weight::Normal, true, ink(Ink::Fg3), Align::Right);
    }
    if size::has_badges(n) {
        badges(b, n, x + PAD, y + h - size::BADGE_H + 2.);
    }
}

fn pin_card(b: &mut B, n: &Node, rect: Rect) {
    let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
    let pb = hw::pin_box(n);
    let kind = if n.node_type == "part" { n.data.part.clone().unwrap_or_else(|| "other".into()) } else { n.data.ip_type.clone().unwrap_or_else(|| "module".into()) };
    let tone = hw::part_ink(&kind);
    b.rect(rect, 6., Some(ink(Ink::Card)), Some(line(ink(Ink::LineStrong), 1.)));
    b.rect(r(x, y, w, 3.), 1.5, Some(ink(tone)), None);
    b.rect(r(x + 8., y + 7., 20., 20.), 4., Some(tint(tone, 0.14)), None);
    b.icon(r(x + 12., y + 11., 12., 12.), Icon::Lucide(hw::part_icon(&n.node_type, &kind)), ink(tone));
    let kind_text = crate::i18n::t(&format!("dpart.{kind}"));
    let kind_text = if kind_text.starts_with("dpart.") { kind.clone() } else { kind_text };
    let kw = width(&kind_text, 10., false, false);
    b.text(x + w - 8. - kw, y + 10., kw, kind_text, 10., Weight::Normal, false, ink(Ink::Fg3), Align::Right);
    let avail = w - 40. - kw - 12.;
    b.text(x + 34., y + 9., avail, truncate(&n.label, 11.5, false, true, avail), 11.5, Weight::Bold, false, ink(Ink::Fg), Align::Left);
    let sub = hw::sub_line(n);
    if !sub.is_empty() {
        b.text(x + 10., y + 28., w - 20., truncate(&sub, 10., true, false, w - 20.), 10., Weight::Normal, true, ink(Ink::Fg2), Align::Left);
    }
    if !pb.pins.iter().any(|p| matches!(p.side, Side::L | Side::R))
        && let Some(desc) = &n.description
    {
        for (i, l) in wrap(desc, BODY, false, false, w - 20., 3).iter().enumerate() {
            b.text(x + 10., y + pb.head + 6. + i as f32 * 16., w - 20., l.clone(), BODY, Weight::Normal, false, ink(Ink::Fg2), Align::Left);
        }
    }
    for p in &pb.pins {
        let color = match (p.dir.as_str(), p.iface.as_deref()) {
            ("power", _) => Ink::Danger,
            ("gnd", _) => Ink::Fg2,
            (_, Some("clock")) => Ink::Warn,
            (_, Some("reset")) => Ink::Danger,
            _ => Ink::Edge,
        };
        let s = line(ink(color), 1.4);
        let (px, py) = (x + p.x, y + p.y);
        let muted = matches!(p.dir.as_str(), "power" | "gnd");
        let tp = ink(if muted { Ink::Fg3 } else { Ink::Fg2 });
        match p.side {
            Side::L => {
                b.seg((px - PIN_STUB, py), (px, py), s);
                b.text(px + 6., py - 7., w / 2. - 8., truncate(&p.text, 10., true, false, w / 2. - 8.), 10., Weight::Normal, true, tp, Align::Left);
            }
            Side::R => {
                b.seg((px, py), (px + PIN_STUB, py), s);
                b.text(px - w / 2., py - 7., w / 2. - 6., truncate(&p.text, 10., true, false, w / 2. - 8.), 10., Weight::Normal, true, tp, Align::Right);
            }
            Side::T => {
                b.seg((px, py - PIN_STUB), (px, py), s);
                b.text(px + 4., py - PIN_STUB - 9., 64., truncate(&p.text, 10., true, false, 64.), 10., Weight::Normal, true, tp, Align::Left);
            }
            Side::B => {
                b.seg((px, py), (px, py + PIN_STUB), s);
                b.text(px + 4., py + 1., 64., truncate(&p.text, 10., true, false, 64.), 10., Weight::Normal, true, tp, Align::Left);
            }
        }
    }
    let _ = h;
    if size::has_badges(n) {
        badges(b, n, x + PAD, y + h - size::BADGE_H + 2.);
    }
}

// ---- frames -----------------------------------------------------------------

fn frame_icon(scope: &str) -> Option<&'static str> {
    match scope {
        "board" => Some("circuit-board"),
        "power-domain" => Some("zap"),
        "shield" => Some("shield-half"),
        "subsystem" => Some("boxes"),
        "clock-domain" => Some("clock"),
        _ => None,
    }
}

fn draw_frame(b: &mut B, d: &Diagram, n: &Node, rect: Rect, opts: &Opts) {
    let (x, y, w, _) = (rect.x, rect.y, rect.w, rect.h);
    let dd = &n.data;
    let header = |b: &mut B, icon: Option<Icon>, icon_ink: Paint, label: &str, chips: Vec<String>, text_ink: Paint| {
        let mut tx = x + 12.;
        if let Some(i) = icon {
            b.icon(r(tx, y + 11., 14., 14.), i, icon_ink);
            tx += 20.;
        }
        let avail = (w - (tx - x) - 12.).max(20.);
        let lw = width(label, 11.5, false, true).min(avail);
        b.text(tx, y + 10., lw + 2., truncate(label, 11.5, false, true, avail), 11.5, Weight::Bold, false, text_ink, Align::Left);
        tx += lw + 8.;
        for c in chips {
            let cw = width(&c, 10., true, false);
            if tx + cw > x + w - 10. {
                break;
            }
            b.text(tx, y + 11., cw, c, 10., Weight::Normal, true, ink(Ink::Fg3), Align::Left);
            tx += cw + 8.;
        }
    };
    match n.node_type.as_str() {
        "package" => {
            let tab_w = (width(&n.label, 11.5, false, true) + 34.).min(w * 0.7);
            b.rect(r(x, y, tab_w, 24.), 6., Some(ink(Ink::Sunk)), Some(line(ink(Ink::LineStrong), 1.)));
            b.rect(r(x, y + 23., w, rect.h - 23.), 12., Some(tint(Ink::Sunk, 0.45)), Some(line(ink(Ink::LineStrong), 1.)));
            b.icon(r(x + 8., y + 6., 12., 12.), Icon::Lucide("folder"), ink(Ink::Fg3));
            b.text(x + 24., y + 5., tab_w - 28., truncate(&n.label, 11.5, false, true, tab_w - 28.), 11.5, Weight::Bold, false, ink(Ink::Fg), Align::Left);
        }
        "block" => {
            b.rect(rect, 12., Some(tint(Ink::Sunk, 0.4)), Some(dashed(ink(Ink::LineStrong), 1., 5., 4.)));
            let chips: Vec<String> = [
                dd.layer.clone().filter(|l| !n.label.contains(l.as_str())),
                nn::repeat_text(dd.repeat.as_ref()),
                nn::format_count(dd.param_count.get().map(|c| c.0)),
            ]
            .into_iter()
            .flatten()
            .collect();
            header(b, Some(Icon::Lucide("layers")), ink(Ink::Accent), &n.label, chips, ink(Ink::Fg2));
        }
        _ => {
            let boundary = n.node_type == "trust-boundary";
            let scope = dd.scope.as_deref().unwrap_or("");
            let hw_scope = if frame_icon(scope).is_some() { Some(scope) } else if dd.clock_domain.is_some() { Some("clock-domain") } else { None };
            if let Some(hs) = hw_scope.filter(|_| d.kind().is_hardware() || dd.clock_domain.is_some()) {
                let clock = hs == "clock-domain";
                let color = if clock { hw::domain_ink(dd.clock_domain.as_deref().or(Some(&n.label))) } else if hs == "power-domain" { Ink::Danger } else { Ink::LineStrong };
                let stroke = if hs == "shield" || clock { dashed(ink(color), 1.2, 6., 4.) } else { line(ink(color), 1.) };
                b.rect(rect, 14., Some(tint(Ink::Sunk, 0.4)), Some(stroke));
                let chips: Vec<String> = [dd.voltage.get().cloned(), dd.clock_domain.clone().filter(|c| *c != n.label), dd.frequency.get().cloned(), dd.technology.clone()].into_iter().flatten().collect();
                header(b, frame_icon(hs).map(Icon::Lucide), ink(color), &n.label, chips, ink(Ink::Fg2));
                return;
            }
            if boundary {
                b.rect(rect, 14., Some(tint(Ink::Danger, 0.03)), Some(dashed(ink(Ink::Danger), 1.2, 6., 4.)));
                header(b, Some(Icon::Lucide("shield-alert")), ink(Ink::Danger), &n.label, vec![], ink(Ink::Danger));
                return;
            }
            let system = n.node_type == "system";
            let pack = (opts.pack_icon)(n).map(Icon::File);
            let icon = if system { None } else { pack.or(if dd.provider.is_some() { Some(Icon::Lucide("cloud")) } else { Some(Icon::Lucide("layers")) }) };
            let exposure = dd.exposure.as_deref();
            let fill = match exposure {
                Some("public") => tint(Ink::Blue, 0.04),
                Some("isolated") => tint(Ink::Violet, 0.04),
                _ => tint(Ink::Sunk, 0.4),
            };
            b.rect(rect, 14., Some(fill), Some(dashed(ink(Ink::LineStrong), 1.2, 6., 4.)));
            let chips: Vec<String> = [dd.technology.clone().map(|t| format!("[{t}]")), dd.region.clone()].into_iter().flatten().collect();
            header(b, icon, ink(Ink::Fg3), &n.label, chips, ink(Ink::Fg2));
            if let Some(desc) = &n.description {
                b.text(x + 12., y + 26., w - 24., truncate(desc, 10.5, false, false, w - 24.), 10.5, Weight::Normal, false, ink(Ink::Fg3), Align::Left);
            }
        }
    }
    let _ = FRAME_TOP;
}

// ---- the model card -------------------------------------------------------------

fn model_card(b: &mut B, d: &Diagram, x0: f32, y0: f32) -> Rect {
    let v = nn::model_view(d);
    let unknown = crate::i18n::t("diagrams.unknown");
    let fmt = |c: &Tri<super::Num>| match c {
        Tri::Val(n) => format!("{} ({})", nn::format_count(Some(n.0)).unwrap_or_default(), super::fmt_num(n.0)),
        _ => unknown.clone(),
    };
    let mut rows: Vec<(String, String)> = vec![
        (crate::i18n::t("diagrams.input_shape"), v.model.input_shape.get().cloned().unwrap_or(unknown.clone())),
        (crate::i18n::t("diagrams.output_shape"), v.model.output_shape.get().cloned().unwrap_or(unknown.clone())),
    ];
    if v.counted {
        rows.push((crate::i18n::t("diagrams.total_params"), fmt(&v.model.total_params)));
    }
    if !v.model.trainable_params.is_absent() && v.model.trainable_params != v.model.total_params {
        rows.push((crate::i18n::t("diagrams.trainable"), fmt(&v.model.trainable_params)));
    }
    if v.sum.written > 0 && (v.model.total_params.get().is_none() || v.mismatch) {
        let s = nn::format_count(Some(v.sum.total)).unwrap_or_default();
        rows.push((crate::i18n::t("diagrams.layer_sum"), if v.sum.unknown > 0 { format!("{s} + {} ?", v.sum.unknown) } else { s }));
    }
    if v.counted || !v.model.flops.is_absent() {
        let f = match &v.model.flops {
            Tri::Val(serde_json::Value::String(s)) => s.clone(),
            Tri::Val(x) => x.to_string(),
            _ => unknown.clone(),
        };
        rows.push(("FLOPs".into(), f));
    }
    let w = 300.;
    let h = 40. + rows.len() as f32 * 18. + 10. + if v.mismatch { 22. } else { 0. };
    let rect = r(x0, y0 - h - 40., w, h);
    b.rect(rect, 8., Some(ink(Ink::Card)), Some(line(ink(Ink::LineStrong), 1.)));
    let tech = v.model.tech.clone().filter(|t| !t.trim().is_empty());
    let icon = tech.as_deref().and_then(tech_logo).unwrap_or(Icon::Lucide("layers"));
    b.icon(r(rect.x + 10., rect.y + 9., 20., 20.), icon, ink(Ink::Accent));
    let title = match &tech {
        Some(t) => format!("{} · {t}", crate::i18n::t("diagrams.model")),
        None => crate::i18n::t("diagrams.model"),
    };
    b.text(rect.x + 38., rect.y + 6., w - 48., title, 12., Weight::Bold, false, ink(Ink::Fg), Align::Left);
    if let Some(task) = &v.model.task {
        b.text(rect.x + 38., rect.y + 21., w - 48., truncate(task, 10.5, false, false, w - 48.), 10.5, Weight::Normal, false, ink(Ink::Fg3), Align::Left);
    }
    b.seg((rect.x, rect.y + 36.), (rect.right(), rect.y + 36.), line(ink(Ink::Line), 1.));
    let mut ry = rect.y + 42.;
    for (k, val) in rows {
        b.text(rect.x + 10., ry, 120., k, 11., Weight::Normal, false, ink(Ink::Fg3), Align::Left);
        let p = if val == unknown { ink(Ink::Fg3) } else { ink(Ink::Fg) };
        b.text(rect.x + 130., ry, w - 140., truncate(&val, 10.5, true, false, w - 140.), 10.5, Weight::Normal, true, p, Align::Right);
        ry += 18.;
    }
    if v.mismatch {
        b.text(rect.x + 10., ry + 4., w - 20., crate::i18n::t("diagrams.mismatch"), 10.5, Weight::Normal, false, ink(Ink::Warn), Align::Left);
    }
    rect
}
