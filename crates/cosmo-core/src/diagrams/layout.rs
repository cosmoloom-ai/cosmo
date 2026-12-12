//! Readable diagrams without hand-placed coordinates.
//!
//! - `layered`: a Sugiyama-style layout (cycle breaking, longest-path
//!   ranks, barycentre ordering, isotonic-regression coordinates) for a set
//!   of boxes and links.
//! - Frames are laid out from the inside out: a frame's members first, then
//!   the frame as one box one level up, so a frame always holds its members
//!   and never crosses another one.
//! - `arrange_all`: the kind's direction or the other one, whichever fits a
//!   screen better; wrapped ranks for hub-and-spoke drawings; the compact,
//!   row-wrapped hardware layout for schematics and FPGA designs.
//! - `arrange_for_view`: what the editor shows for a file whose boxes
//!   overlap or whose frames do not hold their members — view only, saved
//!   when the user keeps it, edits or presses Arrange.

use super::hw::{hw_edge_text, is_interrupt_edge};
use super::route::label_size;
use super::size::{FRAME_PAD, FRAME_TOP, node_size};
use super::{Diagram, Edge, Kind, Pos, Size, is_container, parent_map};
use std::collections::{HashMap, HashSet};

// ---- the layered layout ----------------------------------------------------

/// A link between two items of one level; `label` is the room its label needs (w, h).
#[derive(Clone, Copy, Debug)]
pub struct Link {
    pub a: usize,
    pub b: usize,
    pub label: (f32, f32),
}

#[derive(Clone, Copy, Debug)]
pub struct Spacing {
    pub nodesep: f32,
    pub ranksep: f32,
}

/// Top-left positions of `sizes`, laid out in layers along the main axis
/// (down, or right when `horizontal`). Origin at (0, 0).
pub fn layered(sizes: &[Size], links: &[Link], horizontal: bool, sp: Spacing) -> Vec<(f32, f32)> {
    let n = sizes.len();
    if n == 0 {
        return vec![];
    }
    // adjacency (deduplicated, no self loops)
    let mut out: Vec<Vec<usize>> = vec![vec![]; n];
    let mut seen = HashSet::new();
    for l in links {
        if l.a != l.b && l.a < n && l.b < n && seen.insert((l.a, l.b)) {
            out[l.a].push(l.b);
        }
    }
    // 1. cycles: reverse back edges of a DFS that starts at the sources
    let mut indeg = vec![0usize; n];
    for v in 0..n {
        for &w in &out[v] {
            indeg[w] += 1;
        }
    }
    let mut dag: Vec<(usize, usize)> = vec![];
    let mut state = vec![0u8; n];
    let mut order: Vec<usize> = (0..n).filter(|&v| indeg[v] == 0).collect();
    order.extend((0..n).filter(|&v| indeg[v] != 0));
    for &start in &order {
        if state[start] != 0 {
            continue;
        }
        // iterative DFS
        let mut stack: Vec<(usize, usize)> = vec![(start, 0)];
        state[start] = 1;
        while let Some(&mut (v, ref mut i)) = stack.last_mut() {
            if *i < out[v].len() {
                let w = out[v][*i];
                *i += 1;
                match state[w] {
                    0 => {
                        dag.push((v, w));
                        state[w] = 1;
                        stack.push((w, 0));
                    }
                    1 => dag.push((w, v)), // back edge: reversed
                    _ => dag.push((v, w)),
                }
            } else {
                state[v] = 2;
                stack.pop();
            }
        }
    }
    dag.sort_unstable();
    dag.dedup();
    let mut succ: Vec<Vec<usize>> = vec![vec![]; n];
    let mut pred: Vec<Vec<usize>> = vec![vec![]; n];
    for &(a, b) in &dag {
        succ[a].push(b);
        pred[b].push(a);
    }
    // 2. ranks: longest path, then sources pulled down to their successors
    let topo = topo_order(n, &succ, &pred);
    let mut rank = vec![0usize; n];
    for &v in &topo {
        for &w in &succ[v] {
            rank[w] = rank[w].max(rank[v] + 1);
        }
    }
    for _ in 0..2 {
        for &v in topo.iter().rev() {
            if pred[v].is_empty() && !succ[v].is_empty() {
                let m = succ[v].iter().map(|&w| rank[w]).min().unwrap_or(1);
                rank[v] = m.saturating_sub(1).max(rank[v]);
            }
        }
    }
    let ranks = rank.iter().copied().max().unwrap_or(0) + 1;
    // 3. dummies on long edges
    let main = |s: &Size| if horizontal { s.w } else { s.h };
    let cross = |s: &Size| if horizontal { s.h } else { s.w };
    let mut csize: Vec<f32> = sizes.iter().map(cross).collect();
    let mut msize: Vec<f32> = sizes.iter().map(main).collect();
    let mut node_rank = rank.clone();
    let mut is_dummy = vec![false; n];
    let mut up: Vec<Vec<usize>> = vec![vec![]; n];
    let mut down: Vec<Vec<usize>> = vec![vec![]; n];
    // labels (main-axis room, cross-axis room) of the edges through each gap between ranks
    let mut in_gap: Vec<Vec<(f32, f32)>> = vec![vec![]; ranks];
    let label_of: HashMap<(usize, usize), (f32, f32)> = links.iter().map(|l| ((l.a, l.b), l.label)).chain(links.iter().map(|l| ((l.b, l.a), l.label))).collect();
    for &(a, b) in &dag {
        let (ra, rb) = (rank[a], rank[b]);
        let lab = label_of.get(&(a, b)).copied().map(|(w, h)| if horizontal { (w, h) } else { (h, w) }).unwrap_or((0., 0.));
        let gap_at = ra + (rb - ra) / 2 - if (rb - ra) % 2 == 0 && rb - ra > 1 { 1 } else { 0 };
        if gap_at < ranks {
            in_gap[gap_at].push(lab);
        }
        let mut prev = a;
        for r in ra + 1..rb {
            let id = csize.len();
            // a long edge's label sits about halfway down: room beside its neighbours
            csize.push(if r == (ra + rb) / 2 && lab.1 > 0. { lab.1.max(10.) } else { 10. });
            msize.push(0.);
            node_rank.push(r);
            is_dummy.push(true);
            up.push(vec![prev]);
            down.push(vec![]);
            down[prev].push(id);
            prev = id;
        }
        down[prev].push(b);
        up[b].push(prev);
    }
    let total = csize.len();
    let mut layers: Vec<Vec<usize>> = vec![vec![]; ranks];
    // initial order: DFS order from the sources, so connected boxes start together
    let mut visited = vec![false; total];
    let mut dfs_order = vec![];
    for &s in &order {
        let mut st = vec![s];
        while let Some(v) = st.pop() {
            if visited[v] {
                continue;
            }
            visited[v] = true;
            dfs_order.push(v);
            for &w in down[v].iter().rev() {
                st.push(w);
            }
        }
    }
    for v in 0..total {
        if !visited[v] {
            dfs_order.push(v);
        }
    }
    for v in dfs_order {
        layers[node_rank[v]].push(v);
    }
    // 4. ordering: barycentre sweeps, the order with the fewest crossings kept
    let mut pos = vec![0f32; total];
    let set_pos = |layers: &Vec<Vec<usize>>, pos: &mut Vec<f32>| {
        for l in layers {
            for (i, &v) in l.iter().enumerate() {
                pos[v] = i as f32;
            }
        }
    };
    set_pos(&layers, &mut pos);
    let mut best = layers.clone();
    let mut best_cross = crossings(&layers, &down, &pos);
    if total <= 2000 {
        for it in 0..12 {
            let downward = it % 2 == 0;
            let range: Vec<usize> = if downward { (1..ranks).collect() } else { (0..ranks.saturating_sub(1)).rev().collect() };
            for r in range {
                let nb = if downward { &up } else { &down };
                let mut keyed: Vec<(f32, f32, usize)> = layers[r]
                    .iter()
                    .map(|&v| {
                        let ps: Vec<f32> = nb[v].iter().map(|&u| pos[u]).collect();
                        let bc = if ps.is_empty() { pos[v] } else { ps.iter().sum::<f32>() / ps.len() as f32 };
                        (bc, pos[v], v)
                    })
                    .collect();
                keyed.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal).then(a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal)));
                layers[r] = keyed.into_iter().map(|k| k.2).collect();
                for (i, &v) in layers[r].iter().enumerate() {
                    pos[v] = i as f32;
                }
            }
            let c = crossings(&layers, &down, &pos);
            if c < best_cross {
                best_cross = c;
                best = layers.clone();
            }
            if best_cross == 0 {
                break;
            }
        }
    }
    let layers = best;
    // 5. cross-axis coordinates: centred packing, then pulled towards the
    // neighbours with order-preserving least squares
    let sep = |a: usize, b: usize| -> f32 {
        let s = if is_dummy[a] || is_dummy[b] { sp.nodesep * 0.35 } else { sp.nodesep };
        (csize[a] + csize[b]) / 2. + s
    };
    let mut x = vec![0f32; total];
    for l in &layers {
        let mut acc = 0.;
        for (i, &v) in l.iter().enumerate() {
            if i > 0 {
                acc += sep(l[i - 1], v);
            }
            x[v] = acc;
        }
        let mid = acc / 2.;
        for &v in l {
            x[v] -= mid;
        }
    }
    let place = |l: &Vec<usize>, desired: &[f32], x: &mut Vec<f32>| {
        if l.is_empty() {
            return;
        }
        let mut offs = vec![0f32; l.len()];
        for i in 1..l.len() {
            offs[i] = offs[i - 1] + sep(l[i - 1], l[i]);
        }
        let target: Vec<f32> = (0..l.len()).map(|i| desired[i] - offs[i]).collect();
        let y = isotonic(&target);
        for i in 0..l.len() {
            x[l[i]] = y[i] + offs[i];
        }
    };
    for it in 0..10 {
        let downward = it % 2 == 0;
        let both = it >= 8;
        let range: Vec<usize> = if downward { (0..ranks).collect() } else { (0..ranks).rev().collect() };
        for r in range {
            let l = &layers[r];
            let desired: Vec<f32> = l
                .iter()
                .map(|&v| {
                    let nbs: Vec<usize> = if both {
                        up[v].iter().chain(down[v].iter()).copied().collect()
                    } else if downward {
                        up[v].clone()
                    } else {
                        down[v].clone()
                    };
                    if nbs.is_empty() {
                        x[v]
                    } else {
                        // dummies weigh more: long edges stay straight
                        let (mut s, mut wsum) = (0., 0.);
                        for &u in &nbs {
                            let w = if is_dummy[u] && is_dummy[v] { 4. } else { 1. };
                            s += x[u] * w;
                            wsum += w;
                        }
                        s / wsum
                    }
                })
                .collect();
            place(l, &desired, &mut x);
        }
    }
    // 6. room for labels: the labels of the edges through a gap sit side by
    // side across it, in as many rows as their total width needs; the lines
    // through it get a little room each as well
    let mut label_gap = vec![0f32; ranks];
    for r in 0..ranks.saturating_sub(1) {
        let labs: Vec<(f32, f32)> = in_gap[r].iter().copied().filter(|l| l.0 > 0.).collect();
        let lines = in_gap[r].len() as f32;
        let mut need = (lines - 1.).max(0.) * 4.;
        if let Some(tallest) = labs.iter().map(|l| l.0).reduce(f32::max) {
            let span = |r: usize| -> (f32, f32) {
                layers[r].iter().filter(|&&v| !is_dummy[v]).fold((f32::MAX, f32::MIN), |acc, &v| (acc.0.min(x[v] - csize[v] / 2.), acc.1.max(x[v] + csize[v] / 2.)))
            };
            let (a, b) = (span(r), span(r + 1));
            let width = (a.1.max(b.1) - a.0.min(b.0)).max(200.);
            let total: f32 = labs.iter().map(|l| l.1 + 16.).sum();
            let rows = (total / width).ceil().clamp(1., 4.);
            need += tallest * rows;
        }
        label_gap[r] = need.min(if horizontal { 420. } else { 160. });
    }
    // 7. main axis: one band per rank
    let mut band = vec![0f32; ranks];
    for v in 0..total {
        band[node_rank[v]] = band[node_rank[v]].max(msize[v]);
    }
    let mut start = vec![0f32; ranks];
    let mut acc = 0.;
    for r in 0..ranks {
        start[r] = acc;
        acc += band[r] + sp.ranksep + label_gap[r];
    }
    let mut res = vec![(0f32, 0f32); n];
    for v in 0..n {
        let s = &sizes[v];
        let r = node_rank[v];
        let m = start[r] + (band[r] - main(s)) / 2.;
        let c = x[v] - cross(s) / 2.;
        res[v] = if horizontal { (m, c) } else { (c, m) };
    }
    let minx = res.iter().map(|p| p.0).fold(f32::MAX, f32::min);
    let miny = res.iter().map(|p| p.1).fold(f32::MAX, f32::min);
    res.iter().map(|&(a, b)| ((a - minx).round(), (b - miny).round())).collect()
}

fn topo_order(n: usize, succ: &[Vec<usize>], pred: &[Vec<usize>]) -> Vec<usize> {
    let mut indeg: Vec<usize> = (0..n).map(|v| pred[v].len()).collect();
    let mut queue: std::collections::VecDeque<usize> = (0..n).filter(|&v| indeg[v] == 0).collect();
    let mut out = vec![];
    while let Some(v) = queue.pop_front() {
        out.push(v);
        for &w in &succ[v] {
            indeg[w] -= 1;
            if indeg[w] == 0 {
                queue.push_back(w);
            }
        }
    }
    // (cycles are broken already; anything left keeps file order)
    for v in 0..n {
        if !out.contains(&v) {
            out.push(v);
        }
    }
    out
}

fn crossings(layers: &[Vec<usize>], down: &[Vec<usize>], pos: &[f32]) -> usize {
    let mut total = 0;
    for l in layers {
        let mut segs: Vec<(f32, f32)> = vec![];
        for &v in l {
            for &w in &down[v] {
                segs.push((pos[v], pos[w]));
            }
        }
        if segs.len() > 400 {
            continue;
        }
        for i in 0..segs.len() {
            for j in i + 1..segs.len() {
                if (segs[i].0 - segs[j].0) * (segs[i].1 - segs[j].1) < 0. {
                    total += 1;
                }
            }
        }
    }
    total
}

/// Least-squares non-decreasing fit (pool adjacent violators).
fn isotonic(t: &[f32]) -> Vec<f32> {
    let mut blocks: Vec<(f32, usize)> = vec![]; // (mean, count)
    for &v in t {
        blocks.push((v, 1));
        while blocks.len() >= 2 {
            let (m2, c2) = blocks[blocks.len() - 1];
            let (m1, c1) = blocks[blocks.len() - 2];
            if m1 <= m2 {
                break;
            }
            blocks.pop();
            blocks.pop();
            let c = c1 + c2;
            blocks.push(((m1 * c1 as f32 + m2 * c2 as f32) / c as f32, c));
        }
    }
    blocks.into_iter().flat_map(|(m, c)| std::iter::repeat_n(m, c)).collect()
}

// ---- frames ----------------------------------------------------------------

/// Edges that do not shape the layering of this kind.
fn ranks_by(d: &Diagram, e: &Edge) -> bool {
    match d.kind() {
        Kind::NnArchitecture => !matches!(e.edge_type.as_str(), "skip" | "attention"),
        Kind::FpgaBlock | Kind::HwSchematic => !matches!(e.edge_type.as_str(), "clock" | "reset"),
        _ => true,
    }
}

fn edge_label_text(d: &Diagram, e: &Edge) -> Option<String> {
    if d.kind().is_hardware() {
        return hw_edge_text(e);
    }
    e.label.clone().or(e.data.trigger.clone()).or(e.data.technology.clone()).filter(|s| !s.is_empty())
}

/// Every node laid out (positions written), frames fitted around their members.
pub fn layout(d: &Diagram, horizontal: bool) -> Diagram {
    let parent = parent_map(d);
    let mut children: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for n in &d.nodes {
        children.entry(parent.get(&n.id).cloned()).or_default().push(n.id.clone());
    }
    let nn = d.kind() == Kind::NnArchitecture;
    let hw = d.kind().is_hardware();
    let sp = Spacing { nodesep: if nn { 48. } else if hw { 70. } else { 64. }, ranksep: if nn { 34. } else if hw { 130. } else { 84. } };
    let edges: Vec<(String, String, (f32, f32))> = d
        .edges
        .iter()
        .filter(|e| ranks_by(d, e))
        .map(|e| {
            let lab = edge_label_text(d, e).map(|t| label_size(&t)).map(|(w, h)| (w + 12., h + 8.)).unwrap_or((0., 0.));
            (e.source.clone(), e.target.clone(), lab)
        })
        .collect();
    let mut abs: HashMap<String, (f32, f32)> = HashMap::new();
    fn level(
        d: &Diagram,
        group: Option<String>,
        children: &HashMap<Option<String>, Vec<String>>,
        parent: &HashMap<String, String>,
        edges: &[(String, String, (f32, f32))],
        horizontal: bool,
        sp: Spacing,
        rel: &mut HashMap<String, (f32, f32)>,
        depth: usize,
    ) -> Size {
        let ids = children.get(&group).cloned().unwrap_or_default();
        if ids.is_empty() || depth > 32 {
            return Size { w: 0., h: 0. };
        }
        let mut sizes = vec![];
        let mut inner: HashMap<String, HashMap<String, (f32, f32)>> = HashMap::new();
        for id in &ids {
            if children.get(&Some(id.clone())).is_some_and(|c| !c.is_empty()) {
                let mut sub = HashMap::new();
                let s = level(d, Some(id.clone()), children, parent, edges, horizontal, sp, &mut sub, depth + 1);
                inner.insert(id.clone(), sub);
                sizes.push(Size { w: s.w + 2. * FRAME_PAD, h: s.h + FRAME_TOP + FRAME_PAD });
            } else {
                sizes.push(d.node(id).map(node_size).unwrap_or(Size { w: 100., h: 60. }));
            }
        }
        let index: HashMap<&str, usize> = ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
        let under = |id: &str| -> Option<usize> {
            let mut cur = Some(id.to_string());
            let mut guard = 0;
            while let Some(c) = cur {
                if parent.get(&c).cloned() == group {
                    return index.get(c.as_str()).copied();
                }
                guard += 1;
                if guard > 64 {
                    return None;
                }
                cur = parent.get(&c).cloned();
            }
            None
        };
        let links: Vec<Link> = edges
            .iter()
            .filter_map(|(a, b, lab)| match (under(a), under(b)) {
                (Some(x), Some(y)) if x != y => Some(Link { a: x, b: y, label: *lab }),
                _ => None,
            })
            .collect();
        let pos = layered(&sizes, &links, horizontal, sp);
        let (mut w, mut h) = (0f32, 0f32);
        for (i, id) in ids.iter().enumerate() {
            let (x, y) = pos[i];
            rel.insert(id.clone(), (x, y));
            w = w.max(x + sizes[i].w);
            h = h.max(y + sizes[i].h);
            if let Some(sub) = inner.remove(id) {
                for (cid, (cx, cy)) in sub {
                    rel.insert(cid, (x + FRAME_PAD + cx, y + FRAME_TOP + cy));
                }
            }
        }
        Size { w, h }
    }
    level(d, None, &children, &parent, &edges, horizontal, sp, &mut abs, 0);
    let mut out = d.clone();
    for n in out.nodes.iter_mut() {
        if let Some(&(x, y)) = abs.get(&n.id) {
            n.position = Some(Pos { x: x + 40., y: y + 40. });
        }
    }
    fit_frames(&mut out, None);
    out
}

/// Position and size of frames from their members, innermost first.
pub fn fit_frames(d: &mut Diagram, only: Option<&HashSet<String>>) {
    let parent = parent_map(d);
    let mut frames: Vec<String> = d.nodes.iter().filter(|n| is_container(n) && only.is_none_or(|o| o.contains(&n.id))).map(|n| n.id.clone()).collect();
    frames.sort_by_key(|id| std::cmp::Reverse(super::depth(&parent, id)));
    for f in frames {
        let members: Vec<(Pos, Size)> = d
            .nodes
            .iter()
            .filter(|m| parent.get(&m.id) == Some(&f))
            .filter_map(|m| m.position.map(|p| (p, node_size(m))))
            .collect();
        let Some(node) = d.node_mut(&f) else { continue };
        if members.is_empty() {
            if node.position.is_none() {
                node.position = Some(Pos { x: 0., y: 0. });
            }
            continue;
        }
        let x0 = members.iter().map(|(p, _)| p.x).fold(f32::MAX, f32::min) - FRAME_PAD;
        let y0 = members.iter().map(|(p, _)| p.y).fold(f32::MAX, f32::min) - FRAME_TOP;
        let x1 = members.iter().map(|(p, s)| p.x + s.w).fold(f32::MIN, f32::max) + FRAME_PAD;
        let y1 = members.iter().map(|(p, s)| p.y + s.h).fold(f32::MIN, f32::max) + FRAME_PAD;
        node.position = Some(Pos { x: x0.round(), y: y0.round() });
        node.data.size = Some(Size { w: (x1 - x0).round(), h: (y1 - y0).round() });
    }
}

// ---- checks and arranging ----------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn center(&self) -> (f32, f32) {
        (self.x + self.w / 2., self.y + self.h / 2.)
    }
    pub fn right(&self) -> f32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f32 {
        self.y + self.h
    }
    pub fn contains(&self, x: f32, y: f32) -> bool {
        x >= self.x && x <= self.x + self.w && y >= self.y && y <= self.y + self.h
    }
    pub fn inflate(&self, m: f32) -> Rect {
        Rect { x: self.x - m, y: self.y - m, w: self.w + 2. * m, h: self.h + 2. * m }
    }
    pub fn intersects(&self, o: &Rect) -> bool {
        self.x < o.right() && o.x < self.right() && self.y < o.bottom() && o.y < self.bottom()
    }
    pub fn union(&self, o: &Rect) -> Rect {
        let x = self.x.min(o.x);
        let y = self.y.min(o.y);
        Rect { x, y, w: self.right().max(o.right()) - x, h: self.bottom().max(o.bottom()) - y }
    }
}

pub fn box_of(n: &super::Node) -> Rect {
    let s = node_size(n);
    let p = n.position.unwrap_or_default();
    Rect { x: p.x, y: p.y, w: s.w, h: s.h }
}

const TOLERANCE: f32 = 12.;
const SIDE_GAP: f32 = 140.;

fn overlapping(a: &Rect, b: &Rect) -> bool {
    let w = (a.right().min(b.right()) - a.x.max(b.x)).max(0.);
    let h = (a.bottom().min(b.bottom()) - a.y.max(b.y)).max(0.);
    w > TOLERANCE && h > TOLERANCE
}

fn inside(inner: &Rect, outer: &Rect) -> bool {
    let s = 4.;
    inner.x >= outer.x - s && inner.y >= outer.y - s && inner.right() <= outer.right() + s && inner.bottom() <= outer.bottom() + s
}

#[derive(Clone, Debug, Default)]
pub struct Issues {
    pub missing: Vec<String>,
    pub overlaps: Vec<(String, String)>,
    pub misfit: Vec<String>,
}

impl Issues {
    pub fn any(&self) -> bool {
        !self.overlaps.is_empty() || !self.misfit.is_empty()
    }
}

/// What makes the drawing hard to read (sequence diagrams: never anything).
pub fn issues(d: &Diagram) -> Issues {
    let mut out = Issues::default();
    if d.kind() == Kind::UmlSequence {
        return out;
    }
    let parent = parent_map(d);
    let ancestors = |id: &str| -> HashSet<String> {
        let mut s = HashSet::new();
        let mut p = parent.get(id);
        while let Some(x) = p {
            if !s.insert(x.clone()) {
                break;
            }
            p = parent.get(x);
        }
        s
    };
    out.missing = d.nodes.iter().filter(|n| n.position.is_none()).map(|n| n.id.clone()).collect();
    let placed: Vec<&super::Node> = d.nodes.iter().filter(|n| n.position.is_some()).collect();
    let boxes: HashMap<&str, Rect> = placed.iter().map(|n| (n.id.as_str(), box_of(n))).collect();
    let frames: Vec<&&super::Node> = placed.iter().filter(|n| is_container(n)).collect();
    let leaves: Vec<&&super::Node> = placed.iter().filter(|n| !is_container(n)).collect();
    if leaves.len() > 1500 {
        return out;
    }
    for i in 0..leaves.len() {
        for j in i + 1..leaves.len() {
            if overlapping(&boxes[leaves[i].id.as_str()], &boxes[leaves[j].id.as_str()]) {
                out.overlaps.push((leaves[i].id.clone(), leaves[j].id.clone()));
            }
        }
    }
    for f in &frames {
        let fb = boxes[f.id.as_str()];
        for n in &leaves {
            if !ancestors(&n.id).contains(&f.id) && overlapping(&boxes[n.id.as_str()], &fb) {
                out.overlaps.push((n.id.clone(), f.id.clone()));
            }
        }
        for g in &frames {
            if g.id <= f.id || ancestors(&g.id).contains(&f.id) || ancestors(&f.id).contains(&g.id) {
                continue;
            }
            if overlapping(&fb, &boxes[g.id.as_str()]) {
                out.overlaps.push((f.id.clone(), g.id.clone()));
            }
        }
        if parent.iter().filter(|(_, p)| **p == f.id).any(|(c, _)| boxes.get(c.as_str()).is_some_and(|b| !inside(b, &fb))) {
            out.misfit.push(f.id.clone());
        }
    }
    out
}

/// Bounding box of every placed node.
pub fn extent(d: &Diagram) -> Rect {
    let boxes: Vec<Rect> = d.nodes.iter().filter(|n| n.position.is_some()).map(box_of).collect();
    boxes.iter().copied().reduce(|a, b| a.union(&b)).unwrap_or_default()
}

/// Zoom at which the drawing fits a 16:10 screen: higher reads better.
fn fit_zoom(d: &Diagram) -> f32 {
    let e = extent(d);
    (1600. / e.w.max(1.)).min(1000. / e.h.max(1.))
}

/// Nodes without a position placed to the right of the drawing (laid out
/// among themselves); frames without geometry fitted around their members.
pub fn place_missing(d: &Diagram) -> Diagram {
    let missing: Vec<&super::Node> = d.nodes.iter().filter(|n| n.position.is_none()).collect();
    if missing.is_empty() {
        return d.clone();
    }
    if missing.len() == d.nodes.len() {
        return arrange_all(d);
    }
    let parent = parent_map(d);
    let frame_ids: HashSet<&String> = parent.values().collect();
    let leaves: Vec<&super::Node> = missing.iter().copied().filter(|n| !frame_ids.contains(&n.id)).collect();
    let mut out = d.clone();
    if !leaves.is_empty() {
        let index: HashMap<&str, usize> = leaves.iter().enumerate().map(|(i, n)| (n.id.as_str(), i)).collect();
        let sizes: Vec<Size> = leaves.iter().map(|n| node_size(n)).collect();
        let links: Vec<Link> = d
            .edges
            .iter()
            .filter_map(|e| match (index.get(e.source.as_str()), index.get(e.target.as_str())) {
                (Some(&a), Some(&b)) if a != b => Some(Link { a, b, label: (0., 0.) }),
                _ => None,
            })
            .collect();
        let pos = layered(&sizes, &links, false, Spacing { nodesep: 50., ranksep: 70. });
        let e = extent(d);
        for (i, n) in leaves.iter().enumerate() {
            if let Some(m) = out.node_mut(&n.id) {
                m.position = Some(Pos { x: (e.right() + SIDE_GAP + pos[i].0).round(), y: (e.y + pos[i].1).round() });
            }
        }
    }
    let refit: HashSet<String> = d.nodes.iter().filter(|n| is_container(n) && (n.position.is_none() || n.data.size.is_none())).map(|n| n.id.clone()).collect();
    if !refit.is_empty() {
        fit_frames(&mut out, Some(&refit));
    }
    out
}

/// Full layout: every node re-placed, every frame fitted.
pub fn arrange_all(d: &Diagram) -> Diagram {
    match d.kind() {
        Kind::UmlSequence => return d.clone(),
        Kind::NnArchitecture => return layout(d, false),
        Kind::HwSchematic | Kind::FpgaBlock => return arrange_hardware(d),
        _ => {}
    }
    let horizontal = d.kind().horizontal();
    let preferred = layout(d, horizontal);
    let mut best = preferred;
    let mut candidates = vec![layout(d, !horizontal)];
    let frames = d.nodes.iter().any(is_container);
    if !frames {
        candidates.push(wrap_ranks(&layout(d, false), false));
    }
    for c in candidates {
        if fit_zoom(&c) > fit_zoom(&best) * 1.25 {
            best = c;
        }
    }
    if !frames && (d.edges.len() >= d.nodes.len() * 2 || fit_zoom(&best) < 0.2) {
        let grid = wrap_ranks(&layout(d, false), true);
        if fit_zoom(&grid) > fit_zoom(&best) * 1.25 {
            best = grid;
        }
    }
    best
}

/// A top-down layout whose ranks are wrapped into rows (frameless drawings).
pub fn wrap_ranks(d: &Diagram, continuous: bool) -> Diagram {
    const ROW_GAP: f32 = 50.;
    const RANK_GAP: f32 = 110.;
    const COL_GAP: f32 = 50.;
    let nodes: Vec<&super::Node> = d.nodes.iter().filter(|n| n.position.is_some()).collect();
    if nodes.is_empty() {
        return d.clone();
    }
    let mut ranks: Vec<(i64, Vec<&super::Node>)> = vec![];
    for n in &nodes {
        let key = if continuous { 0 } else { (n.position.unwrap_or_default().y + node_size(n).h / 2.).round() as i64 };
        match ranks.iter_mut().find(|(k, _)| *k == key) {
            Some((_, v)) => v.push(n),
            None => ranks.push((key, vec![n])),
        }
    }
    ranks.sort_by_key(|r| r.0);
    let area: f32 = nodes.iter().map(|n| (node_size(n).w + COL_GAP) * (node_size(n).h + ROW_GAP)).sum();
    let max_w = (area * 1.6).sqrt().max(1800.);
    let mut pos: HashMap<String, Pos> = HashMap::new();
    let mut y = 0.;
    for (_, mut list) in ranks {
        list.sort_by(|a, b| {
            let (pa, pb) = (a.position.unwrap_or_default(), b.position.unwrap_or_default());
            pa.y.partial_cmp(&pb.y).unwrap_or(std::cmp::Ordering::Equal).then(pa.x.partial_cmp(&pb.x).unwrap_or(std::cmp::Ordering::Equal))
        });
        let mut rows: Vec<Vec<&super::Node>> = vec![vec![]];
        let mut w = 0.;
        for n in list {
            let nw = node_size(n).w;
            if w > 0. && w + nw > max_w {
                rows.push(vec![]);
                w = 0.;
            }
            rows.last_mut().expect("row").push(n);
            w += nw + COL_GAP;
        }
        for row in rows {
            let row_w: f32 = row.iter().map(|n| node_size(n).w).sum::<f32>() + COL_GAP * (row.len() as f32 - 1.);
            let mut x = ((max_w - row_w) / 2.).round();
            for n in &row {
                pos.insert(n.id.clone(), Pos { x, y });
                x += node_size(n).w + COL_GAP;
            }
            y += row.iter().map(|n| node_size(n).h).fold(0., f32::max) + ROW_GAP;
        }
        y += RANK_GAP - ROW_GAP;
    }
    let mut out = d.clone();
    for n in out.nodes.iter_mut() {
        if let Some(p) = pos.get(&n.id) {
            n.position = Some(*p);
        }
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArrangeMode {
    /// nothing to do (or only new nodes placed)
    None,
    /// frames refitted around their members
    Frames,
    /// boxes overlapped: everything laid out again
    Full,
}

/// The drawing the editor shows for a file, and whether it differs from
/// the file's own positions in a way the user should know about.
pub fn arrange_for_view(d: &Diagram) -> (Diagram, ArrangeMode) {
    if d.kind() == Kind::UmlSequence {
        return (d.clone(), ArrangeMode::None);
    }
    if d.nodes.iter().all(|n| n.position.is_none()) {
        return (arrange_all(d), ArrangeMode::None);
    }
    let with_new = place_missing(d);
    let iss = issues(&with_new);
    if !iss.any() {
        return (with_new, ArrangeMode::None);
    }
    if iss.overlaps.is_empty() {
        let mut fitted = with_new.clone();
        fit_frames(&mut fitted, Some(&iss.misfit.iter().cloned().collect()));
        if !issues(&fitted).any() {
            return (fitted, ArrangeMode::Frames);
        }
    }
    (arrange_all(d), ArrangeMode::Full)
}

// ---- hardware ------------------------------------------------------------------

/// Edges that do not decide the left-to-right order: clock and reset nets,
/// interrupts and the back edges of the remaining signal graph.
pub fn feedback_edges(d: &Diagram) -> HashSet<String> {
    let mut out = HashSet::new();
    let index: HashMap<&str, usize> = d.nodes.iter().enumerate().map(|(i, n)| (n.id.as_str(), i)).collect();
    let n = d.nodes.len();
    let mut outs: Vec<Vec<(usize, usize)>> = vec![vec![]; n]; // (target, edge index)
    let mut indeg = vec![0usize; n];
    for (ei, e) in d.edges.iter().enumerate() {
        let (Some(&a), Some(&b)) = (index.get(e.source.as_str()), index.get(e.target.as_str())) else { continue };
        if a == b {
            continue;
        }
        if matches!(e.edge_type.as_str(), "clock" | "reset") || is_interrupt_edge(e) {
            out.insert(e.id.clone());
        } else {
            outs[a].push((b, ei));
            indeg[b] += 1;
        }
    }
    let mut state = vec![0u8; n];
    let mut visit = |start: usize, state: &mut Vec<u8>| {
        let mut stack: Vec<(usize, usize)> = vec![(start, 0)];
        state[start] = 1;
        while let Some(&mut (v, ref mut i)) = stack.last_mut() {
            if *i < outs[v].len() {
                let (w, ei) = outs[v][*i];
                *i += 1;
                match state[w] {
                    1 => {
                        out.insert(d.edges[ei].id.clone());
                    }
                    0 => {
                        state[w] = 1;
                        stack.push((w, 0));
                    }
                    _ => {}
                }
            } else {
                state[v] = 2;
                stack.pop();
            }
        }
    };
    for v in 0..n {
        if indeg[v] == 0 && state[v] == 0 {
            visit(v, &mut state);
        }
    }
    for v in 0..n {
        if state[v] == 0 {
            visit(v, &mut state);
        }
    }
    out
}

#[derive(Clone, Debug)]
struct Item {
    id: String,
    w: f32,
    h: f32,
    x: f32,
    y: f32,
}

/// Columns cut into `k` consecutive rows, as balanced in width as possible.
fn split_rows(cols: &[Vec<Item>], k: usize) -> Vec<Vec<Vec<Item>>> {
    let n = cols.len();
    let lo: Vec<f32> = cols.iter().map(|c| c.iter().map(|i| i.x).fold(f32::MAX, f32::min)).collect();
    let hi: Vec<f32> = cols.iter().map(|c| c.iter().map(|i| i.x + i.w).fold(f32::MIN, f32::max)).collect();
    let mut best = vec![vec![f32::INFINITY; n + 1]; k + 1];
    let mut cut = vec![vec![0usize; n + 1]; k + 1];
    best[0][0] = 0.;
    for j in 1..=k {
        for i in j..=n {
            let (mut a, mut b) = (f32::INFINITY, f32::NEG_INFINITY);
            for c in (j - 1..i).rev() {
                a = a.min(lo[c]);
                b = b.max(hi[c]);
                let v = best[j - 1][c].max(b - a);
                if v < best[j][i] {
                    best[j][i] = v;
                    cut[j][i] = c;
                }
            }
        }
    }
    let mut rows = vec![];
    let mut i = n;
    for j in (1..=k).rev() {
        let c = cut[j][i];
        rows.insert(0, cols[c..i].to_vec());
        i = c;
    }
    rows
}

struct Sheet {
    w: f32,
    h: f32,
    at: HashMap<String, (f32, f32)>,
    last: (f32, f32, f32), // top, right, bottom
}

const HW_NODESEP: f32 = 70.;
const HW_RANKSEP: f32 = 130.;
const HW_ROW_GAP: f32 = 110.;

fn stack_rows(rows: &[Vec<Vec<Item>>]) -> Sheet {
    let mut at = HashMap::new();
    let (mut y, mut w) = (0f32, 0f32);
    let mut last = (0., 0., 0.);
    for row in rows {
        let items: Vec<&Item> = row.iter().flatten().collect();
        if items.is_empty() {
            continue;
        }
        let x0 = items.iter().map(|i| i.x).fold(f32::MAX, f32::min);
        let y0 = items.iter().map(|i| i.y).fold(f32::MAX, f32::min);
        for i in &items {
            at.insert(i.id.clone(), (i.x - x0, i.y - y0 + y));
        }
        let right = items.iter().map(|i| i.x + i.w).fold(f32::MIN, f32::max) - x0;
        let bottom = y + items.iter().map(|i| i.y + i.h).fold(f32::MIN, f32::max) - y0;
        w = w.max(right);
        last = (y, right, bottom);
        y = bottom + HW_ROW_GAP;
    }
    Sheet { w, h: last.2, at, last }
}

fn add_blocks(main: Sheet, blocks: &[(f32, f32, Vec<Item>)], width: f32) -> Sheet {
    let mut at = main.at;
    let (mut top, mut right, mut bottom) = main.last;
    let mut w = main.w;
    for (bw, bh, items) in blocks {
        let mut x = if right > 0. { right + HW_RANKSEP } else { 0. };
        if x + bw > width && right > 0. {
            top = bottom + HW_ROW_GAP;
            x = 0.;
        }
        for i in items {
            at.insert(i.id.clone(), (x + i.x, top + i.y));
        }
        right = x + bw;
        bottom = bottom.max(top + bh);
        w = w.max(right);
    }
    Sheet { w, h: bottom, at, last: (top, right, bottom) }
}

/// Compact layout of hw-schematic / fpga-block drawings: frame by frame,
/// left to right, feedback paths left out of the ranking, wrapped into rows
/// when far wider than a screen.
pub fn arrange_hardware(d: &Diagram) -> Diagram {
    const SCREEN: (f32, f32) = (1600., 1000.);
    let parent = parent_map(d);
    let mut children: HashMap<Option<String>, Vec<String>> = HashMap::new();
    for n in &d.nodes {
        children.entry(parent.get(&n.id).cloned()).or_default().push(n.id.clone());
    }
    let skip = feedback_edges(d);
    let ids: HashSet<&str> = d.nodes.iter().map(|n| n.id.as_str()).collect();
    let ranking: Vec<&Edge> = d.edges.iter().filter(|e| !skip.contains(&e.id) && ids.contains(e.source.as_str()) && ids.contains(e.target.as_str())).collect();
    let fit = |w: f32, h: f32| (SCREEN.0 / w.max(1.)).min(SCREEN.1 / h.max(1.));

    fn arrange(
        d: &Diagram,
        group: Option<String>,
        children: &HashMap<Option<String>, Vec<String>>,
        parent: &HashMap<String, String>,
        ranking: &[&Edge],
        fit: &dyn Fn(f32, f32) -> f32,
        depth: usize,
    ) -> (f32, f32, HashMap<String, (f32, f32)>) {
        let ids = children.get(&group).cloned().unwrap_or_default();
        let mut pos = HashMap::new();
        if ids.is_empty() || depth > 32 {
            return (0., 0., pos);
        }
        let mut inner: HashMap<String, HashMap<String, (f32, f32)>> = HashMap::new();
        let mut size: HashMap<String, Size> = HashMap::new();
        for id in &ids {
            if children.get(&Some(id.clone())).is_some_and(|c| !c.is_empty()) {
                let (w, h, sub) = arrange(d, Some(id.clone()), children, parent, ranking, fit, depth + 1);
                inner.insert(id.clone(), sub);
                size.insert(id.clone(), Size { w: w + 2. * FRAME_PAD, h: h + FRAME_TOP + FRAME_PAD });
            } else {
                size.insert(id.clone(), d.node(id).map(node_size).unwrap_or(Size { w: 200., h: 80. }));
            }
        }
        let under = |id: &str| -> Option<String> {
            let mut cur = Some(id.to_string());
            let mut guard = 0;
            while let Some(c) = cur {
                if parent.get(&c).cloned() == group {
                    return Some(c);
                }
                guard += 1;
                if guard > 64 {
                    return None;
                }
                cur = parent.get(&c).cloned();
            }
            None
        };
        let mut links: HashMap<(String, String), f32> = HashMap::new();
        for e in ranking {
            let (Some(a), Some(b)) = (under(&e.source), under(&e.target)) else { continue };
            if a == b {
                continue;
            }
            let lw = hw_edge_text(e).map(|t| label_size(&t).0 + 12.).unwrap_or(0.);
            let v = links.entry((a, b)).or_insert(0.);
            *v = v.max(lw);
        }
        // connected pieces, largest first
        let mut comp: HashMap<String, String> = ids.iter().map(|i| (i.clone(), i.clone())).collect();
        fn find(comp: &HashMap<String, String>, mut k: String) -> String {
            let mut guard = 0;
            while comp.get(&k).is_some_and(|p| *p != k) && guard < 10_000 {
                k = comp[&k].clone();
                guard += 1;
            }
            k
        }
        for (a, b) in links.keys() {
            let (ra, rb) = (find(&comp, a.clone()), find(&comp, b.clone()));
            if ra != rb {
                comp.insert(ra, rb);
            }
        }
        let mut pieces: Vec<Vec<String>> = vec![];
        let mut piece_of: HashMap<String, usize> = HashMap::new();
        for id in &ids {
            let r = find(&comp, id.clone());
            match piece_of.get(&r) {
                Some(&i) => pieces[i].push(id.clone()),
                None => {
                    piece_of.insert(r, pieces.len());
                    pieces.push(vec![id.clone()]);
                }
            }
        }
        pieces.sort_by_key(|p| std::cmp::Reverse(p.len()));
        let lay = |members: &[String]| -> Vec<Item> {
            let idx: HashMap<&str, usize> = members.iter().enumerate().map(|(i, m)| (m.as_str(), i)).collect();
            let sizes: Vec<Size> = members.iter().map(|m| size[m]).collect();
            let ls: Vec<Link> = links
                .iter()
                .filter_map(|((a, b), lw)| match (idx.get(a.as_str()), idx.get(b.as_str())) {
                    (Some(&x), Some(&y)) => Some(Link { a: x, b: y, label: (*lw, 24.) }),
                    _ => None,
                })
                .collect();
            let p = layered(&sizes, &ls, true, Spacing { nodesep: HW_NODESEP, ranksep: HW_RANKSEP });
            members.iter().enumerate().map(|(i, m)| Item { id: m.clone(), w: sizes[i].w, h: sizes[i].h, x: p[i].0, y: p[i].1 }).collect()
        };
        let main = lay(&pieces[0]);
        let blocks: Vec<(f32, f32, Vec<Item>)> = pieces[1..]
            .iter()
            .map(|m| {
                let items = lay(m);
                let w = items.iter().map(|i| i.x + i.w).fold(0., f32::max);
                let h = items.iter().map(|i| i.y + i.h).fold(0., f32::max);
                (w, h, items)
            })
            .collect();
        let mut cols: Vec<(i64, Vec<Item>)> = vec![];
        for i in main {
            let key = (i.x + i.w / 2.).round() as i64;
            match cols.iter_mut().find(|c| c.0 == key) {
                Some(c) => c.1.push(i),
                None => cols.push((key, vec![i])),
            }
        }
        cols.sort_by_key(|c| c.0);
        let cols: Vec<Vec<Item>> = cols.into_iter().map(|c| c.1).collect();
        let area: f32 = size.values().map(|s| (s.w + HW_NODESEP) * (s.h + HW_NODESEP)).sum();
        let target = (area * (SCREEN.0 / SCREEN.1)).sqrt();
        let sheet = |rows: &[Vec<Vec<Item>>]| {
            let s = stack_rows(rows);
            let width = s.w.max(target);
            add_blocks(s, &blocks, width)
        };
        let mut best = sheet(std::slice::from_ref(&cols));
        if best.w > SCREEN.0 && cols.len() <= 400 {
            for k in 2..=cols.len().min(5) {
                let s = sheet(&split_rows(&cols, k));
                if fit(s.w, s.h) > fit(best.w, best.h) * 1.1 {
                    best = s;
                }
            }
        }
        for id in &ids {
            let at = best.at.get(id).copied().unwrap_or((0., 0.));
            pos.insert(id.clone(), (at.0.round(), at.1.round()));
            if let Some(sub) = inner.get(id) {
                for (cid, cp) in sub {
                    pos.insert(cid.clone(), ((at.0 + FRAME_PAD + cp.0).round(), (at.1 + FRAME_TOP + cp.1).round()));
                }
            }
        }
        (best.w.round(), best.h.round(), pos)
    }

    let (_, _, root) = arrange(d, None, &children, &parent, &ranking, &fit, 0);
    let mut out = d.clone();
    for n in out.nodes.iter_mut() {
        if let Some(&(x, y)) = root.get(&n.id) {
            n.position = Some(Pos { x: x + 20., y: y + 20. });
        }
    }
    fit_frames(&mut out, None);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagrams::{Node, NodeData};

    fn n(id: &str, t: &str) -> Node {
        Node { id: id.into(), node_type: t.into(), label: id.into(), ..Default::default() }
    }
    fn e(a: &str, b: &str, t: &str) -> Edge {
        Edge { id: format!("{a}-{b}"), source: a.into(), target: b.into(), edge_type: t.into(), ..Default::default() }
    }

    #[test]
    fn layered_keeps_order_and_breaks_cycles() {
        let d = Diagram { kind: "c4-container".into(), nodes: vec![n("a", "container"), n("b", "container"), n("c", "container")], edges: vec![e("a", "b", "uses"), e("b", "c", "uses"), e("c", "a", "uses")], ..Default::default() };
        let l = layout(&d, false);
        let y = |id: &str| l.node(id).unwrap().position.unwrap().y;
        assert!(y("a") < y("b") && y("b") < y("c"));
        assert!(!issues(&l).any());
    }

    #[test]
    fn frames_hold_their_members_and_never_overlap() {
        let mut d = Diagram { kind: "high-level".into(), ..Default::default() };
        for i in 0..6 {
            d.nodes.push(n(&format!("s{i}"), "service"));
        }
        d.nodes.push(Node { data: NodeData { contains: Some(vec!["s0".into(), "s1".into(), "s2".into()]), ..Default::default() }, ..n("vpc", "zone") });
        d.nodes.push(Node { data: NodeData { contains: Some(vec!["s3".into(), "s4".into()]), ..Default::default() }, ..n("edge", "zone") });
        d.edges = vec![e("s0", "s3", "uses"), e("s3", "s5", "uses"), e("s1", "s2", "uses"), e("s5", "s0", "uses")];
        let l = arrange_all(&d);
        let iss = issues(&l);
        assert!(iss.overlaps.is_empty() && iss.misfit.is_empty(), "{iss:?}");
    }

    #[test]
    fn overlapping_files_are_arranged_for_view_only() {
        let mut a = n("a", "container");
        a.position = Some(Pos { x: 0., y: 0. });
        let mut b = n("b", "container");
        b.position = Some(Pos { x: 10., y: 10. });
        let d = Diagram { kind: "c4-container".into(), nodes: vec![a, b], ..Default::default() };
        let (view, mode) = arrange_for_view(&d);
        assert_eq!(mode, ArrangeMode::Full);
        assert!(!issues(&view).any());
        assert_eq!(d.nodes[1].position, Some(Pos { x: 10., y: 10. }), "the file is untouched");
    }

    #[test]
    fn isotonic_fit() {
        assert_eq!(isotonic(&[3., 1., 2.]), vec![2., 2., 2.]);
        assert_eq!(isotonic(&[1., 2., 3.]), vec![1., 2., 3.]);
    }
}
