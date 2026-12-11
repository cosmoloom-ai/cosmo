//! Split panes: terminals (or tab groups, [`crate::tabs`]) side by side and
//! stacked, as a tree whose leaves are ids. Pure data, so every rule is
//! tested without a window.
//!
//! - Splitting a pane puts the new one right after it with half of its
//!   share. When the pane already sits in a split running that way, the
//!   new pane joins that split; otherwise the pane becomes a split of two.
//! - Closing a pane hands its share to the pane before it (the one it was
//!   split from), else to the one after. A split left with a single pane
//!   becomes that pane, and a split inside a split running the same way is
//!   folded into it.
//! - Moving the focus picks the nearest pane on that side among those that
//!   overlap the focused one, the widest overlap among equally near ones.
//! - Dragging a divider moves share only between the two panes beside it,
//!   and never makes one smaller than [`MIN_SHARE`] of their split.

use serde::{Deserialize, Serialize};

/// How a split lines up its parts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    /// Left to right ("split right").
    Row,
    /// Top to bottom ("split down").
    Column,
}

/// A way to move the focus.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    Left,
    Right,
    Up,
    Down,
}

impl Dir {
    /// The axis a move this way crosses, and whether it goes toward the end.
    fn along(self) -> (Axis, bool) {
        match self {
            Dir::Left => (Axis::Row, false),
            Dir::Right => (Axis::Row, true),
            Dir::Up => (Axis::Column, false),
            Dir::Down => (Axis::Column, true),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Node {
    /// A leaf: a terminal's (or group's) id.
    Terminal(String),
    Split { axis: Axis, children: Vec<Pane> },
}

/// A node with its weight in the split around it. A split divides its
/// length in proportion to its children's weights.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pane {
    #[serde(default = "unit")]
    pub weight: f32,
    pub node: Node,
}

fn unit() -> f32 {
    1.0
}

/// A rectangle; a whole layout is the unit square.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    const UNIT: Rect = Rect { x: 0.0, y: 0.0, w: 1.0, h: 1.0 };
}

/// The smallest share of its split a pane can be dragged down to.
pub const MIN_SHARE: f32 = 0.07;

/// Below this, lengths count as equal.
const EPS: f32 = 1e-4;

/// The weights' sum, never zero.
fn total(children: &[Pane]) -> f32 {
    children.iter().map(|c| c.weight).sum::<f32>().max(f32::EPSILON)
}

impl Pane {
    pub fn terminal(id: impl Into<String>) -> Pane {
        Pane { weight: 1.0, node: Node::Terminal(id.into()) }
    }

    /// The id of a leaf.
    pub fn id(&self) -> Option<&str> {
        match &self.node {
            Node::Terminal(id) => Some(id),
            Node::Split { .. } => None,
        }
    }

    fn kids(&self) -> &[Pane] {
        match &self.node {
            Node::Split { children, .. } => children,
            Node::Terminal(_) => &[],
        }
    }

    /// The leaves in reading order (left to right, top to bottom).
    pub fn terminals(&self) -> Vec<&str> {
        let mut out = vec![];
        let mut stack = vec![self];
        while let Some(p) = stack.pop() {
            match &p.node {
                Node::Terminal(id) => out.push(id.as_str()),
                Node::Split { children, .. } => stack.extend(children.iter().rev()),
            }
        }
        out
    }

    pub fn contains(&self, id: &str) -> bool {
        self.path_to(id).is_some()
    }

    /// The node reached by following child indexes `path` from here.
    pub fn at(&self, path: &[usize]) -> Option<&Pane> {
        path.iter().try_fold(self, |p, &i| p.kids().get(i))
    }

    fn at_mut(&mut self, path: &[usize]) -> Option<&mut Pane> {
        let mut p = self;
        for &i in path {
            p = match &mut p.node {
                Node::Split { children, .. } => children.get_mut(i)?,
                Node::Terminal(_) => return None,
            };
        }
        Some(p)
    }

    /// The child indexes leading to leaf `id`.
    pub fn path_to(&self, id: &str) -> Option<Vec<usize>> {
        let mut stack: Vec<(&Pane, Vec<usize>)> = vec![(self, vec![])];
        while let Some((p, path)) = stack.pop() {
            match &p.node {
                Node::Terminal(t) if t == id => return Some(path),
                Node::Terminal(_) => {}
                Node::Split { children, .. } => {
                    // Last child first onto the stack: the first is looked at first.
                    for (i, c) in children.iter().enumerate().rev() {
                        let mut deeper = path.clone();
                        deeper.push(i);
                        stack.push((c, deeper));
                    }
                }
            }
        }
        None
    }

    /// The children of the split at `path`, if a split is there.
    fn split_at_mut(&mut self, path: &[usize]) -> Option<(Axis, &mut Vec<Pane>)> {
        match &mut self.at_mut(path)?.node {
            Node::Split { axis, children } => Some((*axis, children)),
            Node::Terminal(_) => None,
        }
    }

    /// Put leaf `new` right after `target` along `axis`, with half of
    /// `target`'s share. False when `target` is not here.
    pub fn split(&mut self, target: &str, axis: Axis, new: &str) -> bool {
        let Some(path) = self.path_to(target) else { return false };
        if let Some((&i, parent)) = path.split_last()
            && let Some((a, children)) = self.split_at_mut(parent)
            && a == axis
        {
            let half = children[i].weight / 2.0;
            children[i].weight = half;
            children.insert(i + 1, Pane { weight: half, node: Node::Terminal(new.to_string()) });
            return true;
        }
        let Some(leaf) = self.at_mut(&path) else { return false };
        let old = std::mem::replace(&mut leaf.node, Node::Terminal(String::new()));
        leaf.node = Node::Split { axis, children: vec![Pane { weight: 1.0, node: old }, Pane::terminal(new)] };
        true
    }

    /// Take leaf `id` out; its share goes to the pane before it, else the
    /// one after. False when `id` is not here or is the only pane (the
    /// caller drops the whole layout then).
    pub fn remove(&mut self, id: &str) -> bool {
        let Some(path) = self.path_to(id) else { return false };
        let Some((&i, parent)) = path.split_last() else { return false };
        let Some((_, children)) = self.split_at_mut(parent) else { return false };
        let gone = children.remove(i);
        let heir = if i > 0 { i - 1 } else { 0 };
        if let Some(h) = children.get_mut(heir) {
            h.weight += gone.weight;
        }
        self.normalize();
        true
    }

    /// Fold the tree into its simplest form: empty splits go, a split of
    /// one becomes that one, a split in a same-way split joins it (its
    /// parts keep their sizes).
    fn normalize(&mut self) {
        let Node::Split { axis, children } = &mut self.node else { return };
        let axis = *axis;
        let mut flat: Vec<Pane> = Vec::with_capacity(children.len());
        for mut child in std::mem::take(children) {
            child.normalize();
            match child.node {
                Node::Split { children: inner, .. } if inner.is_empty() => {}
                Node::Split { axis: a, children: inner } if a == axis => {
                    let scale = child.weight / total(&inner);
                    flat.extend(inner.into_iter().map(|p| Pane { weight: p.weight * scale, node: p.node }));
                }
                node => flat.push(Pane { weight: child.weight, node }),
            }
        }
        if flat.len() == 1 {
            self.node = flat.pop().map(|p| p.node).unwrap_or(Node::Split { axis, children: vec![] });
        } else {
            self.node = Node::Split { axis, children: flat };
        }
    }

    /// Each leaf's rectangle when the layout fills `r`. Neighbours share
    /// their edges exactly, and the last part ends where `r` ends.
    pub fn rects(&self, r: Rect) -> Vec<(String, Rect)> {
        let mut out = vec![];
        self.place(r, &mut out);
        out
    }

    fn place(&self, r: Rect, out: &mut Vec<(String, Rect)>) {
        let (axis, children) = match &self.node {
            Node::Terminal(id) => return out.push((id.clone(), r)),
            Node::Split { axis, children } => (*axis, children),
        };
        let sum = total(children);
        let (start, length) = match axis {
            Axis::Row => (r.x, r.w),
            Axis::Column => (r.y, r.h),
        };
        let mut acc = 0.0;
        for (i, c) in children.iter().enumerate() {
            let from = start + length * (acc / sum);
            acc += c.weight;
            let to = if i + 1 == children.len() { start + length } else { start + length * (acc / sum) };
            let part = match axis {
                Axis::Row => Rect { x: from, w: to - from, ..r },
                Axis::Column => Rect { y: from, h: to - from, ..r },
            };
            c.place(part, out);
        }
    }

    /// The pane the focus moves to from `from` going `dir`.
    pub fn neighbor(&self, from: &str, dir: Dir) -> Option<String> {
        let all = self.rects(Rect::UNIT);
        let here = all.iter().find(|(id, _)| id == from)?.1;
        // (distance from `here` that way, overlap across it) of a rectangle.
        let measure = |r: &Rect| -> (f32, f32) {
            let span = |a0: f32, a1: f32, b0: f32, b1: f32| (a1.min(b1) - a0.max(b0)).max(0.0);
            let across_x = span(here.x, here.x + here.w, r.x, r.x + r.w);
            let across_y = span(here.y, here.y + here.h, r.y, r.y + r.h);
            match dir {
                Dir::Left => (here.x - (r.x + r.w), across_y),
                Dir::Right => (r.x - (here.x + here.w), across_y),
                Dir::Up => (here.y - (r.y + r.h), across_x),
                Dir::Down => (r.y - (here.y + here.h), across_x),
            }
        };
        let mut best: Option<(f32, f32, &String)> = None;
        for (id, r) in all.iter().filter(|(id, _)| id != from) {
            let (gap, overlap) = measure(r);
            if gap < -EPS || overlap <= EPS {
                continue;
            }
            let better = match best {
                None => true,
                Some((g, o, _)) => gap < g - EPS || ((gap - g).abs() <= EPS && overlap > o + EPS),
            };
            if better {
                best = Some((gap, overlap, id));
            }
        }
        best.map(|(_, _, id)| id.clone())
    }

    /// Move the divider after child `index` of the split at `path` by
    /// `delta` (a share of that split; positive: right or down). Only the
    /// two panes beside it change, neither below [`MIN_SHARE`]. Whether it
    /// moved.
    pub fn resize(&mut self, path: &[usize], index: usize, delta: f32) -> bool {
        let Some((_, children)) = self.split_at_mut(path) else { return false };
        if index + 1 >= children.len() || !delta.is_finite() {
            return false;
        }
        let sum = total(children);
        let first = children[index].weight / sum;
        let pair = first + children[index + 1].weight / sum;
        let floor = MIN_SHARE.min(pair / 2.0);
        let moved = (first + delta).clamp(floor, pair - floor);
        if (moved - first).abs() < f32::EPSILON {
            return false;
        }
        children[index].weight = moved * sum;
        children[index + 1].weight = (pair - moved) * sum;
        true
    }

    /// The parts of the split at `path` get equal shares again.
    pub fn equalize(&mut self, path: &[usize]) {
        if let Some((_, children)) = self.split_at_mut(path) {
            children.iter_mut().for_each(|c| c.weight = 1.0);
        }
    }

    /// Every split's parts get equal shares (Ctrl+Shift+=).
    pub fn equalize_all(&mut self) {
        let mut stack: Vec<&mut Pane> = vec![self];
        while let Some(p) = stack.pop() {
            if let Node::Split { children, .. } = &mut p.node {
                for c in children.iter_mut() {
                    c.weight = 1.0;
                    stack.push(c);
                }
            }
        }
    }

    /// Two leaves trade places; the shares stay with the places. False
    /// unless both are here and differ.
    pub fn swap(&mut self, a: &str, b: &str) -> bool {
        if a == b {
            return false;
        }
        let (Some(pa), Some(pb)) = (self.path_to(a), self.path_to(b)) else { return false };
        for (path, id) in [(pa, b), (pb, a)] {
            if let Some(leaf) = self.at_mut(&path) {
                leaf.node = Node::Terminal(id.to_string());
            }
        }
        true
    }

    /// The leaf after `id` in reading order (`forward`) or before it, wrapping.
    pub fn cycle(&self, id: &str, forward: bool) -> Option<String> {
        let order = self.terminals();
        let n = order.len();
        let i = order.iter().position(|t| *t == id)?;
        if n < 2 {
            return None;
        }
        let next = if forward { (i + 1) % n } else { (i + n - 1) % n };
        Some(order[next].to_string())
    }

    /// Move a divider next to leaf `id` toward `dir` by `amount`: the one
    /// on that side of the pane in the nearest split running that way,
    /// else the one on its other side. Right and Down grow the part before
    /// the divider.
    pub fn resize_toward(&mut self, id: &str, dir: Dir, amount: f32) -> bool {
        let Some(path) = self.path_to(id) else { return false };
        let (axis, forward) = dir.along();
        let mut other_side: Option<(usize, usize)> = None;
        let mut chosen: Option<(usize, usize)> = None;
        // From the pane's own split outward: (depth of the split, divider).
        for depth in (0..path.len()).rev() {
            let Some(split) = self.at(&path[..depth]) else { continue };
            let Node::Split { axis: a, children } = &split.node else { continue };
            if *a != axis {
                continue;
            }
            let i = path[depth];
            let after = (i + 1 < children.len()).then_some(i);
            let before = i.checked_sub(1);
            let (near, far) = if forward { (after, before) } else { (before, after) };
            if let Some(divider) = near {
                chosen = Some((depth, divider));
                break;
            }
            if other_side.is_none() {
                other_side = far.map(|d| (depth, d));
            }
        }
        let Some((depth, divider)) = chosen.or(other_side) else { return false };
        self.resize(&path[..depth], divider, if forward { amount } else { -amount })
    }

    /// Give child `index` of the split at `path` the share `ratio` (kept
    /// within 0.1..0.9) of the pair it forms with the next child.
    pub fn set_ratio(&mut self, path: &[usize], index: usize, ratio: f32) -> bool {
        let Some(Node::Split { children, .. }) = self.at(path).map(|p| &p.node) else { return false };
        if index + 1 >= children.len() || !ratio.is_finite() {
            return false;
        }
        let sum = total(children);
        let first = children[index].weight / sum;
        let pair = first + children[index + 1].weight / sum;
        self.resize(path, index, pair * ratio.clamp(0.1, 0.9) - first)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn area(p: &Pane, id: &str) -> f32 {
        let (_, r) = p.rects(Rect::UNIT).into_iter().find(|(t, _)| t == id).unwrap();
        r.w * r.h
    }

    fn near(a: f32, b: f32) -> bool {
        (a - b).abs() < 1e-4
    }

    /// a | (b / c)
    fn three() -> Pane {
        let mut p = Pane::terminal("a");
        p.split("a", Axis::Row, "b");
        p.split("b", Axis::Column, "c");
        p
    }

    #[test]
    fn a_same_way_split_takes_the_new_pane() {
        let mut p = Pane::terminal("a");
        assert!(p.split("a", Axis::Row, "b") && p.split("b", Axis::Row, "c"));
        assert!(matches!(&p.node, Node::Split { axis: Axis::Row, children } if children.len() == 3));
        assert_eq!((area(&p, "a"), area(&p, "b"), area(&p, "c")), (0.5, 0.25, 0.25));
        assert!(p.split("c", Axis::Column, "d"));
        assert_eq!(p.terminals(), ["a", "b", "c", "d"]);
        assert_eq!(p.path_to("d"), Some(vec![2, 1]));
        assert_eq!(p.at(&[2]).map(|s| s.weight), Some(0.5), "the new split keeps the weight c had");
        assert!(!p.split("missing", Axis::Row, "e"));
        let r = p.rects(Rect::UNIT);
        assert_eq!((r[2].1.x, r[2].1.w, r[2].1.h), (0.75, 0.25, 0.5));
        assert_eq!((r[3].1.y, r[3].1.h), (0.5, 0.5));
    }

    #[test]
    fn rectangles_tile_the_whole() {
        let mut p = Pane::terminal("a");
        p.split("a", Axis::Row, "b");
        p.split("b", Axis::Row, "c");
        p.equalize(&[]);
        let r = p.rects(Rect { x: 10.0, y: 5.0, w: 90.0, h: 30.0 });
        assert_eq!(r[0].1.x, 10.0);
        assert_eq!(r[0].1.x + r[0].1.w, r[1].1.x);
        assert_eq!(r[1].1.x + r[1].1.w, r[2].1.x);
        assert_eq!(r[2].1.x + r[2].1.w, 100.0);
        assert!(r.iter().all(|(_, x)| x.y == 5.0 && x.h == 30.0));
    }

    #[test]
    fn closing_returns_the_share_and_simplifies() {
        let mut p = Pane::terminal("a");
        p.split("a", Axis::Row, "b");
        p.resize(&[], 0, 0.2);
        assert!(near(area(&p, "a"), 0.7));
        p.split("b", Axis::Row, "c");
        assert!(p.remove("c"));
        assert!(near(area(&p, "a"), 0.7) && near(area(&p, "b"), 0.3), "b gets back what c took");
        p.split("a", Axis::Row, "d");
        assert!(p.remove("a"));
        assert!(near(area(&p, "d"), 0.7), "the first pane hands its share on");
        p.split("b", Axis::Column, "e");
        assert!(p.remove("e"));
        assert!(matches!(&p.node, Node::Split { axis: Axis::Row, children } if children.iter().all(|c| c.id().is_some())));
        assert!(p.remove("b"));
        assert_eq!(p, Pane::terminal("d"));
        assert!(!p.remove("d") && !p.remove("missing"));
    }

    #[test]
    fn nested_same_way_splits_fold_in() {
        let mut p = three();
        p.split("c", Axis::Row, "x");
        // a | (b / (c | x)); without b the column is c | x alone, a row in a row.
        p.remove("b");
        assert!(matches!(&p.node, Node::Split { axis: Axis::Row, children } if children.len() == 3));
        assert!(near(area(&p, "a"), 0.5) && near(area(&p, "c"), 0.25) && near(area(&p, "x"), 0.25));
    }

    #[test]
    fn focus_goes_to_the_nearest_overlapping_pane() {
        let mut p = three();
        assert_eq!(p.neighbor("a", Dir::Right).as_deref(), Some("b"));
        assert_eq!(p.neighbor("c", Dir::Left).as_deref(), Some("a"));
        assert_eq!(p.neighbor("b", Dir::Down).as_deref(), Some("c"));
        assert_eq!(p.neighbor("c", Dir::Up).as_deref(), Some("b"));
        assert_eq!(p.neighbor("a", Dir::Left), None);
        assert_eq!(p.neighbor("b", Dir::Up), None);
        assert_eq!(p.neighbor("zz", Dir::Up), None);
        p.resize(&[1], 0, -0.3);
        assert_eq!(p.neighbor("a", Dir::Right).as_deref(), Some("c"), "c overlaps a the most now");
    }

    #[test]
    fn dividers_move_between_two_panes() {
        let mut p = Pane::terminal("a");
        p.split("a", Axis::Row, "b");
        p.split("b", Axis::Row, "c");
        assert!(p.resize(&[], 1, 0.1));
        assert_eq!(area(&p, "a"), 0.5);
        assert!(near(area(&p, "b"), 0.35) && near(area(&p, "c"), 0.15));
        p.resize(&[], 1, 9.0);
        assert!(near(area(&p, "c"), MIN_SHARE));
        assert!(!p.resize(&[], 1, 9.0), "already against the edge");
        assert!(!p.resize(&[], 2, 0.1), "nothing after the last pane");
        assert!(!p.resize(&[0], 0, 0.1), "a leaf has no divider");
        assert!(!p.resize(&[], 0, f32::NAN));
        p.equalize(&[]);
        assert!(near(area(&p, "c"), 1.0 / 3.0));
    }

    #[test]
    fn swapping_cycling_and_keyboard_resizing() {
        let mut p = three();
        p.resize(&[], 0, 0.2);
        assert!(p.swap("a", "c"));
        assert_eq!(p.terminals(), ["c", "b", "a"]);
        assert!(near(area(&p, "c"), 0.7), "the share stays with the place");
        assert!(!p.swap("a", "a") && !p.swap("a", "zz"));
        assert_eq!(p.cycle("c", true).as_deref(), Some("b"));
        assert_eq!(p.cycle("a", true).as_deref(), Some("c"));
        assert_eq!(p.cycle("c", false).as_deref(), Some("a"));
        assert_eq!(Pane::terminal("x").cycle("x", true), None);
        assert_eq!(p.cycle("zz", true), None);
        assert!(p.resize_toward("c", Dir::Right, 0.1));
        assert!(near(area(&p, "c"), 0.8));
        // b has no divider on its right: the one on its left moves right.
        assert!(p.resize_toward("b", Dir::Right, 0.1));
        assert!(area(&p, "c") > 0.8);
        let before = area(&p, "b");
        assert!(p.resize_toward("b", Dir::Down, 0.1));
        assert!(area(&p, "b") > before);
        assert!(!p.resize_toward("c", Dir::Up, 0.1), "c is in no column");
        assert!(!p.resize_toward("zz", Dir::Up, 0.1));
        p.equalize_all();
        assert!(near(area(&p, "c"), 0.5) && near(area(&p, "a"), 0.25));
        assert!(p.set_ratio(&[], 0, 0.3));
        assert!(near(area(&p, "c"), 0.3));
        assert!(p.set_ratio(&[], 0, 0.0) && near(area(&p, "c"), 0.1), "kept at 0.1");
        assert!(!p.set_ratio(&[], 1, 0.5));
    }

    #[test]
    fn layouts_keep_their_shape_through_json() {
        let p = three();
        let text = serde_json::to_string(&p).unwrap();
        assert_eq!(serde_json::from_str::<Pane>(&text).unwrap(), p);
        // A saved leaf without a weight weighs one.
        let leaf: Pane = serde_json::from_str(r#"{"node": {"terminal": "t1"}}"#).unwrap();
        assert_eq!(leaf, Pane::terminal("t1"));
    }
}
