//! Devicetree source (Zephyr / Linux `.dts`, `.dtsi`, `.overlay`) →
//! `hw-schematic`. The text is only read; `dtc` and the C preprocessor are
//! not run, so `#include`d files count only when pasted too (reported) and
//! macros stay as written. `&label { … }` overlays merge into the labelled
//! node in text order (bounded); nesting is bounded too.
//!
//! Drawn: the SoC / MCU, one pin per enabled bus controller, each enabled
//! child device of a bus as a part (`reg` → I2C address or SPI chip
//! select), `*-gpios` lines, `gpio-leds` / `gpio-keys` as SoC pins, fixed
//! regulators with their voltage and `*-supply` references as the power
//! tree; `pinctrl-0` groups resolved to pins where the label or node says.

use super::Warning;
use super::sch::{NetOpts, SchEnd, SchImport, SchematicBuilder, part_data, part_kind_of};
use crate::diagrams::{Pin, Tri};
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;

fn re(s: &str) -> Regex {
    Regex::new(s).expect("dts regex")
}

#[derive(Clone, Debug, PartialEq)]
enum T {
    Str,
    Cells,
    Bytes,
    Ref,
    Word,
    Dir,
    P,
}

#[derive(Clone, Debug)]
struct Tok {
    t: T,
    v: String,
    line: usize,
}

/// Text without comments and preprocessor directives; counts the skipped includes.
fn clean(text: &str) -> (String, usize) {
    let mut includes = 0;
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut i = 0;
    let mut line_start = true;
    static DIR: OnceLock<Regex> = OnceLock::new();
    let dir = DIR.get_or_init(|| re(r"^#\s*(include|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|error|warning|line)\b"));
    while i < n {
        let c = chars[i];
        if c == '"' {
            let mut j = i + 1;
            while j < n && chars[j] != '"' && chars[j] != '\n' {
                j += if chars[j] == '\\' { 2 } else { 1 };
            }
            let end = (j + 1).min(n);
            out.extend(&chars[i..end]);
            i = end;
            line_start = false;
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            let mut j = i + 2;
            while j + 1 < n && !(chars[j] == '*' && chars[j + 1] == '/') {
                j += 1;
            }
            let end = if j + 1 < n { j + 2 } else { n };
            for ch in &chars[i..end] {
                out.push(if *ch == '\n' { '\n' } else { ' ' });
            }
            i = end;
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if line_start && c == '#' {
            let head: String = chars[i..(i + 16).min(n)].iter().collect();
            if let Some(m) = dir.captures(&head) {
                if &m[1] == "include" {
                    includes += 1;
                }
                while i < n && chars[i] != '\n' {
                    i += if chars[i] == '\\' && chars.get(i + 1) == Some(&'\n') { 2 } else { 1 };
                }
                continue;
            }
        }
        if c == '\n' {
            line_start = true;
        } else if !matches!(c, ' ' | '\t' | '\r') {
            line_start = false;
        }
        out.push(c);
        i += 1;
    }
    static INC: OnceLock<Regex> = OnceLock::new();
    let inc = INC.get_or_init(|| re(r#"/include/\s*"[^"]*""#));
    let out = inc
        .replace_all(&out, |c: &regex::Captures| {
            includes += 1;
            " ".repeat(c[0].len())
        })
        .to_string();
    (out, includes)
}

fn tokenize(src: &str) -> Vec<Tok> {
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut out = vec![];
    let mut i = 0;
    let mut line = 1;
    let word = |c: char| c.is_ascii_alphanumeric() || ",._+-@#?*$".contains(c);
    while i < n {
        let c = chars[i];
        if c == '\n' {
            line += 1;
            i += 1;
        } else if c == ' ' || c == '\t' || c == '\r' {
            i += 1;
        } else if c == '"' {
            let mut j = i + 1;
            let mut s = String::new();
            while j < n && chars[j] != '"' {
                if chars[j] == '\\' && j + 1 < n {
                    s.push(chars[j + 1]);
                    j += 2;
                } else {
                    s.push(chars[j]);
                    j += 1;
                }
            }
            out.push(Tok { t: T::Str, v: s, line });
            i = j + 1;
        } else if c == '<' {
            let mut j = i + 1;
            let mut depth = 0i32;
            while j < n && !(chars[j] == '>' && depth == 0) {
                match chars[j] {
                    '(' => depth += 1,
                    ')' => depth -= 1,
                    '\n' => line += 1,
                    _ => {}
                }
                j += 1;
            }
            out.push(Tok { t: T::Cells, v: chars[i + 1..j.min(n)].iter().collect(), line });
            i = j + 1;
        } else if c == '[' {
            let j = (i..n).find(|&k| chars[k] == ']').unwrap_or(n);
            out.push(Tok { t: T::Bytes, v: chars[i + 1..j].iter().collect(), line });
            i = (j + 1).min(n.max(j + 1));
        } else if c == '&' {
            if chars.get(i + 1) == Some(&'{') {
                let j = (i..n).find(|&k| chars[k] == '}').unwrap_or(n);
                out.push(Tok { t: T::Ref, v: chars[(i + 2).min(j)..j].iter().collect(), line });
                i = j + 1;
            } else {
                let mut j = i + 1;
                while j < n && (chars[j].is_ascii_alphanumeric() || chars[j] == '_') {
                    j += 1;
                }
                out.push(Tok { t: T::Ref, v: chars[i + 1..j].iter().collect(), line });
                i = j;
            }
        } else if c == '/' && {
            let s: String = chars[i..(i + 24).min(n)].iter().collect();
            static D: OnceLock<Regex> = OnceLock::new();
            D.get_or_init(|| re(r"^/[a-z][a-z0-9-]*/")).is_match(&s)
        } {
            let s: String = chars[i..(i + 24).min(n)].iter().collect();
            static D2: OnceLock<Regex> = OnceLock::new();
            let m = D2.get_or_init(|| re(r"^/[a-z][a-z0-9-]*/")).find(&s).map(|m| m.as_str().to_string()).unwrap_or_default();
            i += m.chars().count();
            out.push(Tok { t: T::Dir, v: m, line });
        } else if "{};=,:/".contains(c) {
            out.push(Tok { t: T::P, v: c.to_string(), line });
            i += 1;
        } else if word(c) {
            let mut j = i;
            while j < n && word(chars[j]) {
                j += 1;
            }
            out.push(Tok { t: T::Word, v: chars[i..j].iter().collect(), line });
            i = j;
        } else {
            i += 1;
        }
    }
    out
}

#[derive(Clone, Debug, Default)]
pub struct DtNode {
    pub name: String,
    pub labels: Vec<String>,
    props: Vec<(String, Vec<Tok>)>,
    pub children: Vec<usize>,
    pub parent: Option<usize>,
    synthetic: bool,
    drop_props: Vec<String>,
    drop_nodes: Vec<String>,
}

const OVERLAYS_MAX: usize = 5000;
const DEPTH_MAX: usize = 64;

struct Tree {
    nodes: Vec<DtNode>,
}

impl Tree {
    fn add(&mut self, name: &str, parent: Option<usize>) -> usize {
        self.nodes.push(DtNode { name: name.into(), parent, ..Default::default() });
        self.nodes.len() - 1
    }
    fn prop(&self, n: usize, p: &str) -> Option<&Vec<Tok>> {
        self.nodes[n].props.iter().find(|x| x.0 == p).map(|x| &x.1)
    }
    fn has(&self, n: usize, p: &str) -> bool {
        self.prop(n, p).is_some()
    }
    fn set_prop(&mut self, n: usize, k: &str, v: Vec<Tok>) {
        match self.nodes[n].props.iter_mut().find(|x| x.0 == k) {
            Some(x) => x.1 = v,
            None => self.nodes[n].props.push((k.into(), v)),
        }
    }
    fn del_prop(&mut self, n: usize, k: &str) {
        self.nodes[n].props.retain(|x| x.0 != k);
    }
    fn strings(&self, n: usize, p: &str) -> Vec<String> {
        self.prop(n, p).map(|v| v.iter().filter(|t| t.t == T::Str).map(|t| t.v.clone()).collect()).unwrap_or_default()
    }
    fn str(&self, n: usize, p: &str) -> Option<String> {
        self.strings(n, p).into_iter().next()
    }
    fn cells(&self, n: usize, p: &str) -> Vec<Vec<String>> {
        static R: OnceLock<Regex> = OnceLock::new();
        let r = R.get_or_init(|| re(r"&\{[^}]*\}|&[\w.-]+|[A-Za-z_]\w*\s*\((?:[^()]|\([^()]*\))*\)|\((?:[^()]|\([^()]*\))*\)|[^\s()]+"));
        self.prop(n, p)
            .map(|v| {
                v.iter()
                    .filter(|t| t.t == T::Cells || t.t == T::Ref)
                    .map(|t| if t.t == T::Ref { vec![format!("&{}", t.v)] } else { r.find_iter(&t.v).map(|m| m.as_str().to_string()).collect() })
                    .collect()
            })
            .unwrap_or_default()
    }
    fn phandles(&self, n: usize, p: &str) -> Vec<Vec<String>> {
        let mut out: Vec<Vec<String>> = vec![];
        for group in self.cells(n, p) {
            for c in group {
                if c.starts_with('&') {
                    out.push(vec![c]);
                } else if let Some(l) = out.last_mut() {
                    l.push(c);
                }
            }
        }
        out
    }
    fn base(&self, n: usize) -> String {
        self.nodes[n].name.split('@').next().unwrap_or("").to_string()
    }
    fn enabled(&self, n: usize) -> bool {
        self.str(n, "status").is_none_or(|s| s == "okay" || s == "ok")
    }
    fn status_okay(&self, n: usize) -> bool {
        self.str(n, "status").is_some_and(|s| s == "okay" || s == "ok")
    }
    fn label(&self, n: usize) -> String {
        self.nodes[n].labels.iter().find(|l| !l.starts_with('/')).cloned().unwrap_or_else(|| self.base(n))
    }
    fn walk(&self) -> Vec<usize> {
        let mut out = vec![];
        let mut stack = vec![0usize];
        while let Some(n) = stack.pop() {
            out.push(n);
            for &c in self.nodes[n].children.iter().rev() {
                stack.push(c);
            }
        }
        out
    }
}

struct Parsed {
    tree: Tree,
    skipped_overlays: usize,
    too_deep: usize,
    unresolved: Vec<String>,
    errors: Vec<usize>,
    includes: usize,
}

fn parse_dts(text: &str) -> Parsed {
    let (src, includes) = clean(text);
    let toks = tokenize(&src);
    let mut tree = Tree { nodes: vec![] };
    let root = tree.add("/", None);
    let mut errors = vec![];
    let mut overlays: Vec<(String, usize)> = vec![];
    let mut detached = Tree { nodes: vec![] }; // overlay bodies
    let mut too_deep = 0;
    let is_p = |t: Option<&Tok>, v: &str| t.is_some_and(|t| t.t == T::P && t.v == v);

    struct Ctx<'a> {
        toks: &'a [Tok],
        i: usize,
        depth: usize,
    }
    fn skip_to(c: &mut Ctx, errors: &mut Vec<usize>) {
        if let Some(t) = c.toks.get(c.i) {
            errors.push(t.line);
        }
        let mut depth = 0i32;
        while c.i < c.toks.len() {
            let t = &c.toks[c.i];
            c.i += 1;
            if t.t == T::P && t.v == "{" {
                depth += 1;
            } else if t.t == T::P && t.v == "}" {
                if depth <= 0 {
                    c.i -= 1;
                    return;
                }
                depth -= 1;
            } else if t.t == T::P && t.v == ";" && depth <= 0 {
                return;
            }
        }
    }
    fn body(c: &mut Ctx, tree: &mut Tree, node: usize, errors: &mut Vec<usize>, too_deep: &mut usize) {
        while c.i < c.toks.len() && !(c.toks[c.i].t == T::P && c.toks[c.i].v == "}") {
            let before = c.i;
            statement(c, tree, node, errors, too_deep);
            if c.i == before {
                c.i += 1;
            }
        }
        if c.toks.get(c.i).is_some_and(|t| t.t == T::P && t.v == "}") {
            c.i += 1;
        }
        if c.toks.get(c.i).is_some_and(|t| t.t == T::P && t.v == ";") {
            c.i += 1;
        }
    }
    fn statement(c: &mut Ctx, tree: &mut Tree, node: usize, errors: &mut Vec<usize>, too_deep: &mut usize) {
        fn peek<'a>(c: &Ctx<'a>, k: usize) -> Option<&'a Tok> {
            c.toks.get(c.i + k)
        }
        let is_p = |t: Option<&Tok>, v: &str| t.is_some_and(|t| t.t == T::P && t.v == v);
        let Some(t) = peek(c, 0).cloned() else { return };
        if t.t == T::Dir {
            c.i += 1;
            let next = peek(c, 0).cloned();
            if t.v == "/delete-property/" && next.as_ref().is_some_and(|n| n.t == T::Word) {
                let name = next.as_ref().map(|n| n.v.clone()).unwrap_or_default();
                tree.del_prop(node, &name);
                tree.nodes[node].drop_props.push(name);
            }
            if t.v == "/delete-node/" && next.as_ref().is_some_and(|n| n.t == T::Word || n.t == T::Ref) {
                let name = next.as_ref().map(|n| n.v.clone()).unwrap_or_default();
                let kids = tree.nodes[node].children.clone();
                tree.nodes[node].children = kids.into_iter().filter(|&k| tree.nodes[k].name != name && !tree.nodes[k].labels.contains(&name)).collect();
                tree.nodes[node].drop_nodes.push(name);
            }
            if matches!(t.v.as_str(), "/delete-property/" | "/delete-node/" | "/memreserve/" | "/dts-v1/" | "/plugin/") {
                while c.i < c.toks.len() && !is_p(peek(c, 0), ";") && !is_p(peek(c, 0), "}") {
                    c.i += 1;
                }
                if is_p(peek(c, 0), ";") {
                    c.i += 1;
                }
            }
            return;
        }
        let mut labels = vec![];
        while peek(c, 0).is_some_and(|t| t.t == T::Word) && is_p(peek(c, 1), ":") {
            labels.push(peek(c, 0).map(|t| t.v.clone()).unwrap_or_default());
            c.i += 2;
        }
        let Some(n) = peek(c, 0).cloned() else { return };
        if n.t != T::Word && !(n.t == T::P && n.v == "/") {
            skip_to(c, errors);
            return;
        }
        c.i += 1;
        if is_p(peek(c, 0), "{") {
            c.i += 1;
            if c.depth >= DEPTH_MAX {
                let mut open = 1;
                while c.i < c.toks.len() && open > 0 {
                    if is_p(peek(c, 0), "{") {
                        open += 1;
                    } else if is_p(peek(c, 0), "}") {
                        open -= 1;
                    }
                    c.i += 1;
                }
                if is_p(peek(c, 0), ";") {
                    c.i += 1;
                }
                *too_deep += 1;
                return;
            }
            let child = match tree.nodes[node].children.iter().copied().find(|&k| tree.nodes[k].name == n.v) {
                Some(k) => k,
                None => {
                    let k = tree.add(&n.v, Some(node));
                    tree.nodes[node].children.push(k);
                    k
                }
            };
            for l in labels {
                if !tree.nodes[child].labels.contains(&l) {
                    tree.nodes[child].labels.push(l);
                }
            }
            c.depth += 1;
            body(c, tree, child, errors, too_deep);
            c.depth -= 1;
            return;
        }
        if is_p(peek(c, 0), ";") {
            tree.set_prop(node, &n.v, vec![]);
            c.i += 1;
            return;
        }
        if is_p(peek(c, 0), "=") {
            c.i += 1;
            let mut v = vec![];
            while c.i < c.toks.len() && !is_p(peek(c, 0), ";") && !is_p(peek(c, 0), "}") && !is_p(peek(c, 0), "{") {
                v.push(c.toks[c.i].clone());
                c.i += 1;
            }
            if is_p(peek(c, 0), ";") {
                c.i += 1;
            } else {
                errors.push(n.line);
            }
            tree.set_prop(node, &n.v, v);
            return;
        }
        c.i -= 1;
        skip_to(c, errors);
    }

    let mut c = Ctx { toks: &toks, i: 0, depth: 0 };
    while c.i < toks.len() {
        let t = toks[c.i].clone();
        if t.t == T::P && t.v == "/" && is_p(toks.get(c.i + 1), "{") {
            c.i += 2;
            body(&mut c, &mut tree, root, &mut errors, &mut too_deep);
        } else if t.t == T::Ref && is_p(toks.get(c.i + 1), "{") {
            c.i += 2;
            let b = detached.add(&t.v, None);
            body(&mut c, &mut detached, b, &mut errors, &mut too_deep);
            overlays.push((t.v.clone(), b));
        } else if t.t == T::P && (t.v == ";" || t.v == "}") {
            c.i += 1;
        } else {
            let before = c.i;
            statement(&mut c, &mut tree, root, &mut errors, &mut too_deep);
            if c.i == before {
                c.i += 1;
            }
        }
    }
    // overlays merge into the labelled node (or the node at a path), in text order
    let mut unresolved = vec![];
    fn by_path(tree: &Tree, path: &str) -> Option<usize> {
        let mut cur = Some(0usize);
        for part in path.split('/').filter(|p| !p.is_empty()) {
            let n = cur?;
            cur = tree.nodes[n].children.iter().copied().find(|&k| tree.nodes[k].name == part || tree.nodes[k].name.split('@').next() == Some(part));
        }
        cur
    }
    fn merge(tree: &mut Tree, into: usize, from: &Tree, src: usize, depth: usize) {
        if depth > DEPTH_MAX {
            return;
        }
        for p in &from.nodes[src].drop_props {
            tree.del_prop(into, p);
        }
        for dn in &from.nodes[src].drop_nodes {
            let kids = tree.nodes[into].children.clone();
            tree.nodes[into].children = kids.into_iter().filter(|&k| tree.nodes[k].name != *dn && !tree.nodes[k].labels.contains(dn)).collect();
        }
        for (k, v) in from.nodes[src].props.clone() {
            tree.set_prop(into, &k, v);
        }
        for l in from.nodes[src].labels.clone() {
            if !tree.nodes[into].labels.contains(&l) {
                tree.nodes[into].labels.push(l);
            }
        }
        for &child in &from.nodes[src].children {
            let name = from.nodes[child].name.clone();
            let target = match tree.nodes[into].children.iter().copied().find(|&k| tree.nodes[k].name == name) {
                Some(k) => k,
                None => {
                    let k = tree.add(&name, Some(into));
                    tree.nodes[into].children.push(k);
                    k
                }
            };
            merge(tree, target, from, child, depth + 1);
        }
    }
    let skipped = overlays.len().saturating_sub(OVERLAYS_MAX);
    // label → node, rebuilt only after an overlay that brought labels of its own
    let mut index: Option<HashMap<String, usize>> = None;
    let has_labels = |t: &Tree, n: usize| -> bool {
        let mut stack = vec![n];
        while let Some(x) = stack.pop() {
            if !t.nodes[x].labels.is_empty() || !t.nodes[x].drop_nodes.is_empty() {
                return true;
            }
            stack.extend(t.nodes[x].children.iter().copied());
        }
        false
    };
    for (r, b) in overlays.into_iter().take(OVERLAYS_MAX) {
        let target = if r.starts_with('/') {
            by_path(&tree, &r)
        } else {
            let idx = index.get_or_insert_with(|| {
                let mut m = HashMap::new();
                for n in tree.walk() {
                    for l in &tree.nodes[n].labels {
                        m.entry(l.clone()).or_insert(n);
                    }
                }
                m
            });
            idx.get(&r).copied()
        };
        let refresh = has_labels(&detached, b);
        let target = match target {
            Some(t) => t,
            None => {
                unresolved.push(r.clone());
                let name = r.trim_start_matches('/').rsplit('/').next().filter(|s| !s.is_empty()).unwrap_or(&r).to_string();
                let t = tree.add(&name, Some(0));
                tree.nodes[t].labels.push(r.clone());
                tree.nodes[t].synthetic = true;
                tree.nodes[0].children.push(t);
                t
            }
        };
        let synthetic = tree.nodes[target].synthetic;
        merge(&mut tree, target, &detached, b, 0);
        if synthetic || refresh {
            index = None;
        }
    }
    Parsed { tree, skipped_overlays: skipped, too_deep, unresolved, errors, includes }
}

fn num(cell: Option<&String>) -> Option<u64> {
    let s = cell?.trim();
    let s = s.strip_prefix('(').and_then(|x| x.strip_suffix(')')).unwrap_or(s).trim();
    if let Some(h) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        return u64::from_str_radix(h, 16).ok();
    }
    s.parse().ok()
}

/// The bus a controller node drives, from its name and `compatible`.
fn bus_of_node(t: &Tree, n: usize) -> Option<&'static str> {
    let name = t.base(n).to_ascii_lowercase();
    static SKIP: OnceLock<Regex> = OnceLock::new();
    if SKIP.get_or_init(|| re(r"^(pinctrl|pin-controller|gpio|clocks?|rcc|cpus?|memory|chosen|aliases|leds|keys|buttons|regulators?|reserved-memory)$")).is_match(&name) {
        return None;
    }
    static R: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let rules = R.get_or_init(|| {
        vec![
            (re(r"(^|[^a-z])(i2c|twim?|fmpi2c|lpi2c)([^a-z]|$)|i2c\d|twim?\d"), "I2C"),
            (re(r"(^|[^a-z])(i2s|sai)([^a-z]|$)|i2s\d|sai\d"), "I2S"),
            (re(r"(^|[^a-z])(spi|spim|spis|qspi|ospi|lpspi|ecspi|quadspi|octospi)([^a-z]|$)|spi\d|spim\d"), "SPI"),
            (re(r"serial|uart|usart|lpuart|uarte|lpsci"), "UART"),
            (re(r"(^|[^a-z])(can|fdcan|mcan|flexcan)([^a-z]|$)|can\d|fdcan\d"), "CAN"),
            (re(r"usb|otg|ehci|xhci|ohci|udc|dwc[23]"), "USB"),
            (re(r"sdmmc|sdhc|sdhci|usdhc|(^|[^a-z])mmc|sdio"), "SDIO"),
            (re(r"ethernet|(^|[^a-z])eth\d*([^a-z]|$)|mdio|gmac|emac|(^|[^a-z])fec([^a-z]|$)"), "Ethernet"),
            (re(r"(^|[^a-z])(adc|saadc)([^a-z]|$)|adc\d"), "ADC"),
            (re(r"(^|[^a-z])pwm([^a-z]|$)|pwm\d"), "PWM"),
        ]
    });
    let test = |s: &str| rules.iter().find(|(r, _)| r.is_match(s)).map(|(_, b)| *b);
    let label = t.nodes[n].labels.first().map(|l| l.to_ascii_lowercase()).unwrap_or_default();
    let compat = t.strings(n, "compatible").join(" ").to_ascii_lowercase();
    test(&name).or_else(|| test(&label)).or_else(|| test(&compat))
}

/// "bosch,bme280" → "BME280"; generic compatibles → None.
pub fn part_number_from_compatible(compat: Option<&str>) -> Option<String> {
    let c = compat?;
    static R: OnceLock<(Regex, Regex, Regex)> = OnceLock::new();
    let (split, generic, model) = R.get_or_init(|| {
        (
            re(r"(?i)^([a-z0-9-]+),(.+)$"),
            re(r"(?i)^(jedec|zephyr|linux|generic|simple|gpio|pwm|fixed|sd|mmc|regulator|arm|riscv|usb|ethernet-phy|nordic-nrf)$"),
            re(r"(?i)^[a-z]{1,8}\d[a-z0-9-]*$"),
        )
    });
    let m = split.captures(c)?;
    if generic.is_match(&m[1]) {
        return None;
    }
    let md = &m[2];
    let lower = md.to_ascii_lowercase();
    (model.is_match(md) && !lower.starts_with("nrf-") && !lower.starts_with("stm32-")).then(|| md.to_uppercase())
}

fn pinctrl_pins(t: &Tree, r: &str, node: Option<usize>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    static R: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (st, mux, psel, esp) = R.get_or_init(|| {
        (
            re(r"(?i)_(p[a-z])(\d{1,2})$"),
            re(r"STM32_PINMUX\(\s*'([A-Z])'\s*,\s*(\d+)"),
            re(r"NRF_PSEL\(\s*\w+\s*,\s*(\d+)\s*,\s*(\d+)\s*\)"),
            re(r"\b\w+_GPIO(\d+)\b"),
        )
    });
    if let Some(c) = st.captures(r) {
        out.push(format!("{}{}", c[1].to_uppercase(), &c[2]));
    } else if let Some(n) = node {
        let mut stack = vec![n];
        let mut guard = 0;
        while let Some(x) = stack.pop() {
            guard += 1;
            if guard > 10_000 {
                break;
            }
            for (_, v) in &t.nodes[x].props {
                for tk in v.iter().filter(|tk| tk.t == T::Cells) {
                    for c in mux.captures_iter(&tk.v) {
                        out.push(format!("P{}{}", &c[1], &c[2]));
                    }
                    for c in psel.captures_iter(&tk.v) {
                        out.push(format!("P{}.{:0>2}", &c[1], &c[2]));
                    }
                    for c in esp.captures_iter(&tk.v) {
                        out.push(format!("GPIO{}", &c[1]));
                    }
                }
            }
            stack.extend(t.nodes[x].children.iter().copied());
        }
    }
    let mut seen = std::collections::HashSet::new();
    out.retain(|p| seen.insert(p.clone()));
    out
}

/// A devicetree text → hw-schematic; None when nothing would be drawn.
pub fn parse_devicetree(text: &str) -> Option<SchImport> {
    if !text.contains(['{', '}', ';']) {
        return None;
    }
    let p = parse_dts(text);
    let t = &p.tree;
    let mut warnings = vec![];
    if p.includes > 0 {
        warnings.push(Warning::count("includesSkipped", p.includes));
    }
    for u in &p.unresolved {
        warnings.push(Warning::named("labelUnresolved", &format!("&{u}")));
    }
    if p.skipped_overlays > 0 {
        warnings.push(Warning::count("tooManyOverlays", p.skipped_overlays));
    }
    if p.too_deep > 0 {
        warnings.push(Warning::count("tooDeep", p.too_deep));
    }
    if let Some(&l) = p.errors.first() {
        warnings.push(Warning::count("syntaxAt", l));
    }
    let all = t.walk();
    let mut by_label: HashMap<String, usize> = HashMap::new();
    for &n in &all {
        for l in &t.nodes[n].labels {
            by_label.entry(l.clone()).or_insert(n);
        }
    }
    let resolve = |r: &str| by_label.get(r.trim_start_matches('&')).copied();
    let soc = t.nodes[0].children.iter().copied().find(|&c| t.base(c) == "soc");
    let root_compat = t.strings(0, "compatible");
    let soc_compat: Vec<String> = soc.map(|s| t.strings(s, "compatible").into_iter().filter(|c| c != "simple-bus").collect()).unwrap_or_default();
    let cpu = all.iter().copied().find(|&n| t.base(n) == "cpu" && t.nodes[n].parent.is_some_and(|p| t.base(p) == "cpus"));
    let cpu_compat = cpu.map(|c| t.strings(c, "compatible").join(" ")).unwrap_or_default();
    let part_number = part_number_from_compatible(soc_compat.first().map(String::as_str)).or_else(|| part_number_from_compatible(root_compat.last().map(String::as_str)));
    static K: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (mcu_re, soc_re) = K.get_or_init(|| (re(r"(?i)cortex-m|riscv.*32|zephyr"), re(r"(?i)cortex-a|armv8|aarch64|arm64|riscv.*64")));
    let head: String = text.chars().take(20_000).collect();
    let kind = if mcu_re.is_match(&format!("{cpu_compat} {head}")) {
        "mcu"
    } else if soc_re.is_match(&cpu_compat) {
        "soc"
    } else if part_kind_of("", "", &format!("{} {}", part_number.clone().unwrap_or_default(), soc_compat.join(" "))) == "mcu" {
        "mcu"
    } else {
        "other"
    };
    let mut b = SchematicBuilder::default();
    let model = t.str(0, "model");
    let desc = [model.clone(), (!root_compat.is_empty()).then(|| root_compat.join(", "))].into_iter().flatten().collect::<Vec<_>>().join("\n");
    let soc_ref = b.add_part("SOC", part_number.clone().or(model.clone()).unwrap_or_else(|| "SoC".into()), (!desc.is_empty()).then_some(desc), part_data(kind, part_number.clone(), None), "");

    let devices_of = |c: usize| -> Vec<usize> { t.nodes[c].children.iter().copied().filter(|&d| !t.strings(d, "compatible").is_empty() && t.enabled(d)).collect() };
    let mut controllers: Vec<(usize, &'static str)> = vec![];
    let mut stack = vec![(0usize, 0usize)];
    while let Some((n, depth)) = stack.pop() {
        if depth > DEPTH_MAX {
            continue;
        }
        for &c in t.nodes[n].children.iter().rev() {
            let bus = bus_of_node(t, c);
            if let Some(bus) = bus
                && t.enabled(c)
                && (t.status_okay(c) || !devices_of(c).is_empty() || (t.nodes[c].synthetic && !t.has(c, "status")))
            {
                controllers.push((c, bus));
                continue;
            }
            if bus.is_some() || !t.enabled(c) {
                continue;
            }
            stack.push((c, depth + 1));
        }
    }
    let mut pin_map: Vec<String> = vec![];
    let mut unresolved_pins = 0;
    let mut device_part: Vec<(usize, String)> = vec![];
    let mut counter = 0;
    let mut add_device = |b: &mut SchematicBuilder, d: usize, bus: Option<&str>, device_part: &mut Vec<(usize, String)>| -> String {
        if let Some((_, r)) = device_part.iter().find(|(x, _)| *x == d) {
            return r.clone();
        }
        let compat = t.strings(d, "compatible");
        let pn = part_number_from_compatible(compat.first().map(String::as_str));
        let txt = format!("{} {} {}", compat.join(" "), t.base(d), t.label(d));
        static M: OnceLock<(Regex, Regex)> = OnceLock::new();
        let (mem, phy) = M.get_or_init(|| (re(r"(?i)spi-nor|nor-flash|nand|eeprom|at24|sram|mmc-spi|sd-card|sdmmc-disk"), re(r"(?i)ethernet-phy|phy")));
        let k = if mem.is_match(&txt) {
            "memory"
        } else if phy.is_match(&txt) && bus == Some("Ethernet") {
            "transceiver"
        } else {
            part_kind_of("", "", &txt)
        };
        counter += 1;
        let r = b.add_part(&format!("dev{counter}_{}", t.label(d)), t.label(d), (!compat.is_empty()).then(|| compat.join(", ")), part_data(k, pn, None), "");
        device_part.push((d, r.clone()));
        r
    };
    for &(c, bus) in &controllers {
        let pin = t.label(c);
        let groups: Vec<String> = t.phandles(c, "pinctrl-0").into_iter().map(|g| g[0].trim_start_matches('&').to_string()).collect();
        let mut resolved = vec![];
        for g in &groups {
            let ps = pinctrl_pins(t, g, resolve(g));
            if ps.is_empty() {
                unresolved_pins += 1;
            }
            resolved.extend(ps);
        }
        if !resolved.is_empty() {
            pin_map.push(format!("{pin}: {}", resolved.join(", ")));
        }
        let devs = devices_of(c);
        let dir = match bus {
            "ADC" => "analog",
            "PWM" => "out",
            _ => "io",
        };
        if devs.is_empty() {
            if let Some(s) = b.part_mut(&soc_ref) {
                s.set_pin(Pin { name: pin.clone(), dir: dir.into(), net: Some(pin.clone()), ..Default::default() });
            }
            continue;
        }
        let cs = t.phandles(c, "cs-gpios");
        for d in devs {
            let part = add_device(&mut b, d, Some(bus), &mut device_part);
            let reg = t.cells(d, "reg").into_iter().next().and_then(|g| g.into_iter().next());
            let n = num(reg.as_ref());
            let address = match (bus, &reg) {
                ("I2C", Some(r)) => Some(n.map(|v| format!("0x{v:x}")).unwrap_or_else(|| r.clone())),
                ("SPI", Some(r)) => Some(match n.and_then(|v| cs.get(v as usize)) {
                    Some(line) => format!("CS: {} {}", line[0].trim_start_matches('&'), line.get(1).cloned().unwrap_or_else(|| "?".into())),
                    None => format!("CS{}", n.map(|v| v.to_string()).unwrap_or_else(|| r.clone())),
                }),
                (_, Some(r)) => Some(r.clone()),
                _ => None,
            };
            let mut s = SchEnd::new(&soc_ref, &pin);
            s.dir = Some(dir);
            s.driver = true;
            let mut e = SchEnd::new(&part, bus);
            e.dir = Some(dir);
            b.add_net(&pin, vec![s, e], NetOpts { bus: Some(bus), address, voltage: None });
        }
    }
    // single lines of devices
    static GP: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (gpios_re, from_dev) = GP.get_or_init(|| (re(r"^(.+)-gpios?$"), re(r"(?i)int|irq|dio|drdy|ready|alert|busy|wake|data-ready")));
    for (d, part) in device_part.clone() {
        for (prop, _) in t.nodes[d].props.clone() {
            let Some(m) = gpios_re.captures(&prop) else { continue };
            let what = m[1].to_string();
            if what == "cs" {
                continue;
            }
            let phs = t.phandles(d, &prop);
            for (k, ph) in phs.iter().enumerate() {
                let soc_pin = format!("{}.{}", ph[0].trim_start_matches('&'), ph.get(1).cloned().unwrap_or_else(|| "?".into()));
                let from = from_dev.is_match(&what);
                let dev_pin = if phs.len() > 1 { format!("{what}{k}") } else { what.clone() };
                let mut a = SchEnd::new(&soc_ref, &soc_pin);
                a.number = Some(None);
                a.dir = Some("io");
                a.driver = !from;
                let mut z = SchEnd::new(&part, &dev_pin);
                z.dir = Some(if from { "out" } else { "in" });
                z.driver = from;
                b.add_net(&format!("{}_{dev_pin}", t.label(d)), vec![a, z], NetOpts::bus("GPIO"));
            }
        }
    }
    // LEDs and buttons
    for &n in &all {
        let compat = t.strings(n, "compatible");
        let led = compat.iter().any(|c| c.contains("gpio-leds") || c.contains("pwm-leds"));
        let key = compat.iter().any(|c| c.contains("gpio-keys"));
        if (!led && !key) || !t.enabled(n) {
            continue;
        }
        for &c in &t.nodes[n].children {
            if !t.enabled(c) {
                continue;
            }
            let Some(ph) = t.phandles(c, "gpios").into_iter().next().or_else(|| t.phandles(c, "pwms").into_iter().next()) else { continue };
            let pin = format!("{}.{}", ph[0].trim_start_matches('&'), ph.get(1).cloned().unwrap_or_else(|| "?".into()));
            let net = t.str(c, "label").unwrap_or_else(|| t.label(c));
            if let Some(s) = b.part_mut(&soc_ref) {
                s.set_pin(Pin { name: pin, number: Tri::Null, dir: if led { "out".into() } else { "in".into() }, net: Some(net) });
            }
        }
    }
    // regulators and the power tree
    let regulators: Vec<usize> = all.iter().copied().filter(|&n| t.enabled(n) && (t.strings(n, "compatible").iter().any(|c| c.starts_with("regulator-fixed") || c.starts_with("regulator-gpio")) || t.has(n, "regulator-min-microvolt"))).collect();
    let mut reg_driver: Vec<(usize, String, String, String, Option<String>)> = vec![]; // node, part, pin, net, voltage
    for r in regulators {
        let min = num(t.cells(r, "regulator-min-microvolt").first().and_then(|g| g.first()));
        let max = num(t.cells(r, "regulator-max-microvolt").first().and_then(|g| g.first()));
        let voltage = min.filter(|m| max.is_none_or(|x| x == *m)).map(|v| format!("{} V", crate::diagrams::fmt_num(((v as f64) / 1000.).round() / 1000.)));
        let net = t.str(r, "regulator-name").unwrap_or_else(|| t.label(r));
        let mut owner = t.nodes[r].parent;
        let mut guard = 0;
        while let Some(o) = owner {
            if device_part.iter().any(|(d, _)| *d == o) || guard > 64 {
                break;
            }
            owner = t.nodes[o].parent;
            guard += 1;
        }
        if let Some(o) = owner
            && let Some((_, part)) = device_part.iter().find(|(d, _)| *d == o)
        {
            reg_driver.push((r, part.clone(), net.clone(), net, voltage));
            continue;
        }
        let mut data = part_data("regulator", None, None);
        data.voltage = Tri::from_opt(voltage.clone());
        let part = b.add_part(&format!("reg_{}", t.label(r)), net.clone(), None, data, "");
        reg_driver.push((r, part, "OUT".into(), net, voltage));
    }
    static SUP: OnceLock<Regex> = OnceLock::new();
    let sup = SUP.get_or_init(|| re(r"^(.+)-supply$"));
    for &n in &all {
        if !t.enabled(n) {
            continue;
        }
        for (prop, _) in t.nodes[n].props.clone() {
            let Some(m) = sup.captures(&prop) else { continue };
            let Some(target) = t.phandles(n, &prop).first().and_then(|g| resolve(&g[0])) else { continue };
            let Some(src) = reg_driver.iter().find(|x| x.0 == target).cloned() else { continue };
            let consumer = device_part
                .iter()
                .find(|(d, _)| *d == n)
                .map(|(_, p)| p.clone())
                .or_else(|| reg_driver.iter().find(|x| x.0 == n && x.2 == "OUT").map(|x| x.1.clone()))
                .or_else(|| controllers.iter().any(|(c, _)| *c == n).then(|| soc_ref.clone()));
            let Some(consumer) = consumer else { continue };
            if consumer == src.1 {
                continue;
            }
            let mut a = SchEnd::new(&src.1, &src.2);
            a.dir = Some("power");
            a.driver = true;
            let mut z = SchEnd::new(&consumer, &m[1]);
            z.dir = Some("power");
            b.add_net(&src.3, vec![a, z], NetOpts { bus: Some("power"), address: None, voltage: Some(src.4.clone()) });
        }
    }
    if !pin_map.is_empty()
        && let Some(s) = b.part_mut(&soc_ref)
    {
        let mut lines: Vec<String> = s.node.description.clone().into_iter().collect();
        lines.extend(pin_map);
        s.node.description = Some(lines.join("\n"));
    }
    if unresolved_pins > 0 {
        warnings.push(Warning::count("pinsUnresolved", unresolved_pins));
    }
    if b.parts.len() < 2 && b.parts.get(&soc_ref).is_some_and(|s| s.pins.is_empty()) {
        return None;
    }
    let name = model.or(root_compat.first().cloned()).or(part_number).unwrap_or_else(|| "devicetree".into());
    Some(b.result(name, warnings))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn devices_on_buses_and_overlays() {
        let dts = r#"/dts-v1/;
        #include <st/l4/stm32l432.dtsi>
        / {
            model = "Demo board";
            compatible = "st,stm32l432kc";
            vdd: regulator { compatible = "regulator-fixed"; regulator-name = "VDD_3V3"; regulator-min-microvolt = <3300000>; regulator-max-microvolt = <3300000>; };
        };
        &i2c1 {
            status = "okay";
            bme280@76 { compatible = "bosch,bme280"; reg = <0x76>; vdd-supply = <&vdd>; int-gpios = <&gpioa 3 0>; };
        };"#;
        let r = parse_devicetree(dts).unwrap();
        let dev = r.diagram.nodes.iter().find(|n| n.label == "bme280").expect("device");
        assert_eq!(dev.data.part_number.get().map(String::as_str), Some("BME280"));
        let i2c = r.diagram.edges.iter().find(|e| e.data.bus.as_deref() == Some("I2C")).expect("i2c edge");
        assert_eq!(i2c.data.address.as_deref(), Some("0x76"));
        assert!(r.diagram.edges.iter().any(|e| e.data.bus.as_deref() == Some("power") && e.data.voltage.get().map(String::as_str) == Some("3.3 V")));
        assert!(r.warnings.iter().any(|w| w.code == "includesSkipped"));
        assert!(r.warnings.iter().any(|w| w.code == "labelUnresolved"));
    }

    #[test]
    fn deep_nesting_is_bounded() {
        let mut s = String::from("/ {");
        for i in 0..200 {
            s.push_str(&format!("n{i} {{ "));
        }
        for _ in 0..200 {
            s.push_str("}; ");
        }
        s.push_str("};");
        let p = parse_dts(&s);
        assert!(p.too_deep > 0);
    }
}
