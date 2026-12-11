//! UML sequence diagrams, drawn from their order: participants left to
//! right in file order, messages top to bottom by `data.order`, activation
//! bars for calls that are being served, combined fragments (alt / else /
//! opt / loop / par) as labelled boxes, notes to the right.

use super::layout::Rect;
use super::route::Route;
use super::scene::{Align, B, Icon, Ink, Scene, Seg, Weight, dashed, draw_head, Head, ink, line, tint};
use super::text::{truncate, width};
use super::{Diagram, sorted_messages};
use std::collections::HashMap;

const PAD: f32 = 40.;
const HEAD_Y: f32 = 20.;
const HEAD_H: f32 = 48.;
const TOP: f32 = 130.;
const ROW: f32 = 46.;
const ACT_W: f32 = 10.;

fn r(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect { x, y, w, h }
}

pub struct Geometry {
    /// participant id → lifeline x
    pub x: HashMap<String, f32>,
    pub col: f32,
    /// message index (edge index) → y
    pub y: HashMap<usize, f32>,
    pub bottom: f32,
}

pub fn geometry(d: &Diagram) -> Geometry {
    let parts: Vec<&super::Node> = d.nodes.iter().filter(|n| n.node_type != "note").collect();
    let widest = parts.iter().map(|n| width(&n.label, 12.5, false, true)).fold(0., f32::max);
    let col = (widest + 60.).clamp(190., 300.);
    let x: HashMap<String, f32> = parts.iter().enumerate().map(|(i, n)| (n.id.clone(), PAD + i as f32 * col + col / 2.)).collect();
    let mut y = HashMap::new();
    let mut at = TOP;
    for i in sorted_messages(d) {
        let e = &d.edges[i];
        let fragment_head = e.data.fragment.is_some();
        let _ = fragment_head;
        y.insert(i, at);
        at += if e.source == e.target { ROW + 18. } else { ROW };
    }
    Geometry { x, col, y, bottom: at + 10. }
}

pub fn build(d: &Diagram) -> Scene {
    let g = geometry(d);
    let mut b = B { items: vec![] };
    let mut boxes = vec![];
    let msgs = sorted_messages(d);
    let parts: Vec<&super::Node> = d.nodes.iter().filter(|n| n.node_type != "note").collect();
    let bottom = g.bottom.max(TOP + 40.);
    // lifelines and heads
    for p in &parts {
        let px = g.x[&p.id];
        b.seg((px, HEAD_Y + HEAD_H + 4.), (px, bottom), dashed(ink(Ink::Fg4), 1.2, 6., 5.));
        let head = r(px - 80., HEAD_Y, 160., HEAD_H);
        match p.node_type.as_str() {
            "actor" => {
                let s = line(ink(Ink::Fg), 1.6);
                b.ellipse(r(px - 7., HEAD_Y - 6., 14., 14.), Some(ink(Ink::Bg)), Some(s));
                b.seg((px, HEAD_Y + 8.), (px, HEAD_Y + 22.), s);
                b.seg((px - 11., HEAD_Y + 13.), (px + 11., HEAD_Y + 13.), s);
                b.seg((px, HEAD_Y + 22.), (px - 9., HEAD_Y + 33.), s);
                b.seg((px, HEAD_Y + 22.), (px + 9., HEAD_Y + 33.), s);
                b.text(px - 80., HEAD_Y + 35., 160., truncate(&p.label, 12.5, false, true, 160.), 12.5, Weight::Bold, false, ink(Ink::Fg), Align::Center);
            }
            t => {
                let (fill, stroke) = match t {
                    "external-system" => (ink(Ink::Sunk), line(ink(Ink::LineStrong), 1.)),
                    _ => (ink(Ink::Card), line(ink(Ink::LineStrong), 1.)),
                };
                b.rect(head, 8., Some(fill), Some(stroke));
                let icon = match t {
                    "database" => Some("database"),
                    "queue" => Some("rows-3"),
                    "external-system" => Some("globe"),
                    _ => None,
                };
                let ty = if icon.is_some() { HEAD_Y + 8. } else { HEAD_Y + 15. };
                b.text(px - 76., ty, 152., truncate(&p.label, 12.5, false, true, 140.), 12.5, Weight::Bold, false, ink(Ink::Fg), Align::Center);
                if let Some(i) = icon {
                    let name = super::size::type_name(t);
                    let tw = width(&name, 10., false, false);
                    b.icon(r(px - tw / 2. - 9., HEAD_Y + 27., 12., 12.), Icon::Lucide(i), ink(Ink::Fg3));
                    b.text(px - tw / 2. + 6., HEAD_Y + 26., tw + 4., name, 10., Weight::Normal, false, ink(Ink::Fg3), Align::Left);
                }
            }
        }
        boxes.push((p.id.clone(), head, false, 0));
    }
    // activations: a call opens one on its receiver, a reply closes the newest one of the sender
    let mut open: HashMap<String, Vec<f32>> = HashMap::new();
    let mut bars: Vec<(String, f32, f32, usize)> = vec![];
    for &i in &msgs {
        let e = &d.edges[i];
        let y = g.y[&i];
        let ty = e.data.message_type.as_deref().unwrap_or("sync");
        if ty == "reply" {
            if let Some(stack) = open.get_mut(&e.source)
                && let Some(start) = stack.pop()
            {
                bars.push((e.source.clone(), start, y, stack.len()));
            }
        } else if e.source != e.target && matches!(ty, "sync" | "create") {
            open.entry(e.target.clone()).or_default().push(y);
        }
    }
    for (id, stack) in open {
        for (lvl, start) in stack.into_iter().enumerate() {
            bars.push((id.clone(), start, bottom - 14., lvl));
        }
    }
    let bar_at: Vec<(String, f32, f32, f32)> = bars.iter().filter_map(|(id, a, z, lvl)| g.x.get(id).map(|x| (id.clone(), x + *lvl as f32 * 5., *a, *z))).collect();
    for (_, x, a, z) in &bar_at {
        b.rect(r(x - ACT_W / 2., *a - 4., ACT_W, z - a + 8.), 2., Some(ink(Ink::Card)), Some(line(ink(Ink::LineStrong), 1.)));
    }
    // fragments over the lifelines (their labels stay readable): consecutive messages with the same text form one box
    struct Frag {
        label: String,
        from: usize,
        to: usize,
        ids: Vec<String>,
        elses: Vec<(usize, String)>,
    }
    let mut frags: Vec<Frag> = vec![];
    let mut current: Option<String> = None;
    for (k, &i) in msgs.iter().enumerate() {
        let e = &d.edges[i];
        let f = e.data.fragment.clone().filter(|f| !f.trim().is_empty());
        let touching = frags.last().is_some_and(|l| l.to + 1 == k);
        match &f {
            Some(f) if touching && Some(f) == current.as_ref() => {
                let last = frags.last_mut().expect("frag");
                last.to = k;
                last.ids.extend([e.source.clone(), e.target.clone()]);
            }
            Some(f) if touching && f.to_ascii_lowercase().starts_with("else") && frags.last().is_some_and(|l| l.label.to_ascii_lowercase().starts_with("alt")) => {
                let last = frags.last_mut().expect("frag");
                last.to = k;
                last.ids.extend([e.source.clone(), e.target.clone()]);
                last.elses.push((k, f.clone()));
            }
            Some(f) => frags.push(Frag { label: f.clone(), from: k, to: k, ids: vec![e.source.clone(), e.target.clone()], elses: vec![] }),
            None => {}
        }
        current = f;
    }
    let ymsg = |k: usize| g.y.get(&msgs[k]).copied().unwrap_or(TOP);
    for f in &frags {
        let xs: Vec<f32> = f.ids.iter().filter_map(|id| g.x.get(id)).copied().collect();
        if xs.is_empty() {
            continue;
        }
        let x0 = xs.iter().copied().fold(f32::MAX, f32::min) - 80.;
        let x1 = xs.iter().copied().fold(f32::MIN, f32::max) + 80.;
        let y0 = ymsg(f.from) - 32.;
        let y1 = ymsg(f.to) + 20.;
        let stroke = line(ink(Ink::Fg3), 1.2);
        b.rect(r(x0, y0, x1 - x0, y1 - y0), 6., None, Some(stroke));
        let (kw, rest) = f.label.split_once(' ').map(|(a, b)| (a.to_string(), b.to_string())).unwrap_or((f.label.clone(), String::new()));
        let tab = width(&kw, 11., false, true) + 18.;
        b.poly(&[(x0, y0), (x0 + tab + 8., y0), (x0 + tab + 8., y0 + 10.), (x0 + tab, y0 + 18.), (x0, y0 + 18.)], true, Some(ink(Ink::Sunk)), None);
        b.poly(&[(x0, y0 + 18.), (x0 + tab, y0 + 18.), (x0 + tab + 8., y0 + 10.), (x0 + tab + 8., y0)], false, None, Some(stroke));
        b.text(x0 + 6., y0 + 2., tab, kw, 11., Weight::Bold, false, ink(Ink::Fg2), Align::Left);
        if !rest.is_empty() {
            let rw = width(&rest, 11., false, false).min(x1 - x0 - tab - 20.);
            b.rect(r(x0 + tab + 13., y0 + 2., rw + 6., 15.), 3., Some(ink(Ink::Bg)), None);
            b.text(x0 + tab + 16., y0 + 2., x1 - x0 - tab - 20., truncate(&rest, 11., false, false, x1 - x0 - tab - 20.), 11., Weight::Normal, false, ink(Ink::Fg3), Align::Left);
        }
        for (k, label) in &f.elses {
            let y = ymsg(*k) - 28.;
            b.seg((x0, y), (x1, y), dashed(ink(Ink::Fg3), 1.2, 6., 4.));
            let t = label.trim_start_matches(|c: char| c.is_alphabetic()).trim();
            let lw = width(label, 11., false, false);
            b.rect(r(x0 + 5., y + 3., lw + 6., 15.), 3., Some(ink(Ink::Bg)), None);
            b.text(x0 + 8., y + 3., x1 - x0 - 16., if t.is_empty() { "else".to_string() } else { t.to_string() }, 11., Weight::Normal, false, ink(Ink::Fg3), Align::Left);
        }
    }
    // the x of a message end: the edge of the participant's activation bar at that y
    let edge_x = |id: &str, y: f32, toward: f32| -> f32 {
        let base = g.x.get(id).copied().unwrap_or(0.);
        let bar = bar_at.iter().filter(|(bid, _, a, z)| bid == id && y >= a - 4.5 && y <= z + 4.5).map(|b| b.1).fold(None, |acc: Option<f32>, x| Some(acc.map_or(x, |m: f32| m.max(x))));
        match bar {
            Some(bx) => {
                if toward > bx { bx + ACT_W / 2. } else { bx - ACT_W / 2. }
            }
            None => base,
        }
    };
    // messages
    let mut routes = vec![Route::default(); d.edges.len()];
    for (k, &i) in msgs.iter().enumerate() {
        let e = &d.edges[i];
        let y = g.y[&i];
        let ty = e.data.message_type.as_deref().unwrap_or("sync");
        let stroke = match ty {
            "reply" | "create" => dashed(ink(Ink::Edge), 1.4, 6., 4.),
            _ => line(ink(Ink::Edge), 1.4),
        };
        let head = if ty == "sync" { Head::Filled } else { Head::Open };
        let label = format!("{}. {}{}", k + 1, e.label(), e.data.guard.as_ref().map(|g| format!(" [{}]", g.trim_matches(['[', ']']))).unwrap_or_default());
        let label = if ty == "create" { format!("{label} «create»") } else { label };
        let (Some(&x1), Some(&x2)) = (g.x.get(&e.source), g.x.get(&e.target)) else { continue };
        if e.source == e.target {
            let sx = edge_x(&e.source, y, x1 + 100.);
            let pts = vec![(sx, y - 8.), (sx + 44., y - 8.), (sx + 44., y + 14.), (sx + 2., y + 14.)];
            b.path(super::scene::rounded(&pts, 6.), None, Some(stroke));
            draw_head(&mut b, head, (sx + 1., y + 14.), (-1., 0.), &stroke, ink(Ink::Bg));
            b.text(sx + 52., y - 4., g.col - 60., truncate(&label, 11., false, false, g.col - 60.), 11., Weight::Medium, false, ink(Ink::Fg), Align::Left);
            routes[i] = Route { pts, label: Some(label), label_at: Some((sx + 52. + g.col / 2. - 30., y + 3.)), label_size: (g.col - 60., 16.), ..Default::default() };
        } else {
            let sx = edge_x(&e.source, y, x2);
            let tx = edge_x(&e.target, y, x1);
            let dir = if tx > sx { 1. } else { -1. };
            b.seg((sx, y), (tx - dir * if head == Head::Filled { 8. } else { 1. }, y), stroke);
            draw_head(&mut b, head, (tx, y), (dir, 0.), &stroke, ink(Ink::Bg));
            let span = (tx - sx).abs() - 16.;
            let lw = width(&label, 11., false, false).min(span.max(60.));
            let cx = (sx + tx) / 2.;
            b.rect(r(cx - lw / 2. - 4., y - 21., lw + 8., 16.), 3., Some(tint(Ink::Bg, 0.85)), None);
            b.text(cx - lw / 2. - 4., y - 20., lw + 8., truncate(&label, 11., false, false, span.max(60.)), 11., Weight::Medium, false, ink(Ink::Fg), Align::Center);
            routes[i] = Route { pts: vec![(sx, y), (tx, y)], label: Some(label), label_at: Some((cx, y - 13.)), label_size: (lw + 8., 16.), ..Default::default() };
        }
    }
    // notes to the right
    let mut ny = HEAD_Y;
    let right = PAD + parts.len() as f32 * g.col + 20.;
    for n in d.nodes.iter().filter(|n| n.node_type == "note") {
        let s = super::size::node_size(n);
        let rect = r(right, ny, s.w, s.h);
        let f = 12.;
        let (x, y, w, h) = (rect.x, rect.y, rect.w, rect.h);
        b.path(
            vec![Seg::Move((x, y)), Seg::Line((x + w - f, y)), Seg::Line((x + w, y + f)), Seg::Line((x + w, y + h)), Seg::Line((x, y + h)), Seg::Close],
            Some(tint(Ink::Note, 0.16)),
            Some(line(tint(Ink::Note, 0.6), 1.)),
        );
        let text = match n.description.as_deref() {
            Some(desc) if !desc.is_empty() => format!("{}\n{}", n.label, desc),
            _ => n.label.clone(),
        };
        for (i, l) in super::text::wrap(&text, 11., false, false, w - 26., 12).iter().enumerate() {
            b.text(x + 12., y + 12. + i as f32 * 15., w - 24., l.clone(), 11., Weight::Normal, false, ink(Ink::Fg2), Align::Left);
        }
        boxes.push((n.id.clone(), rect, false, 0));
        ny += s.h + 16.;
    }
    let notes = d.nodes.iter().any(|n| n.node_type == "note");
    let mut extent = r(0., 0., if notes { right + 220. } else { PAD * 2. + parts.len() as f32 * g.col }, bottom + 20.);
    for bx in &boxes {
        extent = extent.union(&bx.1);
    }
    Scene { items: b.items, boxes, routes, extent }
}

/// The message order a drop at `y` would give (for moving a message by drag).
pub fn order_at(d: &Diagram, y: f32) -> usize {
    let g = geometry(d);
    let msgs = sorted_messages(d);
    msgs.iter().filter(|i| g.y.get(i).is_some_and(|my| *my < y)).count()
}
