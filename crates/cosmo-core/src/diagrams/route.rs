//! Edge routing. Every edge leaves its source through the side facing the
//! target (or its pin), ends that share a side are spread along it, the
//! path is orthogonal and goes around the boxes in its way (A* over the
//! lines the boxes' margins span, with a cost per bend), parallel segments
//! get their own lanes, and labels take the first spot along the path that
//! hits no other label and no box. Pure geometry.

use super::hw::{PIN_STUB, Side};
use super::layout::Rect;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

pub type P = (f32, f32);

pub const LABEL_MAX_W: f32 = 168.;
const LABEL_LINE_H: f32 = 15.;
const LABEL_CHAR_W: f32 = 6.1;
const LABEL_PAD_X: f32 = 10.;
const PORT_GAP: f32 = 16.;
const STUB: f32 = 16.;
const MARGIN: f32 = 10.;
const BEND: f32 = 28.;
const LANE: f32 = 7.;
const SPOTS: [f32; 7] = [0.5, 0.38, 0.62, 0.28, 0.72, 0.18, 0.82];

/// Rough size of a label chip (11 px, wraps at LABEL_MAX_W).
pub fn label_size(text: &str) -> (f32, f32) {
    let raw = text.chars().count() as f32 * LABEL_CHAR_W + LABEL_PAD_X;
    let lines = (raw / LABEL_MAX_W).ceil().max(1.);
    (raw.min(LABEL_MAX_W), lines * LABEL_LINE_H + 2.)
}

/// Lines of a label as drawn.
pub fn label_lines(text: &str) -> Vec<String> {
    super::text::wrap(text, 10.5, false, false, LABEL_MAX_W - LABEL_PAD_X, 3)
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
    // labels
    let boxes: Vec<Rect> = nodes.iter().filter(|(_, _, f)| !f).map(|(_, r, _)| *r).collect();
    let mut order: Vec<usize> = (0..specs.len()).filter(|&i| specs[i].label.as_ref().is_some_and(|l| !l.is_empty())).collect();
    let sizes: Vec<(f32, f32)> = specs.iter().map(|s| s.label.as_deref().map(label_size).unwrap_or((0., 0.))).collect();
    order.sort_by(|&a, &b| (sizes[b].0 * sizes[b].1).partial_cmp(&(sizes[a].0 * sizes[a].1)).unwrap_or(Ordering::Equal));
    let mut taken: Vec<Rect> = vec![];
    for i in order {
        let r = &mut routes[i];
        if r.pts.len() < 2 {
            continue;
        }
        let size = sizes[i];
        let path = if r.curve { sample_cubic(&r.pts, 24) } else { r.pts.clone() };
        let mut best: Option<(f32, P, Rect)> = None;
        for t in SPOTS {
            let c = point_at(&path, t);
            let rect = Rect { x: c.0 - size.0 / 2. - 2., y: c.1 - size.1 / 2. - 2., w: size.0 + 4., h: size.1 + 4. };
            let score: f32 = taken.iter().map(|o| 3. * overlap(&rect, o)).sum::<f32>() + boxes.iter().map(|o| overlap(&rect, o)).sum::<f32>();
            if best.as_ref().is_none_or(|b| score < b.0) {
                best = Some((score, c, rect));
            }
            if score == 0. {
                break;
            }
        }
        if let Some((_, c, rect)) = best {
            taken.push(rect);
            r.label_at = Some(c);
            r.label_size = size;
            r.label = specs[i].label.clone();
        }
    }
    routes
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
    if obs.len() > 120 {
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
    if nx * ny > 40_000 {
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
}
