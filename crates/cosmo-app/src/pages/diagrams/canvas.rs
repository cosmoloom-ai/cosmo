//! The canvas: a dot grid with the scene painted at the current zoom and
//! pan, the selection and guides on top, and the floating tool strip, zoom
//! pill, "Ask an agent" bar and arranged-for-view banner. Mouse: click to
//! select (Shift adds), drag to move (snapping to other boxes' edges and
//! centres, else an 8 px grid; Alt turns it off), drag on empty canvas for
//! a marquee, Hand tool / Space / middle button to pan, wheel to pan,
//! Ctrl + wheel to zoom at the cursor, Connect tool to draw edges (pin to
//! pin on hardware boxes).

use super::{AskTarget, DiagramsPage, Drag, Menu, Sel, Tool, snap};
use crate::theme::{Pal, alpha, pal};
use crate::ui::*;
use cosmo_core::diagrams::hw::{self, PIN_STUB};
use cosmo_core::diagrams::layout::Rect;
use cosmo_core::diagrams::scene::{Align, Icon, Ink, Paint, Prim, Scene, Seg, Stroke, Weight};
use cosmo_core::diagrams::{self, Kind, Pos, is_container, parent_map};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::Input;
use gpui_kit::*;
use std::rc::Rc;

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Hit {
    Node(String),
    Frame(String),
    Edge(usize),
    Pin(String, String),
    None,
}

/// Colour of a theme token.
pub(super) fn color(p: &Pal, paint: Paint) -> Hsla {
    let c = match paint.ink {
        Ink::Fg => p.fg,
        Ink::Fg2 => p.fg2,
        Ink::Fg3 => p.fg3,
        Ink::Fg4 => p.fg4,
        Ink::Bg => p.sheet,
        Ink::Card => p.card,
        Ink::Sunk => p.bg_sunk,
        Ink::Line => p.line,
        Ink::LineStrong => p.line_strong,
        Ink::Accent => p.accent,
        Ink::AccentText => p.accent_text,
        Ink::Ok => p.st_done,
        Ink::Warn => p.st_wait,
        Ink::Danger => p.st_err,
        Ink::Blue => p.t_blue,
        Ink::Orange => p.t_orange,
        Ink::Violet => p.t_violet,
        Ink::Rose => p.lanes[3],
        Ink::Edge => {
            if p.dark {
                crate::theme::hex(0x8b939c)
            } else {
                crate::theme::hex(0x7b838c)
            }
        }
        Ink::Note => p.st_wait,
    };
    Hsla { a: c.a * paint.alpha, ..c }
}

/// Brand colour of a technology logo, readable on the theme.
fn logo_color(p: &Pal, hex: u32) -> Hsla {
    let ch = |s: u32| {
        let v = ((hex >> s) & 0xff) as f32 / 255.;
        if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
    };
    let lum = 0.2126 * ch(16) + 0.7152 * ch(8) + 0.0722 * ch(0);
    if (!p.dark && lum > 0.6) || (p.dark && lum < 0.06) { p.fg } else { crate::theme::hex(hex) }
}

#[derive(Clone, Copy)]
struct View {
    zoom: f32,
    pan: Point<f32>,
    origin: Point<Pixels>,
}

impl View {
    fn pt(&self, (x, y): (f32, f32)) -> Point<Pixels> {
        point(self.origin.x + px(x * self.zoom + self.pan.x), self.origin.y + px(y * self.zoom + self.pan.y))
    }
    fn rect(&self, r: &Rect) -> Bounds<Pixels> {
        Bounds { origin: self.pt((r.x, r.y)), size: size(px(r.w * self.zoom), px(r.h * self.zoom)) }
    }
}

fn stroke_path(segs: &[Seg], v: &View, s: &Stroke, p: &Pal, window: &mut Window) {
    let mut pb = PathBuilder::stroke(px((s.width * v.zoom).max(0.6)));
    if let Some((on, off)) = s.dash {
        pb = pb.dash_array(&[px(on * v.zoom.max(0.4)), px(off * v.zoom.max(0.4))]);
    }
    build(&mut pb, segs, v);
    if let Ok(path) = pb.build() {
        window.paint_path(path, color(p, s.paint));
    }
}

fn fill_path(segs: &[Seg], v: &View, f: Paint, p: &Pal, window: &mut Window) {
    let mut pb = PathBuilder::fill();
    build(&mut pb, segs, v);
    if let Ok(path) = pb.build() {
        window.paint_path(path, color(p, f));
    }
}

fn build(pb: &mut PathBuilder, segs: &[Seg], v: &View) {
    for s in segs {
        match s {
            Seg::Move(a) => pb.move_to(v.pt(*a)),
            Seg::Line(a) => pb.line_to(v.pt(*a)),
            Seg::Quad(c, a) => pb.curve_to(v.pt(*a), v.pt(*c)),
            Seg::Cubic(c1, c2, a) => pb.cubic_bezier_to(v.pt(*a), v.pt(*c1), v.pt(*c2)),
            Seg::Close => pb.close(),
        }
    }
}

/// An ellipse as four cubic Béziers.
fn ellipse_segs(r: &Rect) -> Vec<Seg> {
    let (cx, cy, rx, ry) = (r.x + r.w / 2., r.y + r.h / 2., r.w / 2., r.h / 2.);
    let k = 0.552_284_8;
    vec![
        Seg::Move((cx + rx, cy)),
        Seg::Cubic((cx + rx, cy + ry * k), (cx + rx * k, cy + ry), (cx, cy + ry)),
        Seg::Cubic((cx - rx * k, cy + ry), (cx - rx, cy + ry * k), (cx - rx, cy)),
        Seg::Cubic((cx - rx, cy - ry * k), (cx - rx * k, cy - ry), (cx, cy - ry)),
        Seg::Cubic((cx + rx * k, cy - ry), (cx + rx, cy - ry * k), (cx + rx, cy)),
        Seg::Close,
    ]
}

/// Paint the scene (diagram units → window pixels).
fn paint_scene(scene: &Scene, v: &View, p: &Pal, window: &mut Window, cx: &mut App) {
    let z = v.zoom;
    for item in &scene.items {
        match item {
            Prim::Rect { r, radius, fill, stroke } => {
                let b = v.rect(r);
                let (bw, style, bc) = match stroke {
                    Some(s) => (px((s.width * z).max(0.6)), if s.dash.is_some() { BorderStyle::Dashed } else { BorderStyle::Solid }, color(p, s.paint)),
                    None => (px(0.), BorderStyle::Solid, transparent_black()),
                };
                let bg = fill.map(|f| color(p, f)).unwrap_or(transparent_black());
                window.paint_quad(quad(b, px(radius * z), bg, bw, bc, style));
            }
            Prim::Ellipse { r, fill, stroke } => {
                let segs = ellipse_segs(r);
                if let Some(f) = fill {
                    fill_path(&segs, v, *f, p, window);
                }
                if let Some(s) = stroke {
                    stroke_path(&segs, v, s, p, window);
                }
            }
            Prim::Path { segs, fill, stroke } => {
                if let Some(f) = fill {
                    fill_path(segs, v, *f, p, window);
                }
                if let Some(s) = stroke {
                    stroke_path(segs, v, s, p, window);
                }
            }
            Prim::Text { x, y, w, text, size, weight, mono, italic, paint, align } => {
                let fs = size * z;
                if fs < 3.5 {
                    continue;
                }
                let font = Font {
                    weight: match weight {
                        Weight::Normal => FontWeight::NORMAL,
                        Weight::Medium => FontWeight::MEDIUM,
                        Weight::Bold => FontWeight::SEMIBOLD,
                    },
                    style: if *italic { FontStyle::Italic } else { FontStyle::Normal },
                    ..font(if *mono { crate::fonts::MONO } else { crate::fonts::UI })
                };
                let run = TextRun { len: text.len(), font, color: color(p, *paint), background_color: None, underline: None, strikethrough: None };
                let shaped = window.text_system().shape_line(SharedString::from(text.clone()), px(fs), &[run], None);
                let line_h = px(fs * 1.4);
                let origin = v.pt((*x, *y - size * 0.1));
                let align = match align {
                    Align::Left => TextAlign::Left,
                    Align::Center => TextAlign::Center,
                    Align::Right => TextAlign::Right,
                };
                let _ = shaped.paint(origin, line_h, align, Some(px(w * z)), window, cx);
            }
            Prim::Icon { r, icon, paint } => {
                let b = v.rect(r);
                match icon {
                    Icon::Lucide(name) => {
                        let _ = window.paint_svg(b, SharedString::from(format!("icons/{name}.svg")), None, TransformationMatrix::unit(), color(p, *paint), cx);
                    }
                    Icon::Tech(slug, hex) => {
                        let _ = window.paint_svg(b, SharedString::from(format!("tech/{slug}.svg")), None, TransformationMatrix::unit(), logo_color(p, *hex), cx);
                    }
                    Icon::File(_) => {} // drawn as an image element over the canvas
                }
            }
        }
    }
}

fn paint_grid(bounds: Bounds<Pixels>, v: &View, p: &Pal, window: &mut Window) {
    let mut step = 16. * v.zoom;
    while step < 10. {
        step *= 2.;
    }
    let dot = alpha(p.fg4, if p.dark { 0.55 } else { 0.5 });
    let (w, h) = (f32::from(bounds.size.width), f32::from(bounds.size.height));
    let ox = v.pan.x.rem_euclid(step);
    let oy = v.pan.y.rem_euclid(step);
    let s = px(1.2);
    let mut y = oy;
    while y < h {
        let mut x = ox;
        while x < w {
            window.paint_quad(fill(Bounds { origin: point(bounds.origin.x + px(x - 0.6), bounds.origin.y + px(y - 0.6)), size: size(s, s) }, dot));
            x += step;
        }
        y += step;
    }
}

impl DiagramsPage {
    fn view(&self) -> (f32, Point<f32>) {
        (self.zoom, self.pan)
    }

    /// Window position → diagram units.
    pub(super) fn to_doc(&self, pos: Point<Pixels>) -> (f32, f32) {
        let b = self.bounds.get();
        ((f32::from(pos.x - b.origin.x) - self.pan.x) / self.zoom, (f32::from(pos.y - b.origin.y) - self.pan.y) / self.zoom)
    }

    pub(super) fn hit(&self, at: (f32, f32), pins: bool) -> Hit {
        let Some(doc) = &self.doc else { return Hit::None };
        let scene = &self.scene;
        let tol = 6. / self.zoom;
        if pins {
            for n in doc.nodes.iter().filter(|n| matches!(n.node_type.as_str(), "part" | "ip")) {
                let Some(r) = scene.box_of(&n.id) else { continue };
                for p in hw::pin_box(n).pins {
                    let (dx, dy) = match p.side {
                        hw::Side::L => (-PIN_STUB, 0.),
                        hw::Side::R => (PIN_STUB, 0.),
                        hw::Side::T => (0., -PIN_STUB),
                        hw::Side::B => (0., PIN_STUB),
                    };
                    let (x, y) = (r.x + p.x + dx / 2., r.y + p.y + dy / 2.);
                    if (x - at.0).abs() <= PIN_STUB / 2. + tol && (y - at.1).abs() <= tol + 2. || (x - at.0).abs() <= tol + 2. && (y - at.1).abs() <= PIN_STUB / 2. + tol {
                        return Hit::Pin(n.id.clone(), p.name);
                    }
                }
            }
        }
        for (id, r, frame, _) in scene.boxes.iter().rev() {
            if !frame && r.contains(at.0, at.1) {
                return Hit::Node(id.clone());
            }
        }
        // sequence lifelines
        if doc.kind() == Kind::UmlSequence {
            for (id, r, _, _) in &scene.boxes {
                if (r.center().0 - at.0).abs() <= tol + 2. && at.1 > r.bottom() && at.1 < scene.extent.bottom() {
                    return Hit::Node(id.clone());
                }
            }
        }
        for (i, rt) in scene.routes.iter().enumerate() {
            if let Some(c) = rt.label_at
                && (c.0 - at.0).abs() <= rt.label_size.0 / 2. + 2.
                && (c.1 - at.1).abs() <= rt.label_size.1 / 2. + 2.
            {
                return Hit::Edge(i);
            }
        }
        let mut best: Option<(f32, usize)> = None;
        for (i, rt) in scene.routes.iter().enumerate() {
            if rt.pts.len() < 2 {
                continue;
            }
            let d = rt.distance(at);
            if d <= tol && best.is_none_or(|b| d < b.0) {
                best = Some((d, i));
            }
        }
        if let Some((_, i)) = best {
            return Hit::Edge(i);
        }
        let mut frames: Vec<&(String, Rect, bool, usize)> = scene.boxes.iter().filter(|b| b.2).collect();
        frames.sort_by_key(|b| std::cmp::Reverse(b.3));
        for (id, r, _, _) in frames {
            let header = at.0 >= r.x && at.0 <= r.right() && at.1 >= r.y && at.1 <= r.y + 32.;
            let border = r.inflate(tol).contains(at.0, at.1) && !r.inflate(-tol).contains(at.0, at.1);
            if header || border {
                return Hit::Frame(id.clone());
            }
        }
        Hit::None
    }

    fn mouse_down(&mut self, ev: &MouseDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        if self.menu.is_some() && !matches!(self.menu, Some(Menu::Field(_))) {
            self.menu = None;
        }
        let at = self.to_doc(ev.position);
        if self.tool == Tool::Hand || self.space_down || ev.button == MouseButton::Middle {
            self.drag = Some(Drag::Pan { mouse: ev.position, start: self.pan });
            cx.notify();
            return;
        }
        let seq = self.doc.as_ref().is_some_and(|d| d.kind() == Kind::UmlSequence);
        let hw_kind = self.doc.as_ref().is_some_and(|d| d.kind().is_hardware());
        let hit = self.hit(at, self.tool == Tool::Connect && hw_kind);
        if self.tool == Tool::Connect {
            match hit {
                Hit::Node(id) | Hit::Frame(id) => self.drag = Some(Drag::Connect { from: id, pin: None, to: at }),
                Hit::Pin(id, pin) => self.drag = Some(Drag::Connect { from: id, pin: Some(pin), to: at }),
                _ => self.drag = Some(Drag::Pan { mouse: ev.position, start: self.pan }),
            }
            cx.notify();
            return;
        }
        let shift = ev.modifiers.shift;
        match hit {
            Hit::Node(id) | Hit::Frame(id) | Hit::Pin(id, _) => {
                if shift {
                    let mut s = self.sel.clone();
                    match s.nodes.iter().position(|x| *x == id) {
                        Some(i) => {
                            s.nodes.remove(i);
                        }
                        None => s.nodes.push(id.clone()),
                    }
                    self.select(s, window, cx);
                } else if !self.sel.nodes.contains(&id) {
                    self.select(Sel::node(&id), window, cx);
                }
                if ev.click_count >= 2
                    && let Some(input) = self.inputs.get("label")
                {
                    let f = input.read(cx).focus_handle(cx);
                    window.focus(&f, cx);
                }
                if !seq && let Some(doc) = &self.doc {
                    let mut ids: Vec<String> = self.sel.nodes.clone();
                    for id in self.sel.nodes.clone() {
                        if doc.node(&id).is_some_and(is_container) {
                            ids.extend(diagrams::members_of(doc, &id));
                        }
                    }
                    ids.sort();
                    ids.dedup();
                    let start: Vec<(String, Pos)> = ids.iter().filter_map(|id| doc.node(id).and_then(|n| n.position.map(|p| (id.clone(), p)))).collect();
                    self.drag = Some(Drag::Move { mouse: ev.position, start, moved: false, before: Box::new(doc.clone()) });
                }
            }
            Hit::Edge(i) => {
                if shift {
                    let mut s = self.sel.clone();
                    match s.edges.iter().position(|x| *x == i) {
                        Some(k) => {
                            s.edges.remove(k);
                        }
                        None => s.edges.push(i),
                    }
                    self.select(s, window, cx);
                } else {
                    self.select(Sel::edge(i), window, cx);
                }
            }
            Hit::None => {
                if !shift {
                    self.select(Sel::default(), window, cx);
                }
                self.drag = Some(Drag::Marquee { from: at, to: at, add: shift });
            }
        }
        cx.notify();
    }

    fn mouse_move(&mut self, ev: &MouseMoveEvent, cx: &mut Context<Self>) {
        let at = self.to_doc(ev.position);
        let zoom = self.zoom;
        let Some(drag) = self.drag.as_mut() else { return };
        match drag {
            Drag::Pan { mouse, start } => {
                self.user_view = true;
                self.pan = point(start.x + f32::from(ev.position.x - mouse.x), start.y + f32::from(ev.position.y - mouse.y));
            }
            Drag::Marquee { to, .. } | Drag::Connect { to, .. } => *to = at,
            Drag::Move { mouse, start, moved, .. } => {
                let dx = f32::from(ev.position.x - mouse.x) / zoom;
                let dy = f32::from(ev.position.y - mouse.y) / zoom;
                if !*moved && dx.abs() + dy.abs() < 3. / zoom {
                    return;
                }
                *moved = true;
                let start = start.clone();
                let (dx, dy, guides) = self.snapped(&start, dx, dy, !ev.modifiers.alt);
                self.guides = guides;
                if let Some(doc) = self.doc.as_mut() {
                    for (id, p) in &start {
                        if let Some(n) = doc.node_mut(id) {
                            n.position = Some(Pos { x: (p.x + dx).round(), y: (p.y + dy).round() });
                        }
                    }
                    // frames that are not moved but hold moved members grow with them
                    let moved_ids: Vec<&String> = start.iter().map(|s| &s.0).collect();
                    let refit: std::collections::HashSet<String> = parent_map(doc).iter().filter(|(c, f)| moved_ids.contains(c) && !moved_ids.contains(f)).map(|(_, f)| f.clone()).collect();
                    if !refit.is_empty() {
                        let mut ancestors = refit.clone();
                        let pm = parent_map(doc);
                        for f in &refit {
                            let mut p = pm.get(f);
                            while let Some(x) = p {
                                if !ancestors.insert(x.clone()) {
                                    break;
                                }
                                p = pm.get(x);
                            }
                        }
                        diagrams::layout::fit_frames(doc, Some(&ancestors));
                    }
                }
                self.rebuild();
            }
        }
        cx.notify();
    }

    /// The move (dx, dy) snapped to other boxes' edges / centres (or the grid), with the guides to draw.
    fn snapped(&self, start: &[(String, Pos)], dx: f32, dy: f32, on: bool) -> (f32, f32, Vec<(bool, f32)>) {
        if !on || start.is_empty() {
            return (dx, dy, vec![]);
        }
        let Some(doc) = &self.doc else { return (dx, dy, vec![]) };
        let moving: Vec<&String> = start.iter().map(|s| &s.0).collect();
        let mut group: Option<Rect> = None;
        for (id, p) in start {
            if let Some(n) = doc.node(id) {
                let s = diagrams::size::node_size(n);
                let r = Rect { x: p.x + dx, y: p.y + dy, w: s.w, h: s.h };
                group = Some(group.map_or(r, |g| g.union(&r)));
            }
        }
        let Some(g) = group else { return (dx, dy, vec![]) };
        let tol = 6. / self.zoom;
        let others: Vec<Rect> = self.scene.boxes.iter().filter(|b| !moving.contains(&&b.0) && !b.2).map(|b| b.1).collect();
        let mut best_x: Option<(f32, f32)> = None; // (delta, line)
        let mut best_y: Option<(f32, f32)> = None;
        let gx = [g.x, g.x + g.w / 2., g.right()];
        let gy = [g.y, g.y + g.h / 2., g.bottom()];
        for o in &others {
            for line in [o.x, o.x + o.w / 2., o.right()] {
                for v in gx {
                    let d = line - v;
                    if d.abs() <= tol && best_x.is_none_or(|b| d.abs() < b.0.abs()) {
                        best_x = Some((d, line));
                    }
                }
            }
            for line in [o.y, o.y + o.h / 2., o.bottom()] {
                for v in gy {
                    let d = line - v;
                    if d.abs() <= tol && best_y.is_none_or(|b| d.abs() < b.0.abs()) {
                        best_y = Some((d, line));
                    }
                }
            }
        }
        let mut guides = vec![];
        let fx = match best_x {
            Some((d, line)) => {
                guides.push((true, line));
                dx + d
            }
            None => dx + (snap(g.x, 8.) - g.x),
        };
        let fy = match best_y {
            Some((d, line)) => {
                guides.push((false, line));
                dy + d
            }
            None => dy + (snap(g.y, 8.) - g.y),
        };
        (fx, fy, guides)
    }

    fn mouse_up(&mut self, ev: &MouseUpEvent, window: &mut Window, cx: &mut Context<Self>) {
        let Some(drag) = self.drag.take() else { return };
        self.guides.clear();
        match drag {
            Drag::Move { moved: true, before, start, .. } => {
                let Some(mut next) = self.doc.clone() else { return };
                // a box dropped into (or out of) a frame joins (or leaves) it
                let frames: Vec<(String, Rect)> = next.nodes.iter().filter(|n| is_container(n)).map(|n| (n.id.clone(), diagrams::layout::box_of(n))).collect();
                if !frames.is_empty() {
                    for id in self.sel.nodes.clone() {
                        let Some(node) = next.node(&id).cloned() else { continue };
                        if is_container(&node) || !start.iter().any(|s| s.0 == id) {
                            continue;
                        }
                        let c = diagrams::layout::box_of(&node).center();
                        let own = diagrams::members_of(&next, &id);
                        let inside = frames.iter().filter(|(fid, r)| *fid != id && !own.contains(fid) && r.contains(c.0, c.1)).min_by(|a, b| (a.1.w * a.1.h).partial_cmp(&(b.1.w * b.1.h)).unwrap_or(std::cmp::Ordering::Equal)).map(|f| f.0.clone());
                        let current = parent_map(&next).get(&id).cloned();
                        if inside == current {
                            continue;
                        }
                        for n in next.nodes.iter_mut() {
                            if Some(&n.id) == current.as_ref()
                                && let Some(cs) = n.data.contains.as_mut()
                            {
                                cs.retain(|x| *x != id);
                            }
                            if Some(&n.id) == inside.as_ref() {
                                n.data.contains.get_or_insert_with(Vec::new).push(id.clone());
                            }
                        }
                    }
                    let all: std::collections::HashSet<String> = next.nodes.iter().filter(|n| is_container(n) && n.data.contains.as_ref().is_some_and(|c| !c.is_empty())).map(|n| n.id.clone()).collect();
                    let _ = all;
                }
                self.doc = Some(*before);
                self.commit(next, None, cx);
            }
            Drag::Move { .. } => {}
            Drag::Marquee { from, to, add } => {
                let r = Rect { x: from.0.min(to.0), y: from.1.min(to.1), w: (from.0 - to.0).abs(), h: (from.1 - to.1).abs() };
                if r.w > 2. || r.h > 2. {
                    let mut s = if add { self.sel.clone() } else { Sel::default() };
                    for (id, b, frame, _) in &self.scene.boxes {
                        let hit = if *frame { r.contains(b.x, b.y) && r.contains(b.right(), b.bottom()) } else { r.intersects(b) };
                        if hit && !s.nodes.contains(id) {
                            s.nodes.push(id.clone());
                        }
                    }
                    self.select(s, window, cx);
                }
            }
            Drag::Connect { from, pin, to } => {
                let hw_kind = self.doc.as_ref().is_some_and(|d| d.kind().is_hardware());
                let _ = ev;
                match self.hit(to, hw_kind) {
                    Hit::Node(id) | Hit::Frame(id) => self.connect(from, id, pin, None, window, cx),
                    Hit::Pin(id, p) => self.connect(from, id, pin, Some(p), window, cx),
                    _ => {}
                }
            }
            Drag::Pan { .. } => {}
        }
        self.rebuild();
        cx.notify();
    }

    fn on_scroll(&mut self, ev: &ScrollEvent, cx: &mut Context<Self>) {
        let d = ev.delta.pixel_delta(px(20.));
        if ev.modifiers.control || ev.modifiers.platform {
            let b = self.bounds.get();
            let anchor = point(f32::from(ev.position.x - b.origin.x), f32::from(ev.position.y - b.origin.y));
            let f = (-f32::from(d.y) * 0.0025).exp().clamp(0.5, 2.);
            self.zoom_at(f, Some(anchor), cx);
        } else {
            self.user_view = true;
            self.pan = point(self.pan.x + f32::from(d.x), self.pan.y + f32::from(d.y));
            cx.notify();
        }
    }

    pub(super) fn canvas_view(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let b = self.bounds.get();
        let size_now = (f32::from(b.size.width), f32::from(b.size.height));
        if size_now.0 > 0. {
            if self.fit_pending || (!self.user_view && size_now != self.fitted) {
                self.fit(cx);
                self.fitted = size_now;
            }
        } else if self.fit_pending {
            window.request_animation_frame();
        }
        let scene = self.scene.clone();
        let (zoom, pan) = self.view();
        let bounds_cell = self.bounds.clone();
        // overlays: selection, marquee, guides, connect preview
        let sel_boxes: Vec<Rect> = self.sel.nodes.iter().filter_map(|id| scene.box_of(id)).collect();
        let sel_routes: Vec<diagrams::route::Route> = self.sel.edges.iter().filter_map(|&i| scene.routes.get(i).cloned()).collect();
        let marquee = match &self.drag {
            Some(Drag::Marquee { from, to, .. }) => Some(Rect { x: from.0.min(to.0), y: from.1.min(to.1), w: (from.0 - to.0).abs(), h: (from.1 - to.1).abs() }),
            _ => None,
        };
        let connect = match &self.drag {
            Some(Drag::Connect { from, to, .. }) => scene.box_of(from).map(|r| (r.center(), *to)),
            _ => None,
        };
        let guides = self.guides.clone();
        let painter = canvas(
            move |bounds, window, _| {
                if bounds_cell.get().size != bounds.size {
                    window.refresh();
                }
                bounds_cell.set(bounds);
                bounds
            },
            move |_, bounds, window, cx| {
                let v = View { zoom, pan, origin: bounds.origin };
                window.with_content_mask(Some(ContentMask { bounds }), |window| {
                    paint_grid(bounds, &v, &p, window);
                    paint_scene(&scene, &v, &p, window, cx);
                    let accent = p.accent;
                    for r in &sel_boxes {
                        let b = v.rect(&r.inflate(3. / zoom));
                        window.paint_quad(quad(b, px(9.), transparent_black(), px(1.5), accent, BorderStyle::Solid));
                        for (x, y) in [(r.x, r.y), (r.right(), r.y), (r.x, r.bottom()), (r.right(), r.bottom())] {
                            let c = v.pt((x, y));
                            let hb = Bounds { origin: point(c.x - px(4.), c.y - px(4.)), size: size(px(8.), px(8.)) };
                            window.paint_quad(quad(hb, px(2.), p.sheet, px(1.5), accent, BorderStyle::Solid));
                        }
                    }
                    for rt in &sel_routes {
                        let segs = if rt.curve && rt.pts.len() == 4 {
                            vec![Seg::Move(rt.pts[0]), Seg::Cubic(rt.pts[1], rt.pts[2], rt.pts[3])]
                        } else {
                            cosmo_core::diagrams::scene::rounded(&rt.pts, 7.)
                        };
                        stroke_path(&segs, &v, &Stroke { paint: Paint { ink: Ink::Accent, alpha: 1. }, width: 2.4, dash: None }, &p, window);
                    }
                    if let Some(m) = marquee {
                        window.paint_quad(quad(v.rect(&m), px(2.), alpha(accent, 0.08), px(1.), accent, BorderStyle::Solid));
                    }
                    for (vertical, at) in &guides {
                        let mut pb = PathBuilder::stroke(px(1.)).dash_array(&[px(4.), px(3.)]);
                        if *vertical {
                            let x = bounds.origin.x + px(at * zoom + pan.x);
                            pb.move_to(point(x, bounds.origin.y));
                            pb.line_to(point(x, bounds.origin.y + bounds.size.height));
                        } else {
                            let y = bounds.origin.y + px(at * zoom + pan.y);
                            pb.move_to(point(bounds.origin.x, y));
                            pb.line_to(point(bounds.origin.x + bounds.size.width, y));
                        }
                        if let Ok(path) = pb.build() {
                            window.paint_path(path, p.lanes[3]);
                        }
                    }
                    if let Some((a, b)) = connect {
                        let mut pb = PathBuilder::stroke(px(1.6)).dash_array(&[px(5.), px(4.)]);
                        pb.move_to(v.pt(a));
                        pb.line_to(v.pt(b));
                        if let Ok(path) = pb.build() {
                            window.paint_path(path, accent);
                        }
                    }
                });
            },
        )
        .absolute()
        .inset_0();

        // vendor icons (full colour) as images over the canvas
        let images: Vec<AnyElement> = self
            .scene
            .items
            .iter()
            .filter_map(|it| match it {
                Prim::Icon { r, icon: Icon::File(path), .. } => Some(
                    img(path.clone())
                        .absolute()
                        .left(px(r.x * zoom + pan.x))
                        .top(px(r.y * zoom + pan.y))
                        .w(px(r.w * zoom))
                        .h(px(r.h * zoom))
                        .object_fit(ObjectFit::Contain)
                        .into_any_element(),
                ),
                _ => None,
            })
            .collect();

        let cursor_grab = self.tool == Tool::Hand || self.space_down || matches!(self.drag, Some(Drag::Pan { .. }));
        let connecting = self.tool == Tool::Connect;
        let seq = self.doc.as_ref().is_some_and(|d| d.kind() == Kind::UmlSequence);
        let empty = self.doc.as_ref().is_some_and(|d| d.nodes.is_empty());
        div()
            .id("diagram-canvas")
            .relative()
            .size_full()
            .overflow_hidden()
            .bg(p.sheet)
            .when(cursor_grab, |d| d.cursor_grab())
            .when(connecting, |d| d.cursor_crosshair())
            .on_mouse_down(MouseButton::Left, cx.listener(|this, ev: &MouseDownEvent, window, cx| this.mouse_down(ev, window, cx)))
            .on_mouse_down(MouseButton::Middle, cx.listener(|this, ev: &MouseDownEvent, window, cx| this.mouse_down(ev, window, cx)))
            .on_mouse_move(cx.listener(|this, ev: &MouseMoveEvent, _, cx| this.mouse_move(ev, cx)))
            .on_mouse_up(MouseButton::Left, cx.listener(|this, ev: &MouseUpEvent, window, cx| this.mouse_up(ev, window, cx)))
            .on_mouse_up(MouseButton::Middle, cx.listener(|this, ev: &MouseUpEvent, window, cx| this.mouse_up(ev, window, cx)))
            .on_mouse_up_out(MouseButton::Left, cx.listener(|this, ev: &MouseUpEvent, window, cx| this.mouse_up(ev, window, cx)))
            .on_scroll(cx.listener(|this, ev: &ScrollEvent, _, cx| this.on_scroll(ev, cx)))
            .child(painter)
            .children(images)
            .when(empty, |d| d.child(div().absolute().inset_0().flex().items_center().justify_center().child(muted(t("diagrams.empty_hint"), cx))))
            .child(self.tool_strip(seq, cx))
            .child(self.zoom_pill(cx))
            .child(self.ask_bar(cx))
            .children(self.top_banner(cx))
            .into_any_element()
    }

    fn tool_button(&self, id: &'static str, icon: IconName, tip: String, on: bool, cx: &mut Context<Self>) -> Stateful<Div> {
        let p = pal(cx);
        icon_button_sized(id, icon, tip, 28., 15., cx).when(on, |d| d.bg(p.accent_soft).text_color(p.accent_text))
    }

    fn tool_strip(&self, seq: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let kind = self.doc.as_ref().map(|d| d.kind()).unwrap_or(Kind::HighLevel);
        let add_items: Vec<AnyElement> = kind
            .rules()
            .0
            .iter()
            .map(|&nt| {
                menu_row(SharedString::from(format!("add-{nt}")), Some(ico(super::node_icon(nt), 14., p.fg3).into_any_element()), t(&format!("dnode.{nt}")), None, false, cx)
                    .on_click(cx.listener(move |this, _, w, cx| this.add_node(nt, w, cx)))
                    .into_any_element()
            })
            .collect();
        let strip = col()
            .p(px(4.))
            .gap(px(2.))
            .rounded(px(10.))
            .bg(p.raised)
            .shadow(p.pop_shadow())
            .child(self.tool_button("t-select", IconName::MousePointer2, format!("{} · V", t("diagrams.tool_select")), self.tool == Tool::Select, cx).on_click(cx.listener(|this, _, _, cx| {
                this.tool = Tool::Select;
                cx.notify();
            })))
            .child(self.tool_button("t-hand", IconName::Hand, format!("{} · H", t("diagrams.tool_hand")), self.tool == Tool::Hand, cx).on_click(cx.listener(|this, _, _, cx| {
                this.tool = Tool::Hand;
                cx.notify();
            })))
            .child(
                col()
                    .child(self.tool_button("t-add", IconName::Square, t("diagrams.add"), self.menu == Some(Menu::Add), cx).on_click(cx.listener(|this, _, _, cx| {
                        this.menu = if this.menu == Some(Menu::Add) { None } else { Some(Menu::Add) };
                        cx.notify();
                    })))
                    .when(self.menu == Some(Menu::Add), |d| d.child(menu_w(add_items, 200., Self::close_menu(cx), cx))),
            )
            .child(self.tool_button("t-connect", IconName::Spline, format!("{} · C", t("diagrams.connect")), self.tool == Tool::Connect, cx).on_click(cx.listener(|this, _, _, cx| {
                this.tool = if this.tool == Tool::Connect { Tool::Select } else { Tool::Connect };
                cx.notify();
            })))
            .when(seq, |d| d.child(self.tool_button("t-message", IconName::MoveRight, t("diagrams.add_message"), false, cx).on_click(cx.listener(|this, _, w, cx| this.add_message(w, cx)))))
            .when(!seq, |d| d.child(self.tool_button("t-note", IconName::Type, t("dnode.note"), false, cx).on_click(cx.listener(|this, _, w, cx| this.add_node("note", w, cx)))))
            .child(div().h(px(1.)).mx(px(4.)).my(px(2.)).bg(p.line))
            .when(!seq, |d| d.child(self.tool_button("t-arrange", IconName::WandSparkles, t("diagrams.arrange"), false, cx).on_click(cx.listener(|this, _, _, cx| this.arrange(cx)))))
            .child(self.tool_button("t-undo", IconName::Undo2, format!("{} · Ctrl Z", t("diagrams.undo")), false, cx).when(self.undo.is_empty(), |d| d.opacity(0.4)).on_click(cx.listener(|this, _, _, cx| this.undo(cx))));
        div().absolute().top(px(16.)).left(px(16.)).on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation()).child(strip).into_any_element()
    }

    fn zoom_pill(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let pill = row()
            .h(px(36.))
            .px(px(4.))
            .gap(px(2.))
            .rounded(px(10.))
            .bg(p.raised)
            .shadow(p.pop_shadow())
            .child(icon_button_sized("z-out", IconName::Minus, t("diagrams.zoom_out"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.zoom_at(1. / 1.2, None, cx))))
            .child(
                div()
                    .id("z-reset")
                    .w(px(48.))
                    .text_center()
                    .text_size(px(12.))
                    .font_family(crate::fonts::MONO)
                    .text_color(p.fg2)
                    .cursor_pointer()
                    .child(format!("{:.0}%", self.zoom * 100.))
                    .on_click(cx.listener(|this, _, _, cx| {
                        let z = 1. / this.zoom;
                        this.zoom_at(z, None, cx);
                    })),
            )
            .child(icon_button_sized("z-in", IconName::Plus, t("diagrams.zoom_in"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.zoom_at(1.2, None, cx))))
            .child(div().w(px(1.)).h(px(18.)).mx(px(2.)).bg(p.line))
            .child(icon_button_sized("z-fit", IconName::Scan, t("diagrams.fit"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.fit(cx))));
        div().absolute().bottom(px(16.)).left(px(16.)).on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation()).child(pill).into_any_element()
    }

    fn ask_bar(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let runs: Vec<_> = self.state.read(cx).runs.iter().filter(|r| r.state.is_live()).cloned().collect();
        let default_agent = self.state.read(cx).config.oneshot_provider().kind;
        let target_glyph = match &self.ask_target {
            AskTarget::Run(id) => runs.iter().find(|r| r.id == *id).map(|r| agent_glyph(r.agent, 16., cx)).unwrap_or_else(|| agent_glyph(default_agent, 16., cx)),
            _ => agent_glyph(default_agent, 16., cx),
        };
        let mut items = vec![menu_label(t("diagrams.ask_to"), cx)];
        for r in runs {
            let id = r.id.clone();
            items.push(
                menu_row(SharedString::from(format!("ask-{}", r.id)), Some(agent_glyph(r.agent, 14., cx)), r.title.clone(), None, self.ask_target == AskTarget::Run(r.id.clone()), cx)
                    .on_click(cx.listener(move |this, _, w, cx| this.send_ask(AskTarget::Run(id.clone()), w, cx)))
                    .into_any_element(),
            );
        }
        items.push(menu_sep(cx));
        items.push(
            menu_row("ask-new", Some(ico(IconName::Plus, 14., p.fg3).into_any_element()), t("task.new"), None, self.ask_target == AskTarget::NewTask, cx)
                .on_click(cx.listener(|this, _, w, cx| this.send_ask(AskTarget::NewTask, w, cx)))
                .into_any_element(),
        );
        items.push(
            menu_row("ask-quick", Some(ico(IconName::Zap, 14., p.fg3).into_any_element()), t("diagrams.ask_quick"), None, self.ask_target == AskTarget::Quick, cx)
                .on_click(cx.listener(|this, _, w, cx| this.send_ask(AskTarget::Quick, w, cx)))
                .into_any_element(),
        );
        let scope = if self.sel.is_empty() { t("diagrams.ask_placeholder") } else { t("diagrams.ask_selection") };
        let _ = scope;
        let bar = row()
            .w(px(520.))
            .h(px(44.))
            .pl(px(12.))
            .pr(px(6.))
            .gap(px(8.))
            .rounded(px(12.))
            .bg(p.raised)
            .shadow(p.composer_shadow())
            .child(ico(IconName::Sparkles, 15., p.fg3))
            .child(div().flex_1().min_w_0().child(Input::new(&self.ask).appearance(false)))
            .child(
                col()
                    .child(
                        div()
                            .id("ask-target")
                            .h(px(28.))
                            .px(px(6.))
                            .flex()
                            .flex_row()
                            .items_center()
                            .gap(px(4.))
                            .rounded(px(6.))
                            .cursor_pointer()
                            .hover(|s| s.bg(p.hover))
                            .child(target_glyph)
                            .child(ico(IconName::ChevronDown, 11., p.fg4))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.menu = if this.menu == Some(Menu::Ask) { None } else { Some(Menu::Ask) };
                                cx.notify();
                            })),
                    )
                    .when(self.menu == Some(Menu::Ask), |d| d.child(menu_w(items, 260., Self::close_menu(cx), cx))),
            )
            .child(
                div()
                    .id("ask-send")
                    .size(px(30.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(8.))
                    .bg(p.accent)
                    .cursor_pointer()
                    .hover(|s| s.bg(p.accent_hover))
                    .child(ico(IconName::ArrowUp, 15., p.accent_fg))
                    .on_click(cx.listener(|this, _, w, cx| {
                        let target = this.ask_target.clone();
                        this.send_ask(target, w, cx);
                    })),
            );
        div()
            .absolute()
            .bottom(px(16.))
            .left_0()
            .right_0()
            .flex()
            .justify_center()
            .child(div().on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation()).child(bar))
            .into_any_element()
    }

    fn top_banner(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let content: AnyElement = if let Some(b) = self.busy.clone() {
            row().gap(px(10.)).child(busy(b, cx)).into_any_element()
        } else if let Some((mode, _)) = &self.auto {
            let text = if *mode == diagrams::layout::ArrangeMode::Full { t("diagrams.auto_full") } else { t("diagrams.auto_frames") };
            row()
                .gap(px(10.))
                .child(ico(IconName::LayoutGrid, 14., p.accent_text))
                .child(div().text_size(px(12.5)).text_color(p.fg2).child(text))
                .child(btn("auto-keep", t("diagrams.keep"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.keep_arranged(cx))))
                .child(btn("auto-original", t("diagrams.original"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    if let Some((_, original)) = this.auto.take() {
                        this.doc = Some(original);
                        this.rebuild();
                        this.fit_pending = true;
                    }
                    cx.notify();
                })))
                .into_any_element()
        } else if self.tool == Tool::Connect {
            row().gap(px(8.)).child(ico(IconName::Spline, 14., p.accent_text)).child(div().text_size(px(12.5)).text_color(p.fg2).child(t("diagrams.connect_hint"))).into_any_element()
        } else {
            return None;
        };
        let _ = Rc::new(());
        Some(
            div()
                .absolute()
                .top(px(16.))
                .left_0()
                .right_0()
                .flex()
                .justify_center()
                .child(row().h(px(40.)).px(px(12.)).rounded(px(10.)).bg(p.raised).shadow(p.pop_shadow()).on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation()).child(content))
                .into_any_element(),
        )
    }
}
