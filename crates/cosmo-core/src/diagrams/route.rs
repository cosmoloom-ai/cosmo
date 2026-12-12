//! Edge routing. Every edge leaves its source through the side facing the
//! target (or its pin), ends that share a side are spread along it, the
//! path is orthogonal and goes around the boxes in its way (A* over the
//! lines the boxes' margins span, with a cost per bend), parallel segments
//! get their own lanes, and labels take the spot along the path (on a
//! segment, slid along it or beside it) that covers no box, no other label
//! and as few other edges as possible. Pure geometry.

use super::hw::{PIN_STUB, Side};
use super::layout::Rect;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

pub type P = (f32, f32);

pub const LABEL_MAX_W: f32 = 168.;
const LABEL_LINE_H: f32 = 15.;
const LABEL_PAD_X: f32 = 10.;
pub const LABEL_FONT: f32 = 11.;
const PORT_GAP: f32 = 16.;
const STUB: f32 = 16.;
const MARGIN: f32 = 10.;
const BEND: f32 = 28.;
const LANE: f32 = 10.;
/// Room kept between a label and a box.
const LABEL_CLEAR: f32 = 4.;

/// Size of a label chip as drawn (11 px text, wrapped at LABEL_MAX_W, at most three lines).
pub fn label_size(text: &str) -> (f32, f32) {
    let lines = label_lines(text);
    let w = lines.iter().map(|l| super::text::width(l, LABEL_FONT, false, true)).fold(0., f32::max) + LABEL_PAD_X;
    (w.min(LABEL_MAX_W), lines.len().max(1) as f32 * LABEL_LINE_H + 2.)
}

/// Lines of a label as drawn.
pub fn label_lines(text: &str) -> Vec<String> {
    super::text::wrap(text, LABEL_FONT, false, false, LABEL_MAX_W - LABEL_PAD_X, 3)
}

/// The outline a box is drawn with, for the point where an edge meets it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Outline {
    Rect,
    Diamond,
    Ellipse,
    /// A rectangle with fully rounded ends (radius h / 2).
    Pill,
    /// Left and right sides pointed, `inset` deep.
    Hexagon(f32),
}

/// What the router needs to know about one edge.
#[derive(Clone, Debug, Default)]
pub struct EdgeSpec {
    pub source: String,
    pub target: String,
    /// Ends fixed to a pin: side and point (absolute).
    pub src_pin: Option<(Side, P)>,
    pub tgt_pin: Option<(Side, P)>,
    /// A curve beside the boxes (a model's skip / attention link), bulging to this side.
    pub curve: Option<Side>,
    pub label: Option<String>,
    /// Leave through the bottom whenever the target is lower (a model's main path).
    pub downward: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Route {
    /// Polyline, or for a curve the cubic Bézier [p0, c1, c2, p3].
    pub pts: Vec<P>,
    pub curve: bool,
    pub label: Option<String>,
    /// Centre and size of the label chip.
    pub label_at: Option<P>,
    pub label_size: (f32, f32),
    pub src_side: Option<Side>,
    pub tgt_side: Option<Side>,
}

impl Route {
    /// Direction of the path where it meets an end (`at_target` or the source), pointing into the end.
    pub fn end_dir(&self, at_target: bool) -> P {
        let n = self.pts.len();
        if n < 2 {
            return (1., 0.);
        }
        let (a, b) = if at_target { (self.pts[n - 2], self.pts[n - 1]) } else { (self.pts[1], self.pts[0]) };
        let (dx, dy) = (b.0 - a.0, b.1 - a.1);
        let l = (dx * dx + dy * dy).sqrt().max(0.001);
        (dx / l, dy / l)
    }

    /// Distance from `p` to the path (curves sampled).
    pub fn distance(&self, p: P) -> f32 {
        let pts = if self.curve { sample_cubic(&self.pts, 24) } else { self.pts.clone() };
        pts.windows(2).map(|w| seg_dist(p, w[0], w[1])).fold(f32::MAX, f32::min)
    }
}

pub fn sample_cubic(c: &[P], n: usize) -> Vec<P> {
    if c.len() < 4 {
        return c.to_vec();
    }
    (0..=n)
        .map(|i| {
            let t = i as f32 / n as f32;
            let u = 1. - t;
            let (a, b, cc, d) = (u * u * u, 3. * u * u * t, 3. * u * t * t, t * t * t);
            (a * c[0].0 + b * c[1].0 + cc * c[2].0 + d * c[3].0, a * c[0].1 + b * c[1].1 + cc * c[2].1 + d * c[3].1)
        })
        .collect()
}

fn seg_dist(p: P, a: P, b: P) -> f32 {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let l2 = dx * dx + dy * dy;
    let t = if l2 > 0. { (((p.0 - a.0) * dx + (p.1 - a.1) * dy) / l2).clamp(0., 1.) } else { 0. };
    let (x, y) = (a.0 + t * dx, a.1 + t * dy);
    ((p.0 - x).powi(2) + (p.1 - y).powi(2)).sqrt()
}

fn horizontal(s: Side) -> bool {
    matches!(s, Side::L | Side::R)
}

fn outward(s: Side) -> P {
    match s {
        Side::L => (-1., 0.),
        Side::R => (1., 0.),
        Side::T => (0., -1.),
        Side::B => (0., 1.),
    }
}

fn anchor(r: &Rect, s: Side, shift: f32) -> P {
    match s {
        Side::R => (r.right(), r.y + r.h / 2. + shift),
        Side::L => (r.x, r.y + r.h / 2. + shift),
        Side::T => (r.x + r.w / 2. + shift, r.y),
        Side::B => (r.x + r.w / 2. + shift, r.bottom()),
    }
}

/// The facing sides of two boxes.
pub fn facing(a: &Rect, b: &Rect) -> (Side, Side) {
    let (ac, bc) = (a.center(), b.center());
    let (dx, dy) = (bc.0 - ac.0, bc.1 - ac.1);
    // boxes side by side (overlapping vertically) leave sideways
    let v_overlap = a.y < b.bottom() && b.y < a.bottom();
    let h_overlap = a.x < b.right() && b.x < a.right();
    if v_overlap && !h_overlap || (!h_overlap && dx.abs() * 0.8 > dy.abs()) {
        if dx > 0. { (Side::R, Side::L) } else { (Side::L, Side::R) }
    } else if dy > 0. {
        (Side::B, Side::T)
    } else {
        (Side::T, Side::B)
    }
}

/// Route every edge. `nodes`: id, box, is a frame. `fast`: straight Z
/// shapes only (while dragging).
pub fn route_edges(nodes: &[(String, Rect, bool)], specs: &[EdgeSpec], fast: bool) -> Vec<Route> {
    let by_id: HashMap<&str, &Rect> = nodes.iter().map(|(id, r, _)| (id.as_str(), r)).collect();
    let obstacles: Vec<Rect> = nodes.iter().filter(|(_, _, frame)| !frame).map(|(_, r, _)| r.inflate(MARGIN)).collect();
    // sides
    let mut sides: Vec<Option<(Side, Side)>> = vec![None; specs.len()];
    for (i, s) in specs.iter().enumerate() {
        let (Some(a), Some(b)) = (by_id.get(s.source.as_str()), by_id.get(s.target.as_str())) else { continue };
        if s.source == s.target {
            sides[i] = Some((Side::R, Side::R));
            continue;
        }
        if let Some(c) = s.curve {
            sides[i] = Some((c, c));
            continue;
        }
        let (mut ss, mut ts) = facing(a, b);
        if s.downward && b.y > a.y + a.h / 2. {
            (ss, ts) = (Side::B, Side::T);
        }
        sides[i] = Some((s.src_pin.map(|p| p.0).unwrap_or(ss), s.tgt_pin.map(|p| p.0).unwrap_or(ts)));
    }
    // spread the ends that share a side, ordered by where the other end is
    let mut groups: HashMap<(String, u8), Vec<(f32, usize, bool)>> = HashMap::new();
    for (i, s) in specs.iter().enumerate() {
        let Some((ss, ts)) = sides[i] else { continue };
        if s.source == s.target || s.curve.is_some() {
            continue;
        }
        let (Some(a), Some(b)) = (by_id.get(s.source.as_str()), by_id.get(s.target.as_str())) else { continue };
        if s.src_pin.is_none() {
            let c = b.center();
            groups.entry((s.source.clone(), ss as u8)).or_default().push((if horizontal(ss) { c.1 } else { c.0 }, i, false));
        }
        if s.tgt_pin.is_none() {
            let c = a.center();
            groups.entry((s.target.clone(), ts as u8)).or_default().push((if horizontal(ts) { c.1 } else { c.0 }, i, true));
        }
    }
    let mut shift: HashMap<(usize, bool), f32> = HashMap::new();
    for ((id, side), mut ends) in groups {
        if ends.len() < 2 {
            continue;
        }
        let r = by_id[id.as_str()];
        let side_len = if side == Side::L as u8 || side == Side::R as u8 { r.h } else { r.w };
        let step = PORT_GAP.min((side_len - 16.).max(0.) / (ends.len() - 1) as f32);
        ends.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(Ordering::Equal).then(a.1.cmp(&b.1)));
        let m = ends.len() as f32;
        for (k, (_, i, tgt)) in ends.into_iter().enumerate() {
            shift.insert((i, tgt), (k as f32 - (m - 1.) / 2.) * step);
        }
    }
    let mut routes: Vec<Route> = Vec::with_capacity(specs.len());
    for (i, s) in specs.iter().enumerate() {
        let (Some(a), Some(b), Some((ss, ts))) = (by_id.get(s.source.as_str()), by_id.get(s.target.as_str()), sides[i]) else {
            routes.push(Route::default());
            continue;
        };
        if s.source == s.target {
            let (x, y) = (a.right(), a.y + a.h / 2.);
            routes.push(Route { pts: vec![(x, y - 12.), (x + 34., y - 12.), (x + 34., y + 12.), (x, y + 12.)], src_side: Some(Side::R), tgt_side: Some(Side::R), ..Default::default() });
            continue;
        }
        if let Some(c) = s.curve {
            let p0 = anchor(a, c, 0.);
            let p3 = anchor(b, c, 0.);
            let dir = if c == Side::R { 1. } else { -1. };
            let bulge = dir * ((p3.1 - p0.1).abs() * 0.3).clamp(48., 180.);
            routes.push(Route { pts: vec![p0, (p0.0 + bulge, p0.1), (p3.0 + bulge, p3.1), p3], curve: true, src_side: Some(c), tgt_side: Some(c), ..Default::default() });
            continue;
        }
        let pin_point = |p: Option<(Side, P)>| p.map(|(side, pt)| {
            let o = outward(side);
            (pt.0 + o.0 * PIN_STUB, pt.1 + o.1 * PIN_STUB)
        });
        let sp = pin_point(s.src_pin).unwrap_or_else(|| anchor(a, ss, shift.get(&(i, false)).copied().unwrap_or(0.)));
        let tp = pin_point(s.tgt_pin).unwrap_or_else(|| anchor(b, ts, shift.get(&(i, true)).copied().unwrap_or(0.)));
        let pts = if fast { simple(sp, ss, tp, ts) } else { astar(sp, ss, tp, ts, &obstacles).unwrap_or_else(|| simple(sp, ss, tp, ts)) };
        routes.push(Route { pts: simplify(pts), src_side: Some(ss), tgt_side: Some(ts), ..Default::default() });
    }
    if !fast {
        nudge(&mut routes, &obstacles);
    }
    let boxes: Vec<Rect> = nodes.iter().filter(|(_, _, f)| !f).map(|(_, r, _)| *r).collect();
    place_labels(&mut routes, specs, &boxes);
    routes
}

/// The path of a route as a polyline (curves sampled).
fn polyline(r: &Route) -> Vec<P> {
    if r.curve { sample_cubic(&r.pts, 24) } else { r.pts.clone() }
}

/// Does the segment a–b touch the inside of `r`? (Liang–Barsky clip.)
fn seg_hits(a: P, b: P, r: &Rect) -> bool {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let (mut t0, mut t1) = (0f32, 1f32);
    for (p, q) in [(-dx, a.0 - r.x), (dx, r.right() - a.0), (-dy, a.1 - r.y), (dy, r.bottom() - a.1)] {
        if p.abs() < 1e-6 {
            if q <= 0. {
                return false;
            }
        } else {
            let t = q / p;
            if p < 0. {
                t0 = t0.max(t);
            } else {
                t1 = t1.min(t);
            }
        }
    }
    t1 - t0 > 1e-4
}

/// Labels, biggest first: every spot on every segment of the path (the
/// middle, slid towards either end, and beside the line) is scored, and the
/// cheapest taken. A spot over a box is never taken while any other exists;
/// one over another label only when nothing else is free; covering other
/// edges, sitting off the line, near an end or far from the middle costs a
/// little. When the whole path is crowded the search widens around it.
fn place_labels(routes: &mut [Route], specs: &[EdgeSpec], boxes: &[Rect]) {
    let sizes: Vec<(f32, f32)> = specs.iter().map(|s| s.label.as_deref().filter(|l| !l.is_empty()).map(label_size).unwrap_or((0., 0.))).collect();
    let mut order: Vec<usize> = (0..specs.len().min(routes.len())).filter(|&i| sizes[i].0 > 0. && routes[i].pts.len() >= 2).collect();
    order.sort_by(|&a, &b| (sizes[b].0 * sizes[b].1).partial_cmp(&(sizes[a].0 * sizes[a].1)).unwrap_or(Ordering::Equal).then(a.cmp(&b)));
    let paths: Vec<Vec<P>> = routes.iter().map(polyline).collect();
    let mut segs: Vec<(usize, P, P)> = vec![];
    for (ri, p) in paths.iter().enumerate() {
        for w in p.windows(2) {
            segs.push((ri, w[0], w[1]));
        }
    }
    let count_edges = segs.len() <= 6000;
    let mut taken: Vec<Rect> = vec![];
    for i in order {
        let size = sizes[i];
        let path = &paths[i];
        let bb = path.iter().fold(Rect { x: path[0].0, y: path[0].1, w: 0., h: 0. }, |acc, p| acc.union(&Rect { x: p.0, y: p.1, w: 0., h: 0. })).inflate(size.0.max(size.1) + 200.);
        let near_boxes: Vec<Rect> = boxes.iter().filter(|r| r.intersects(&bb)).map(|r| r.inflate(LABEL_CLEAR)).collect();
        let near_labels: Vec<Rect> = taken.iter().filter(|r| r.intersects(&bb)).copied().collect();
        let near_segs: Vec<(P, P)> = if count_edges {
            segs.iter().filter(|(ri, a, b)| *ri != i && seg_hits(*a, *b, &bb)).map(|(_, a, b)| (*a, *b)).collect()
        } else {
            vec![]
        };
        let lens: Vec<f32> = path.windows(2).map(|w| dist(w[0], w[1])).collect();
        let total: f32 = lens.iter().sum();
        let rect_at = |c: P| Rect { x: c.0 - size.0 / 2., y: c.1 - size.1 / 2., w: size.0, h: size.1 };
        let cost = |c: P, along: f32, off: f32| -> f32 {
            let rect = rect_at(c);
            let mut k = 0.;
            let on_box: f32 = near_boxes.iter().map(|o| overlap(&rect, o)).sum();
            if on_box > 0. {
                k += 1e6 + on_box;
            }
            let on_label: f32 = near_labels.iter().map(|o| overlap(&rect.inflate(2.), o)).sum();
            if on_label > 0. {
                k += 1e4 + on_label;
            }
            k += 60. * near_segs.iter().filter(|(a, b)| seg_hits(*a, *b, &rect)).count() as f32;
            // the arrow head and the start stay visible
            let half_along = size.0.max(size.1) / 2.;
            let to_end = along.min(total - along);
            if to_end < half_along + 14. {
                k += 300.;
            }
            k + (along - total / 2.).abs() * 0.25 + off.abs() * 0.8
        };
        let mut best: Option<(f32, P)> = None;
        let mut start = 0.;
        for (si, w) in path.windows(2).enumerate() {
            let len = lens[si];
            if len < 1. {
                start += len;
                continue;
            }
            let (ux, uy) = ((w[1].0 - w[0].0) / len, (w[1].1 - w[0].1) / len);
            let horiz = ux.abs() >= uy.abs();
            // along the segment: its middle, then every 12 px either way
            let mut ts: Vec<f32> = vec![len / 2.];
            let mut d = 12.;
            while d < len / 2. {
                ts.push(len / 2. - d);
                ts.push(len / 2. + d);
                d += 12.;
            }
            // beside the line: just clear of it either way
            let side = if horiz { size.1 / 2. + 3. } else { size.0 / 2. + 4. };
            for t in ts {
                let p = (w[0].0 + ux * t, w[0].1 + uy * t);
                let along = start + t;
                // a label on a segment too short for it covers the bends
                let short = if (if horiz { size.0 } else { size.1 }) + 8. > len { 40. } else { 0. };
                keep(&mut best, p, cost(p, along, 0.) + short);
                for s in [-side, side] {
                    let q = (p.0 - uy * s, p.1 + ux * s);
                    keep(&mut best, q, cost(q, along, s) + 30.);
                }
            }
            start += len;
        }
        // crowded: widen the search around the path's middle and its segments' middles
        if best.is_none_or(|b| b.0 >= 1e4) {
            let mut seeds = vec![(point_at(path, 0.5), total / 2.)];
            let mut acc = 0.;
            for (si, w) in path.windows(2).enumerate() {
                seeds.push((((w[0].0 + w[1].0) / 2., (w[0].1 + w[1].1) / 2.), acc + lens[si] / 2.));
                acc += lens[si];
            }
            for ring in 1..=12 {
                let rad = ring as f32 * 14.;
                for (seed, along) in &seeds {
                    for a in 0..16 {
                        let ang = a as f32 * std::f32::consts::PI / 8.;
                        let q = (seed.0 + rad * ang.cos(), seed.1 + rad * ang.sin());
                        keep(&mut best, q, cost(q, *along, rad) + 40.);
                    }
                }
                if best.is_some_and(|b| b.0 < 1e4) {
                    break;
                }
            }
        }
        if let Some((_, c)) = best {
            taken.push(rect_at(c));
            let r = &mut routes[i];
            r.label_at = Some(c);
            r.label_size = size;
            r.label = specs[i].label.clone();
        }
    }
}

/// Ends that meet a box (not a pin) moved from its bounding box onto its
/// outline, so arrow heads touch the drawn border of diamonds, ellipses,
/// pills and hexagons instead of floating beside them.
pub fn attach_to_outlines(routes: &mut [Route], specs: &[EdgeSpec], outline: &dyn Fn(&str) -> Option<(Rect, Outline)>) {
    for (r, s) in routes.iter_mut().zip(specs) {
        if r.curve || r.pts.len() < 2 || s.source == s.target {
            continue;
        }
        let n = r.pts.len();
        if s.src_pin.is_none()
            && let (Some(side), Some((b, o))) = (r.src_side, outline(&s.source))
        {
            r.pts[0] = on_outline(r.pts[0], side, &b, o);
        }
        if s.tgt_pin.is_none()
            && let (Some(side), Some((b, o))) = (r.tgt_side, outline(&s.target))
        {
            r.pts[n - 1] = on_outline(r.pts[n - 1], side, &b, o);
        }
    }
}

/// Where a line that meets side `side` of box `b` at `p` (on the box edge,
/// running straight in) first touches the outline.
pub fn on_outline(p: P, side: Side, b: &Rect, o: Outline) -> P {
    let (cx, cy) = b.center();
    let (hw, hh) = (b.w / 2., b.h / 2.);
    if hw <= 0. || hh <= 0. {
        return p;
    }
    // depth inside the box edge, measured from the side along its normal
    let depth = match (o, horizontal(side)) {
        (Outline::Rect, _) => 0.,
        (Outline::Diamond, true) => ((p.1 - cy).abs() / hh).min(1.) * hw,
        (Outline::Diamond, false) => ((p.0 - cx).abs() / hw).min(1.) * hh,
        (Outline::Ellipse, true) => hw * (1. - (1. - ((p.1 - cy) / hh).powi(2)).max(0.).sqrt()),
        (Outline::Ellipse, false) => hh * (1. - (1. - ((p.0 - cx) / hw).powi(2)).max(0.).sqrt()),
        (Outline::Pill, h) => {
            let rad = hh.min(hw);
            if h {
                rad - (rad * rad - (p.1 - cy).powi(2)).max(0.).sqrt()
            } else {
                // along the top or bottom only the rounded ends curve away
                let from_end = (hw - (p.0 - cx).abs()).max(0.);
                if from_end >= rad { 0. } else { rad - (rad * rad - (rad - from_end).powi(2)).max(0.).sqrt() }
            }
        }
        (Outline::Hexagon(inset), true) => inset * ((p.1 - cy).abs() / hh).min(1.),
        (Outline::Hexagon(inset), false) => {
            let from_end = (hw - (p.0 - cx).abs()).max(0.);
            if from_end >= inset { 0. } else { hh * (1. - from_end / inset.max(0.01)) }
        }
    };
    let o = outward(side);
    (p.0 - o.0 * depth, p.1 - o.1 * depth)
}

fn keep(best: &mut Option<(f32, P)>, c: P, k: f32) {
    if best.is_none_or(|b| k < b.0) {
        *best = Some((k, c));
    }
}

fn dist(a: P, b: P) -> f32 {
    ((b.0 - a.0).powi(2) + (b.1 - a.1).powi(2)).sqrt()
}

fn overlap(a: &Rect, b: &Rect) -> f32 {
    (a.right().min(b.right()) - a.x.max(b.x)).max(0.) * (a.bottom().min(b.bottom()) - a.y.max(b.y)).max(0.)
}

/// Point at fraction `t` of a polyline's length.
pub fn point_at(pts: &[P], t: f32) -> P {
    let lens: Vec<f32> = pts.windows(2).map(|w| ((w[1].0 - w[0].0).powi(2) + (w[1].1 - w[0].1).powi(2)).sqrt()).collect();
    let total: f32 = lens.iter().sum();
    if total <= 0. {
        return pts.first().copied().unwrap_or_default();
    }
    let mut rest = t.clamp(0., 1.) * total;
    for (i, l) in lens.iter().enumerate() {
        if rest <= *l || i == lens.len() - 1 {
            let f = if *l > 0. { (rest / l).min(1.) } else { 0. };
            return (pts[i].0 + (pts[i + 1].0 - pts[i].0) * f, pts[i].1 + (pts[i + 1].1 - pts[i].1) * f);
        }
        rest -= l;
    }
    *pts.last().unwrap_or(&(0., 0.))
}

/// The Z / L / U shape between two sides (no obstacle check).
fn simple(s: P, ss: Side, t: P, ts: Side) -> Vec<P> {
    let o1 = outward(ss);
    let o2 = outward(ts);
    let s1 = (s.0 + o1.0 * STUB, s.1 + o1.1 * STUB);
    let t1 = (t.0 + o2.0 * STUB, t.1 + o2.1 * STUB);
    let mut pts = vec![s, s1];
    if horizontal(ss) && horizontal(ts) {
        let mx = if (ss == Side::R && ts == Side::L && t.0 > s.0) || (ss == Side::L && ts == Side::R && t.0 < s.0) { (s.0 + t.0) / 2. } else if ss == Side::R { s1.0.max(t1.0) } else { s1.0.min(t1.0) };
        pts.push((mx, s1.1));
        pts.push((mx, t1.1));
    } else if !horizontal(ss) && !horizontal(ts) {
        let my = if (ss == Side::B && ts == Side::T && t.1 > s.1) || (ss == Side::T && ts == Side::B && t.1 < s.1) { (s.1 + t.1) / 2. } else if ss == Side::B { s1.1.max(t1.1) } else { s1.1.min(t1.1) };
        pts.push((s1.0, my));
        pts.push((t1.0, my));
    } else if horizontal(ss) {
        pts.push((t1.0, s1.1));
    } else {
        pts.push((s1.0, t1.1));
    }
    pts.push(t1);
    pts.push(t);
    pts
}

/// Drops repeated and collinear points.
fn simplify(pts: Vec<P>) -> Vec<P> {
    let mut out: Vec<P> = vec![];
    for p in pts {
        if out.last().is_some_and(|q| (q.0 - p.0).abs() < 0.01 && (q.1 - p.1).abs() < 0.01) {
            continue;
        }
        if out.len() >= 2 {
            let (a, b) = (out[out.len() - 2], out[out.len() - 1]);
            let col = ((a.0 - b.0).abs() < 0.01 && (b.0 - p.0).abs() < 0.01) || ((a.1 - b.1).abs() < 0.01 && (b.1 - p.1).abs() < 0.01);
            if col {
                out.pop();
            }
        }
        out.push(p);
    }
    out
}

fn blocked(a: P, b: P, obs: &[Rect]) -> bool {
    obs.iter().any(|r| {
        if (a.1 - b.1).abs() < 0.01 {
            let y = a.1;
            y > r.y + 0.01 && y < r.bottom() - 0.01 && a.0.max(b.0) > r.x + 0.01 && a.0.min(b.0) < r.right() - 0.01
        } else {
            let x = a.0;
            x > r.x + 0.01 && x < r.right() - 0.01 && a.1.max(b.1) > r.y + 0.01 && a.1.min(b.1) < r.bottom() - 0.01
        }
    })
}

#[derive(PartialEq)]
struct St {
    cost: f32,
    est: f32,
    i: usize,
    j: usize,
    dir: u8,
}
impl Eq for St {}
impl Ord for St {
    fn cmp(&self, o: &Self) -> Ordering {
        o.est.partial_cmp(&self.est).unwrap_or(Ordering::Equal)
    }
}
impl PartialOrd for St {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}

/// Orthogonal shortest path with bend costs around the obstacles.
fn astar(s: P, ss: Side, t: P, ts: Side, all: &[Rect]) -> Option<Vec<P>> {
    let o1 = outward(ss);
    let o2 = outward(ts);
    let s1 = (s.0 + o1.0 * STUB, s.1 + o1.1 * STUB);
    let t1 = (t.0 + o2.0 * STUB, t.1 + o2.1 * STUB);
    // the region the path may use: the two ends, and every box near them
    let mut region = Rect { x: s1.0.min(t1.0) - 160., y: s1.1.min(t1.1) - 160., w: (s1.0 - t1.0).abs() + 320., h: (s1.1 - t1.1).abs() + 320. };
    let mut obs: Vec<Rect> = vec![];
    for _ in 0..3 {
        obs = all.iter().filter(|r| r.intersects(&region)).copied().collect();
        let grown = obs.iter().fold(region, |acc, r| acc.union(&r.inflate(30.)));
        if grown == region {
            break;
        }
        region = grown;
    }
    // ends inside an obstacle's margin (boxes very close together): that obstacle does not count
    obs.retain(|r| !(r.contains(s1.0, s1.1) && !(s1.0 == r.x || s1.0 == r.right() || s1.1 == r.y || s1.1 == r.bottom())) && !r.contains(t1.0, t1.1));
    if obs.len() > 200 {
        return None;
    }
    let mut xs: Vec<f32> = vec![s1.0, t1.0, (s1.0 + t1.0) / 2.];
    let mut ys: Vec<f32> = vec![s1.1, t1.1, (s1.1 + t1.1) / 2.];
    for r in &obs {
        xs.extend([r.x, r.right()]);
        ys.extend([r.y, r.bottom()]);
    }
    xs.push(region.x);
    xs.push(region.right());
    ys.push(region.y);
    ys.push(region.bottom());
    let dedup = |v: &mut Vec<f32>| {
        v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
        v.dedup_by(|a, b| (*a - *b).abs() < 0.5);
    };
    dedup(&mut xs);
    dedup(&mut ys);
    // midlines between neighbouring coordinates give channels between boxes
    let mids = |v: &Vec<f32>| -> Vec<f32> { v.windows(2).filter(|w| w[1] - w[0] > 24.).map(|w| (w[0] + w[1]) / 2.).collect() };
    let (mx, my) = (mids(&xs), mids(&ys));
    xs.extend(mx);
    ys.extend(my);
    dedup(&mut xs);
    dedup(&mut ys);
    let find = |v: &[f32], x: f32| v.iter().position(|a| (a - x).abs() < 0.5);
    let (si, sj, ti, tj) = (find(&xs, s1.0)?, find(&ys, s1.1)?, find(&xs, t1.0)?, find(&ys, t1.1)?);
    let (nx, ny) = (xs.len(), ys.len());
    if nx * ny > 90_000 {
        return None;
    }
    let inside = |p: P| obs.iter().any(|r| p.0 > r.x + 0.01 && p.0 < r.right() - 0.01 && p.1 > r.y + 0.01 && p.1 < r.bottom() - 0.01);
    let dir_of = |s: Side| match s {
        Side::R => 0u8,
        Side::B => 1,
        Side::L => 2,
        Side::T => 3,
    };
    let start_dir = dir_of(ss);
    // arriving at t1 we must move against the target side's outward direction
    let end_dir = (dir_of(ts) + 2) % 4;
    let idx = |i: usize, j: usize, d: u8| (i * ny + j) * 4 + d as usize;
    let mut best = vec![f32::INFINITY; nx * ny * 4];
    let mut prev: Vec<u32> = vec![u32::MAX; nx * ny * 4];
    let h = |i: usize, j: usize| (xs[i] - t1.0).abs() + (ys[j] - t1.1).abs();
    let mut heap = BinaryHeap::new();
    best[idx(si, sj, start_dir)] = 0.;
    heap.push(St { cost: 0., est: h(si, sj), i: si, j: sj, dir: start_dir });
    let mut found: Option<(usize, usize, u8)> = None;
    let mut pops = 0;
    while let Some(St { cost, i, j, dir, .. }) = heap.pop() {
        pops += 1;
        if pops > 200_000 {
            return None;
        }
        if cost > best[idx(i, j, dir)] {
            continue;
        }
        if i == ti && j == tj {
            found = Some((i, j, dir));
            break;
        }
        for nd in 0..4u8 {
            if nd == (dir + 2) % 4 {
                continue; // no reversing
            }
            let (ni, nj) = match nd {
                0 if i + 1 < nx => (i + 1, j),
                1 if j + 1 < ny => (i, j + 1),
                2 if i > 0 => (i - 1, j),
                3 if j > 0 => (i, j - 1),
                _ => continue,
            };
            let a = (xs[i], ys[j]);
            let b = (xs[ni], ys[nj]);
            if blocked(a, b, &obs) || (inside(b) && !(ni == ti && nj == tj)) {
                continue;
            }
            let mut c = cost + (b.0 - a.0).abs() + (b.1 - a.1).abs() + if nd != dir { BEND } else { 0. };
            if ni == ti && nj == tj && nd != end_dir {
                c += BEND;
            }
            let k = idx(ni, nj, nd);
            if c < best[k] {
                best[k] = c;
                prev[k] = idx(i, j, dir) as u32;
                heap.push(St { cost: c, est: c + h(ni, nj), i: ni, j: nj, dir: nd });
            }
        }
    }
    let (fi, fj, fd) = found?;
    let mut path = vec![];
    let mut k = idx(fi, fj, fd);
    let mut guard = 0;
    loop {
        let cell = k / 4;
        path.push((xs[cell / ny], ys[cell % ny]));
        if prev[k] == u32::MAX || guard > 100_000 {
            break;
        }
        k = prev[k] as usize;
        guard += 1;
    }
    path.reverse();
    let mut pts = vec![s];
    pts.extend(path);
    pts.push(t);
    Some(pts)
}

/// Parallel segments of different edges on one line get their own lanes.
fn nudge(routes: &mut [Route], obs: &[Rect]) {
    // (route, segment index, horizontal, coordinate, from, to)
    let mut segs: Vec<(usize, usize, bool, f32, f32, f32)> = vec![];
    for (ri, r) in routes.iter().enumerate() {
        if r.curve || r.pts.len() < 4 {
            continue;
        }
        for si in 1..r.pts.len() - 2 {
            let (a, b) = (r.pts[si], r.pts[si + 1]);
            if (a.1 - b.1).abs() < 0.01 {
                segs.push((ri, si, true, a.1, a.0.min(b.0), a.0.max(b.0)));
            } else if (a.0 - b.0).abs() < 0.01 {
                segs.push((ri, si, false, a.0, a.1.min(b.1), a.1.max(b.1)));
            }
        }
    }
    if segs.len() > 3000 {
        return;
    }
    let mut done = vec![false; segs.len()];
    for i in 0..segs.len() {
        if done[i] {
            continue;
        }
        let mut group = vec![i];
        for j in i + 1..segs.len() {
            let (a, b) = (&segs[i], &segs[j]);
            if !done[j] && a.0 != b.0 && a.2 == b.2 && (a.3 - b.3).abs() < 1. && a.4.max(b.4) < a.5.min(b.5) - 4. {
                group.push(j);
            }
        }
        if group.len() < 2 {
            continue;
        }
        let m = group.len() as f32;
        for (k, &g) in group.iter().enumerate() {
            done[g] = true;
            let off = (k as f32 - (m - 1.) / 2.) * LANE;
            let (ri, si, hor, coord, _, _) = segs[g];
            let r = &mut routes[ri];
            let (mut a, mut b) = (r.pts[si], r.pts[si + 1]);
            if hor {
                a.1 = coord + off;
                b.1 = coord + off;
            } else {
                a.0 = coord + off;
                b.0 = coord + off;
            }
            if !blocked(a, b, obs) {
                r.pts[si] = a;
                r.pts[si + 1] = b;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_go_around_boxes() {
        let nodes = vec![
            ("a".to_string(), Rect { x: 0., y: 0., w: 100., h: 50. }, false),
            ("wall".to_string(), Rect { x: 200., y: -40., w: 100., h: 130. }, false),
            ("b".to_string(), Rect { x: 400., y: 0., w: 100., h: 50. }, false),
        ];
        let spec = EdgeSpec { source: "a".into(), target: "b".into(), label: Some("calls".into()), ..Default::default() };
        let r = &route_edges(&nodes, &[spec], false)[0];
        let wall = nodes[1].1;
        for w in r.pts.windows(2) {
            assert!(!blocked(w[0], w[1], &[wall]), "segment {:?} crosses the wall", w);
        }
        assert!(r.label_at.is_some());
        // orthogonal
        for w in r.pts.windows(2) {
            assert!((w[0].0 - w[1].0).abs() < 0.01 || (w[0].1 - w[1].1).abs() < 0.01);
        }
    }

    use crate::diagrams::{Diagram, layout, scene};

    fn fixture(name: &str) -> Diagram {
        let text = match name {
            "ux-flow" => include_str!("testdata/ux-flow.json"),
            "containers" => include_str!("testdata/containers.json"),
            _ => include_str!("testdata/data-flow-placed.json"),
        };
        serde_json::from_str(text).expect("fixture parses")
    }

    fn label_rect(r: &Route) -> Option<Rect> {
        r.label_at.map(|c| Rect { x: c.0 - r.label_size.0 / 2., y: c.1 - r.label_size.1 / 2., w: r.label_size.0, h: r.label_size.1 })
    }

    /// Everything that makes a drawing hard to follow, as readable lines.
    fn readability_problems(d: &Diagram) -> Vec<String> {
        let none = |_: &crate::diagrams::Node| None;
        let sc = scene::build(d, &scene::Opts { fast: false, pack_icon: &none });
        let boxes: Vec<(&str, Rect)> = sc.boxes.iter().filter(|b| !b.2).map(|b| (b.0.as_str(), b.1)).collect();
        let mut out = vec![];
        let mut labels: Vec<(&str, Rect)> = vec![];
        for (i, r) in sc.routes.iter().enumerate() {
            let e = &d.edges[i];
            if e.label.is_some() && r.label_at.is_none() {
                out.push(format!("label of {} not placed", e.id));
            }
            if let Some(lr) = label_rect(r) {
                for (id, b) in &boxes {
                    if lr.intersects(b) {
                        out.push(format!("label of {} over box {id}", e.id));
                    }
                }
                for (other, o) in &labels {
                    if lr.intersects(o) {
                        out.push(format!("label of {} over label of {other}", e.id));
                    }
                }
                labels.push((e.id.as_str(), lr));
            }
            if r.curve {
                continue;
            }
            for w in r.pts.windows(2) {
                for (id, b) in &boxes {
                    if *id != e.source && *id != e.target && blocked(w[0], w[1], &[*b]) {
                        out.push(format!("edge {} through box {id}", e.id));
                    }
                }
            }
            // the ends sit on the border of their boxes, not inside them or short of them
            for (end, id) in [(r.pts[0], &e.source), (r.pts[r.pts.len() - 1], &e.target)] {
                let Some(b) = sc.box_of(id) else { continue };
                if !b.inflate(0.5).contains(end.0, end.1) || b.inflate(-0.5).contains(end.0, end.1) && scene::outline(d.node(id).expect("node")) == Outline::Rect {
                    out.push(format!("edge {} ends off the border of {id}", e.id));
                }
            }
        }
        out
    }

    #[test]
    fn laid_out_flows_and_architectures_read_cleanly() {
        for name in ["ux-flow", "containers", "data-flow-placed"] {
            let d = layout::arrange_all(&fixture(name));
            let problems = readability_problems(&d);
            assert!(problems.is_empty(), "{name} (arranged): {problems:#?}");
        }
    }

    #[test]
    fn a_hand_placed_drawing_keeps_labels_off_boxes_and_edges_around_them() {
        let (d, mode) = layout::arrange_for_view(&fixture("data-flow-placed"));
        assert_eq!(mode, layout::ArrangeMode::None, "the saved positions are kept");
        let problems = readability_problems(&d);
        assert!(problems.is_empty(), "{problems:#?}");
    }

    #[test]
    fn labels_leave_a_crowded_segment_instead_of_covering_a_box() {
        // the only straight run passes right beside a box: the label goes elsewhere
        let nodes = vec![
            ("a".to_string(), Rect { x: 0., y: 0., w: 120., h: 60. }, false),
            ("b".to_string(), Rect { x: 0., y: 200., w: 120., h: 60. }, false),
            ("c".to_string(), Rect { x: 64., y: 100., w: 140., h: 50. }, false),
        ];
        let spec = EdgeSpec { source: "a".into(), target: "b".into(), label: Some("a fairly long label text".into()), ..Default::default() };
        let r = &route_edges(&nodes, &[spec], false)[0];
        let lr = label_rect(r).expect("placed");
        for (id, b, _) in &nodes {
            assert!(!lr.intersects(b), "label over {id}: {lr:?}");
        }
    }

    #[test]
    fn parallel_edges_between_one_pair_are_spread() {
        let nodes = vec![("a".to_string(), Rect { x: 0., y: 0., w: 120., h: 60. }, false), ("b".to_string(), Rect { x: 0., y: 200., w: 120., h: 60. }, false)];
        let spec = |l: &str| EdgeSpec { source: "a".into(), target: "b".into(), label: Some(l.into()), ..Default::default() };
        let rs = route_edges(&nodes, &[spec("one"), spec("two"), spec("three")], false);
        let xs: Vec<f32> = rs.iter().map(|r| r.pts[0].0).collect();
        for i in 0..xs.len() {
            for j in i + 1..xs.len() {
                assert!((xs[i] - xs[j]).abs() >= 8., "ends too close: {xs:?}");
            }
        }
        let rects: Vec<Rect> = rs.iter().filter_map(label_rect).collect();
        assert_eq!(rects.len(), 3);
        for i in 0..rects.len() {
            for j in i + 1..rects.len() {
                assert!(!rects[i].intersects(&rects[j]), "labels overlap");
            }
        }
    }

    #[test]
    fn ends_meet_the_drawn_outline() {
        let b = Rect { x: 0., y: 0., w: 200., h: 100. };
        // straight down onto a diamond's top, 50 px right of its tip: half way down its edge
        let p = on_outline((150., 0.), Side::T, &b, Outline::Diamond);
        assert!((p.1 - 25.).abs() < 0.01, "{p:?}");
        // the tip itself
        assert_eq!(on_outline((100., 0.), Side::T, &b, Outline::Diamond), (100., 0.));
        // an ellipse's side at its middle, and a rectangle anywhere
        assert_eq!(on_outline((0., 50.), Side::L, &b, Outline::Ellipse), (0., 50.));
        assert_eq!(on_outline((30., 100.), Side::B, &b, Outline::Rect), (30., 100.));
        // a pill's rounded end
        let p = on_outline((200., 20.), Side::R, &b, Outline::Pill);
        assert!(p.0 < 200. && p.0 > 150., "{p:?}");
    }
}

