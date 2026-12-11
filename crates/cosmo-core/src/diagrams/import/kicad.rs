//! KiCad netlists (`.net`, KiCad 5–9) and schematics (`.kicad_sch`, KiCad
//! 6–9) → `hw-schematic`. The text is only read; KiCad is not run.
//!
//! The schematic stores geometry, not nets, so connectivity is rebuilt on
//! coordinates as the schematic editor does: pins placed with the symbol's
//! position, rotation and mirror; wire ends, junctions, labels, sheet pins
//! and pins on the same point or on a wire's segment are one node (a
//! union-find); labels join by name (local per sheet, global and power
//! everywhere, hierarchical to the parent's sheet pin); hidden `power_in`
//! pins join the net of their name. Buses are not followed (reported); the
//! wire × point work is bounded by a budget (beyond it, reported).

use super::Warning;
use super::sch::{NetOpts, SExpr, SchEnd, SchImport, SchematicBuilder, is_passive, kid, kids, package_of, parse_sexpr, part_data, part_kind_of, part_number_of, val};
use std::collections::{HashMap, HashSet};

// ---- netlist ---------------------------------------------------------------

/// A KiCad netlist → hw-schematic; None when the text is not one with components.
pub fn parse_netlist(text: &str) -> Option<SchImport> {
    let (tree, _) = parse_sexpr(text, false)?;
    let exp = tree.iter().find(|x| x.head() == Some("export"))?;
    let comps = kids(kid(Some(exp), "components"), "comp");
    if comps.is_empty() {
        return None;
    }
    let mut lib_pins: HashMap<String, HashMap<String, (Option<String>, Option<String>)>> = HashMap::new();
    for lp in kids(kid(Some(exp), "libparts"), "libpart") {
        let mut m = HashMap::new();
        for p in kids(kid(Some(lp), "pins"), "pin") {
            if let Some(num) = val(Some(p), "num") {
                m.insert(num, (val(Some(p), "name"), val(Some(p), "type")));
            }
        }
        lib_pins.insert(format!("{}:{}", val(Some(lp), "lib").unwrap_or_default(), val(Some(lp), "part").unwrap_or_default()), m);
    }
    let mut b = SchematicBuilder::default();
    let mut lib_of: HashMap<String, String> = HashMap::new();
    for c in comps {
        let Some(r) = val(Some(c), "ref") else { continue };
        if is_passive(&r) {
            b.omitted += 1;
            continue;
        }
        let value = val(Some(c), "value").unwrap_or_default();
        let ls = kid(Some(c), "libsource");
        let lib = val(ls, "lib").unwrap_or_default();
        let lib_part = val(ls, "part").unwrap_or_default();
        let desc = val(ls, "description").unwrap_or_default();
        let pn = part_number_of(&value);
        let sheet = kid(Some(c), "sheetpath").and_then(|s| val(Some(s), "names")).unwrap_or_else(|| "/".into());
        let label = if pn.is_some() || value.is_empty() || value == "~" { r.clone() } else { format!("{r} {value}") };
        let kind = part_kind_of(&r, &lib, &format!("{value} {lib_part} {desc} {lib}"));
        let pkg = package_of(val(Some(c), "footprint").as_deref());
        b.add_part(&r, label, (!desc.is_empty()).then_some(desc), part_data(kind, pn, pkg), sheet.trim_matches('/'));
        lib_of.insert(r, format!("{lib}:{lib_part}"));
    }
    if b.parts.is_empty() {
        return None;
    }
    for net in kids(kid(Some(exp), "nets"), "net") {
        let raw = val(Some(net), "name").unwrap_or_default();
        let bare = raw.trim_start_matches('/').to_ascii_lowercase();
        if raw.is_empty() || bare.starts_with("unconnected") || bare.starts_with("no_connect") {
            continue;
        }
        let name = raw.split('/').rfind(|s| !s.is_empty()).unwrap_or(&raw).to_string();
        let mut ends = vec![];
        for nd in kids(Some(net), "node") {
            let r = val(Some(nd), "ref").unwrap_or_default();
            if !b.parts.contains_key(&r) {
                continue;
            }
            let num = val(Some(nd), "pin").unwrap_or_default();
            let lp = lib_of.get(&r).and_then(|l| lib_pins.get(l)).and_then(|m| m.get(&num));
            let pin_name = val(Some(nd), "pinfunction").filter(|s| !s.is_empty()).or_else(|| lp.and_then(|l| l.0.clone())).unwrap_or_else(|| num.clone());
            let mut e = SchEnd::new(&r, &pin_name);
            e.number = Some(Some(num));
            e.ty = val(Some(nd), "pintype").or_else(|| lp.and_then(|l| l.1.clone()));
            ends.push(e);
        }
        b.add_net(&name, ends, NetOpts::none());
    }
    Some(b.result("KiCad".into(), vec![]))
}

// ---- schematic -------------------------------------------------------------

const WIRE_CHECKS_MAX: i64 = 2_000_000;

struct LibPin {
    name: String,
    number: String,
    ty: String,
    hidden: bool,
    x: f64,
    y: f64,
    unit: i64,
    style: i64,
}

struct LibSym {
    pins: Vec<LibPin>,
    power: bool,
    extends: Option<String>,
    description: Option<String>,
}

fn prop(x: Option<&SExpr>, names: &[&str]) -> Option<String> {
    for p in kids(x, "property") {
        let l = p.list()?;
        if let (Some(k), Some(v)) = (l.get(1).and_then(SExpr::atom), l.get(2).and_then(SExpr::atom))
            && names.contains(&k)
        {
            return Some(v.to_string());
        }
    }
    None
}

fn at(x: Option<&SExpr>) -> Option<(f64, f64, f64)> {
    let a = kid(x, "at")?.list()?;
    let n = |i: usize| a.get(i).and_then(SExpr::atom).and_then(|s| s.parse::<f64>().ok());
    Some((n(1)?, n(2)?, n(3).unwrap_or(0.)))
}

fn hidden(p: &SExpr) -> bool {
    p.list().is_some_and(|l| l.iter().any(|x| x.atom() == Some("hide"))) || kid(Some(p), "hide").and_then(|h| h.list()?.get(1)?.atom().map(|s| s == "yes")).unwrap_or(false)
}

fn library(sch: &SExpr) -> HashMap<String, LibSym> {
    let mut out = HashMap::new();
    for sym in kids(kid(Some(sch), "lib_symbols"), "symbol") {
        let name = sym.list().and_then(|l| l.get(1)).and_then(SExpr::atom).unwrap_or("").to_string();
        let mut pins = vec![];
        let mut read = |body: &SExpr, unit: i64, style: i64| {
            for p in kids(Some(body), "pin") {
                let Some(pos) = at(Some(p)) else { continue };
                pins.push(LibPin {
                    name: val(Some(p), "name").unwrap_or_default(),
                    number: val(Some(p), "number").unwrap_or_default(),
                    ty: p.list().and_then(|l| l.get(1)).and_then(SExpr::atom).unwrap_or("unspecified").to_string(),
                    hidden: hidden(p),
                    x: pos.0,
                    y: pos.1,
                    unit,
                    style,
                });
            }
        };
        read(sym, 0, 0);
        for sub in kids(Some(sym), "symbol") {
            let sname = sub.list().and_then(|l| l.get(1)).and_then(SExpr::atom).unwrap_or("");
            let parts: Vec<&str> = sname.rsplitn(3, '_').collect();
            let (unit, style) = if parts.len() == 3 { (parts[1].parse().unwrap_or(0), parts[0].parse().unwrap_or(0)) } else { (0, 0) };
            read(sub, unit, style);
        }
        out.insert(name, LibSym { pins, power: kid(Some(sym), "power").is_some(), extends: val(Some(sym), "extends"), description: prop(Some(sym), &["Description", "ki_description"]) });
    }
    out
}

/// KiCad's symbol transform: rotation then mirror; library Y points up.
fn transform(angle: f64, mirror: Option<&str>) -> impl Fn(f64, f64) -> (f64, f64) {
    let (mut x1, mut y1, mut x2, mut y2) = (1., 0., 0., -1.);
    let mut apply = |t: (f64, f64, f64, f64)| {
        let n = (x1 * t.0 + x2 * t.1, y1 * t.0 + y2 * t.1, x1 * t.2 + x2 * t.3, y1 * t.2 + y2 * t.3);
        (x1, y1, x2, y2) = n;
    };
    let steps = ((angle / 90.).round() as i64).rem_euclid(4);
    for _ in 0..steps {
        apply((0., 1., -1., 0.));
    }
    match mirror {
        Some("x") => apply((1., 0., 0., -1.)),
        Some("y") => apply((-1., 0., 0., 1.)),
        _ => {}
    }
    move |x, y| (x1 * x + y1 * y, x2 * x + y2 * y)
}

#[derive(Default)]
struct Union {
    up: HashMap<String, String>,
}

impl Union {
    fn find(&mut self, k: &str) -> String {
        let mut r = k.to_string();
        let mut guard = 0;
        while let Some(p) = self.up.get(&r) {
            if *p == r || guard > 1_000_000 {
                break;
            }
            r = p.clone();
            guard += 1;
        }
        let mut c = k.to_string();
        while c != r {
            let n = self.up.get(&c).cloned().unwrap_or_else(|| r.clone());
            self.up.insert(c, r.clone());
            c = n;
        }
        self.up.entry(r.clone()).or_insert_with(|| r.clone());
        r
    }
    fn join(&mut self, a: &str, b: &str) {
        let (ra, rb) = (self.find(a), self.find(b));
        if ra != rb {
            self.up.insert(ra, rb);
        }
    }
}

fn q(v: f64) -> i64 {
    (v * 1000.).round() as i64
}

struct PinItem {
    key: String,
    reference: String,
    name: String,
    number: String,
    ty: String,
    drawn: bool,
}
struct Named {
    key: String,
    name: String,
    rank: u8,
}

struct SheetSym {
    file: usize,
    uuid: Option<String>,
    name: String,
    file_name: Option<String>,
    pins: Vec<(String, f64, f64)>,
    child: Option<usize>,
}

/// One or more pasted .kicad_sch files → hw-schematic; None when the text is none.
pub fn parse_schematic(text: &str) -> Option<SchImport> {
    let (tree, balanced) = parse_sexpr(text, true)?;
    let files: Vec<&SExpr> = tree.iter().filter(|x| x.head() == Some("kicad_sch")).collect();
    if files.is_empty() {
        return None;
    }
    let mut warnings = vec![];
    if !balanced {
        warnings.push(Warning::new("unbalanced"));
    }
    let mut lib: HashMap<String, LibSym> = HashMap::new();
    for f in &files {
        for (k, v) in library(f) {
            lib.entry(k).or_insert(v);
        }
    }
    // the sheet tree
    let mut sheets: Vec<SheetSym> = vec![];
    for (fi, f) in files.iter().enumerate() {
        for s in kids(Some(f), "sheet") {
            sheets.push(SheetSym {
                file: fi,
                uuid: val(Some(s), "uuid"),
                name: prop(Some(s), &["Sheetname", "Sheet name"]).unwrap_or_else(|| "?".into()),
                file_name: prop(Some(s), &["Sheetfile", "Sheet file"]),
                pins: kids(Some(s), "pin")
                    .into_iter()
                    .filter_map(|p| {
                        let name = p.list()?.get(1)?.atom()?.to_string();
                        let pos = at(Some(p))?;
                        (!name.is_empty()).then_some((name, pos.0, pos.1))
                    })
                    .collect(),
                child: None,
            });
        }
    }
    let mut parent_of: HashMap<usize, usize> = HashMap::new(); // file → sheet index
    let hier_names: Vec<HashSet<String>> = files.iter().map(|f| kids(Some(f), "hierarchical_label").into_iter().filter_map(|l| l.list()?.get(1)?.atom().map(str::to_string)).collect()).collect();
    for (fi, f) in files.iter().enumerate().skip(1) {
        'found: for sym in kids(Some(f), "symbol") {
            for proj in kids(kid(Some(sym), "instances"), "project") {
                for p in kids(Some(proj), "path") {
                    let last = p.list().and_then(|l| l.get(1)).and_then(SExpr::atom).and_then(|s| s.split('/').rfind(|x| !x.is_empty())).map(str::to_string);
                    if let Some(si) = sheets.iter().position(|x| x.uuid == last && last.is_some() && x.file != fi && x.child.is_none()) {
                        sheets[si].child = Some(fi);
                        parent_of.insert(fi, si);
                        break 'found;
                    }
                }
            }
        }
    }
    for fi in 1..files.len() {
        if parent_of.contains_key(&fi) || hier_names[fi].is_empty() {
            continue;
        }
        let mut best: Option<(usize, usize)> = None;
        for (si, s) in sheets.iter().enumerate() {
            if s.child.is_some() || s.file == fi {
                continue;
            }
            let hit = s.pins.iter().filter(|p| hier_names[fi].contains(&p.0)).count();
            if hit > best.map(|b| b.1).unwrap_or(0) {
                best = Some((si, hit));
            }
        }
        if let Some((si, _)) = best {
            sheets[si].child = Some(fi);
            parent_of.insert(fi, si);
        }
    }
    for s in sheets.iter().filter(|s| s.child.is_none()) {
        warnings.push(Warning::named("sheetMissing", &match &s.file_name {
            Some(f) => format!("{} ({f})", s.name),
            None => s.name.clone(),
        }));
    }
    let sheet_path = |fi: usize| -> String {
        let mut names = vec![];
        let mut cur = fi;
        let mut seen = HashSet::new();
        while let Some(&si) = parent_of.get(&cur) {
            if !seen.insert(cur) {
                break;
            }
            names.push(sheets[si].name.clone());
            cur = sheets[si].file;
        }
        if names.is_empty() {
            return if fi == 0 { String::new() } else { format!("#{}", fi + 1) };
        }
        names.reverse();
        names.join("/")
    };

    let mut u = Union::default();
    let mut pins: Vec<PinItem> = vec![];
    let mut named: Vec<Named> = vec![];
    let mut no_connect: HashSet<String> = HashSet::new();
    struct RefInfo {
        value: String,
        lib_id: String,
        footprint: Option<String>,
        description: Option<String>,
        sheet: String,
    }
    let mut refs: HashMap<String, RefInfo> = HashMap::new();
    let (mut buses, mut missing_lib, mut wires_skipped) = (0usize, 0usize, 0usize);

    for (fi, f) in files.iter().enumerate() {
        let key = |x: f64, y: f64| format!("{fi}|{}|{}", q(x), q(y));
        let mut points: HashMap<String, (i64, i64)> = HashMap::new();
        let mut point = |u: &mut Union, x: f64, y: f64| -> String {
            let k = key(x, y);
            points.insert(k.clone(), (q(x), q(y)));
            u.find(&k);
            k
        };
        buses += kids(Some(f), "bus").len() + kids(Some(f), "bus_entry").len();
        for sym in kids(Some(f), "symbol") {
            let lib_id = val(Some(sym), "lib_id").unwrap_or_default();
            let def = val(Some(sym), "lib_name").and_then(|n| lib.get(&n)).or_else(|| lib.get(&lib_id));
            let pos = at(Some(sym));
            let mut reference = prop(Some(sym), &["Reference"]).unwrap_or_else(|| "?".into());
            if reference.ends_with('?')
                && let Some(inst) = kids(kid(Some(sym), "instances"), "project").into_iter().flat_map(|p| kids(Some(p), "path")).find_map(|p| val(Some(p), "reference"))
            {
                reference = inst;
            }
            let value = prop(Some(sym), &["Value"]).unwrap_or_default();
            let power = def.is_some_and(|d| d.power) || reference.starts_with("#PWR");
            if value == "PWR_FLAG" || reference.to_ascii_uppercase().starts_with("#FLG") {
                continue;
            }
            let Some(def) = def else {
                missing_lib += 1;
                if !power && !reference.starts_with('#') {
                    refs.insert(reference.clone(), RefInfo { value, lib_id, footprint: prop(Some(sym), &["Footprint"]), description: prop(Some(sym), &["Description"]), sheet: sheet_path(fi) });
                }
                continue;
            };
            let Some(pos) = pos else { continue };
            let unit: i64 = val(Some(sym), "unit").and_then(|v| v.parse().ok()).unwrap_or(1);
            let style: i64 = val(Some(sym), "body_style").or_else(|| val(Some(sym), "convert")).and_then(|v| v.parse().ok()).unwrap_or(1);
            let mirror = kid(Some(sym), "mirror").and_then(|m| m.list()?.get(1)?.atom().map(str::to_string));
            let tf = transform(pos.2, mirror.as_deref());
            let mut lib_pins: &Vec<LibPin> = &def.pins;
            if lib_pins.is_empty()
                && let Some(ext) = &def.extends
            {
                let prefix = lib_id.split(':').next().unwrap_or("");
                if let Some(d2) = lib.get(&format!("{prefix}:{ext}")).or_else(|| lib.get(ext)) {
                    lib_pins = &d2.pins;
                }
            }
            let drawn = !power && !reference.starts_with('#') && !is_passive(&reference);
            if !power && !reference.starts_with('#') {
                refs.insert(reference.clone(), RefInfo { value: value.clone(), lib_id: lib_id.clone(), footprint: prop(Some(sym), &["Footprint"]), description: prop(Some(sym), &["Description"]).or(def.description.clone()), sheet: sheet_path(fi) });
            }
            for p in lib_pins {
                if (p.unit != 0 && p.unit != unit) || (p.style != 0 && p.style != style) {
                    continue;
                }
                let (dx, dy) = tf(p.x, p.y);
                let k = point(&mut u, pos.0 + dx, pos.1 + dy);
                if power {
                    named.push(Named { key: k, name: if value.is_empty() { p.name.clone() } else { value.clone() }, rank: 5 });
                } else {
                    if p.hidden && p.ty == "power_in" && !p.name.is_empty() {
                        named.push(Named { key: k.clone(), name: p.name.clone(), rank: 5 });
                    }
                    pins.push(PinItem { key: k, reference: reference.clone(), name: p.name.clone(), number: p.number.clone(), ty: p.ty.clone(), drawn });
                }
            }
        }
        let mut segs: Vec<(i64, i64, i64, i64, String)> = vec![];
        for w in kids(Some(f), "wire") {
            let xy: Vec<(f64, f64)> = kids(kid(Some(w), "pts"), "xy")
                .into_iter()
                .filter_map(|p| {
                    let l = p.list()?;
                    Some((l.get(1)?.atom()?.parse().ok()?, l.get(2)?.atom()?.parse().ok()?))
                })
                .collect();
            for win in xy.windows(2) {
                let a = point(&mut u, win[0].0, win[0].1);
                let b2 = point(&mut u, win[1].0, win[1].1);
                u.join(&a, &b2);
                segs.push((q(win[0].0), q(win[0].1), q(win[1].0), q(win[1].1), a));
            }
        }
        for j in kids(Some(f), "junction") {
            if let Some(p) = at(Some(j)) {
                point(&mut u, p.0, p.1);
            }
        }
        for n in kids(Some(f), "no_connect") {
            if let Some(p) = at(Some(n)) {
                no_connect.insert(point(&mut u, p.0, p.1));
            }
        }
        for (kind, rank) in [("global_label", 4u8), ("label", 3), ("hierarchical_label", 2)] {
            for l in kids(Some(f), kind) {
                if let (Some(p), Some(name)) = (at(Some(l)), l.list().and_then(|x| x.get(1)).and_then(SExpr::atom)) {
                    let k = point(&mut u, p.0, p.1);
                    named.push(Named { key: k, name: name.to_string(), rank });
                }
            }
        }
        for s in sheets.iter().filter(|s| s.file == fi) {
            for (name, x, y) in &s.pins {
                let k = point(&mut u, *x, *y);
                named.push(Named { key: k, name: name.clone(), rank: 1 });
            }
        }
        // points on segments (T-joints, labels and pins on a wire), within one budget
        let mut by_x: HashMap<i64, Vec<String>> = HashMap::new();
        let mut by_y: HashMap<i64, Vec<String>> = HashMap::new();
        for (k, (x, y)) in &points {
            by_x.entry(*x).or_default().push(k.clone());
            by_y.entry(*y).or_default().push(k.clone());
        }
        let mut budget = WIRE_CHECKS_MAX;
        for (x1, y1, x2, y2, a) in &segs {
            let cand: Option<&Vec<String>> = if y1 == y2 { by_y.get(y1) } else if x1 == x2 { by_x.get(x1) } else { None };
            budget -= cand.map(|c| c.len()).unwrap_or(points.len()) as i64;
            if budget < 0 {
                wires_skipped += 1;
                continue;
            }
            match cand {
                Some(c) if y1 == y2 => {
                    for k in c {
                        let x = points[k].0;
                        if x >= *x1.min(x2) && x <= *x1.max(x2) {
                            u.join(a, k);
                        }
                    }
                }
                Some(c) => {
                    for k in c {
                        let y = points[k].1;
                        if y >= *y1.min(y2) && y <= *y1.max(y2) {
                            u.join(a, k);
                        }
                    }
                }
                None => {
                    let len = (((x2 - x1) as f64).powi(2) + ((y2 - y1) as f64).powi(2)).sqrt();
                    for (k, (x, y)) in &points {
                        let cross = ((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) as f64;
                        if len > 0. && cross.abs() / len <= 1. && *x >= *x1.min(x2) && *x <= *x1.max(x2) && *y >= *y1.min(y2) && *y <= *y1.max(y2) {
                            u.join(a, k);
                        }
                    }
                }
            }
        }
    }
    // names join nodes
    for n in &named {
        let fi: usize = n.key.split('|').next().and_then(|s| s.parse().ok()).unwrap_or(0);
        match n.rank {
            r if r >= 4 => u.join(&n.key, &format!("G|{}", n.name)),
            3 => u.join(&n.key, &format!("L|{fi}|{}", n.name)),
            2 => {
                u.join(&n.key, &format!("H|{fi}|{}", n.name));
                if let Some(&si) = parent_of.get(&fi)
                    && let Some(sp) = sheets[si].pins.iter().find(|p| p.0 == n.name)
                {
                    u.join(&n.key, &format!("{}|{}|{}", sheets[si].file, q(sp.1), q(sp.2)));
                }
            }
            _ => {}
        }
    }
    // nets
    struct Group {
        pins: Vec<usize>,
        names: Vec<usize>,
        nc: bool,
    }
    let mut groups: HashMap<String, Group> = HashMap::new();
    let mut order: Vec<String> = vec![];
    for (i, p) in pins.iter().enumerate() {
        let r = u.find(&p.key);
        if !groups.contains_key(&r) {
            order.push(r.clone());
        }
        groups.entry(r).or_insert(Group { pins: vec![], names: vec![], nc: false }).pins.push(i);
    }
    for (i, n) in named.iter().enumerate() {
        let r = u.find(&n.key);
        if !groups.contains_key(&r) {
            order.push(r.clone());
        }
        groups.entry(r).or_insert(Group { pins: vec![], names: vec![], nc: false }).names.push(i);
    }
    for k in &no_connect {
        let r = u.find(k);
        if let Some(g) = groups.get_mut(&r) {
            g.nc = true;
        }
    }
    let mut b = SchematicBuilder::default();
    let mut sorted: Vec<(&String, &RefInfo)> = refs.iter().collect();
    sorted.sort_by(|a, c| natural(a.0, c.0));
    for (reference, r) in sorted {
        if is_passive(reference) {
            b.omitted += 1;
            continue;
        }
        let (lib_name, lib_part) = r.lib_id.split_once(':').map(|(a, c)| (a.to_string(), c.to_string())).unwrap_or((String::new(), r.lib_id.clone()));
        let pn = part_number_of(&r.value);
        let label = if pn.is_some() || r.value.is_empty() || r.value == "~" { reference.clone() } else { format!("{reference} {}", r.value) };
        let kind = part_kind_of(reference, &lib_name, &format!("{} {lib_part} {} {lib_name}", r.value, r.description.clone().unwrap_or_default()));
        b.add_part(reference, label, r.description.clone(), part_data(kind, pn, package_of(r.footprint.as_deref())), &r.sheet);
    }
    for gk in &order {
        let g = &groups[gk];
        let drawn: Vec<&PinItem> = g.pins.iter().map(|&i| &pins[i]).filter(|p| p.drawn && b.parts.contains_key(&p.reference)).collect();
        if drawn.is_empty() {
            continue;
        }
        let best = g.names.iter().map(|&i| &named[i]).max_by(|a, c| a.rank.cmp(&c.rank).then(c.name.cmp(&a.name)));
        if best.is_none() && (g.pins.len() < 2 || g.nc) {
            continue;
        }
        let pin_label = |p: &PinItem| if !p.name.is_empty() && p.name != "~" { p.name.clone() } else { p.number.clone() };
        let name = best.map(|n| n.name.clone()).unwrap_or_else(|| format!("Net-({}-{})", drawn[0].reference, pin_label(drawn[0])));
        let ends: Vec<SchEnd> = drawn
            .iter()
            .map(|p| {
                let mut e = SchEnd::new(&p.reference, &pin_label(p));
                e.number = Some(Some(p.number.clone()).filter(|n| !n.is_empty()));
                e.ty = Some(if g.nc { "no_connect".to_string() } else { p.ty.clone() });
                e
            })
            .collect();
        b.add_net(&name, ends, NetOpts::none());
    }
    if b.parts.is_empty() && b.omitted == 0 {
        return None;
    }
    if buses > 0 {
        warnings.push(Warning::count("busesIgnored", buses));
    }
    if wires_skipped > 0 {
        warnings.push(Warning::count("wiresSkipped", wires_skipped));
    }
    if missing_lib > 0 {
        warnings.push(Warning::count("noLibSymbols", missing_lib));
    }
    let title = kid(kid(Some(files[0]), "title_block"), "title").and_then(|t| t.list()?.get(1)?.atom().map(str::to_string));
    Some(b.result(title.unwrap_or_else(|| "kicad_sch".into()), warnings))
}

/// "U2" < "U10".
pub fn natural(a: &str, b: &str) -> std::cmp::Ordering {
    let split = |s: &str| -> (String, u64) {
        let digits: String = s.chars().rev().take_while(|c| c.is_ascii_digit()).collect::<Vec<_>>().into_iter().rev().collect();
        (s[..s.len() - digits.len()].to_string(), digits.parse().unwrap_or(0))
    };
    let (pa, na) = split(a);
    let (pb, nb) = split(b);
    pa.cmp(&pb).then(na.cmp(&nb)).then(a.cmp(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn netlist_parts_nets_and_passives() {
        let net = r#"(export (version "E")
          (components
            (comp (ref "U1") (value "STM32F103C8Tx") (footprint "Package_QFP:LQFP-48_7x7mm_P0.5mm") (libsource (lib "MCU_ST_STM32F1") (part "STM32F103C8Tx")))
            (comp (ref "U2") (value "BME280") (libsource (lib "Sensor") (part "BME280")))
            (comp (ref "R1") (value "10k")))
          (nets
            (net (code "1") (name "/I2C1_SDA") (node (ref "U1") (pin "43") (pinfunction "PB7") (pintype "bidirectional")) (node (ref "U2") (pin "4") (pinfunction "SDA") (pintype "bidirectional")) (node (ref "R1") (pin "1")))
            (net (code "2") (name "GND") (node (ref "U1") (pin "8") (pinfunction "VSS") (pintype "power_in")) (node (ref "U2") (pin "1") (pinfunction "GND") (pintype "power_in")))))"#;
        let r = parse_netlist(net).unwrap();
        assert_eq!((r.parts, r.omitted), (2, 1));
        assert_eq!(r.diagram.edges.len(), 1, "ground is pins only");
        let e = &r.diagram.edges[0];
        assert_eq!(e.data.bus.as_deref(), Some("I2C"));
        assert_eq!(e.data.source_pin.as_deref(), Some("PB7"), "the MCU drives the bus");
        assert_eq!(r.diagram.nodes[0].data.package.get().map(String::as_str), Some("LQFP-48"));
    }

    #[test]
    fn schematic_wires_join_pins() {
        let sch = r#"(kicad_sch (version 20231120)
          (lib_symbols
            (symbol "MCU:X" (property "Reference" "U") (symbol "X_1_1" (pin bidirectional line (at -5 0 0) (length 2) (name "PA0") (number "1"))))
            (symbol "Sensor:Y" (property "Reference" "U") (symbol "Y_1_1" (pin bidirectional line (at 5 0 180) (length 2) (name "OUT") (number "2")))))
          (symbol (lib_id "MCU:X") (at 100 100 0) (unit 1) (property "Reference" "U1") (property "Value" "STM32F4"))
          (symbol (lib_id "Sensor:Y") (at 50 100 0) (unit 1) (property "Reference" "U2") (property "Value" "BME280"))
          (wire (pts (xy 55 100) (xy 95 100)))
          (label "SENSE" (at 70 100 0)))"#;
        let r = parse_schematic(sch).unwrap();
        assert_eq!(r.parts, 2);
        assert_eq!(r.diagram.edges.len(), 1);
        assert_eq!(r.diagram.edges[0].data.net.as_deref(), Some("SENSE"));
    }
}
