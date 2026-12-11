//! Verilog / SystemVerilog and VHDL top levels → `fpga-block`. The text is
//! only read. The top is the module (architecture) no other one in the text
//! instantiates; each instance is a block, signals joining two instances
//! are edges (bus interfaces collapsed by `hdl::group_ports`), clock and
//! reset nets are clock / reset edges, and blocks on one clock net form a
//! clock domain. Directions come from the definitions in the text, else the
//! usual naming; what the text does not say stays unknown.

use super::hdl::{Conn, HdlImport, Instance, RawPort, Top, build_hdl_diagram, close_paren, guess_dir, split_top};
use crate::diagrams::{Num, NumOrStr};
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

fn re(s: &str) -> Regex {
    Regex::new(s).expect("hdl text regex")
}

fn num_or_str(v: &str) -> Value {
    let t = v.trim();
    if let Ok(i) = t.parse::<i64>() {
        return Value::from(i);
    }
    if t.chars().any(|c| c.is_ascii_digit()) && let Ok(f) = t.parse::<f64>() {
        return Value::from(f);
    }
    Value::String(t.trim_matches('"').to_string())
}

fn width_num(n: f64) -> Option<NumOrStr> {
    Some(NumOrStr::Num(Num(n)))
}

// ---- Verilog ---------------------------------------------------------------

const V_KEYWORDS: &str = "module endmodule macromodule input output inout wire reg logic tri wand wor supply0 supply1 var assign always always_ff always_comb always_latch initial final generate endgenerate genvar integer real time parameter localparam defparam function endfunction task endtask if else for foreach while repeat forever case casez casex endcase begin end typedef struct union enum import export bit byte int shortint longint return default wait fork join join_any join_none force release assert assume cover property endproperty sequence endsequence interface endinterface modport package endpackage specify endspecify automatic static unique unique0 priority posedge negedge or and nand nor xor xnor not buf bufif0 bufif1 notif0 notif1 pullup pulldown class endclass virtual constraint covergroup endgroup program endprogram checker endchecker config endconfig primitive endprimitive table endtable signed unsigned const string chandle event alias bind";

fn v_keywords() -> &'static HashSet<&'static str> {
    static K: OnceLock<HashSet<&'static str>> = OnceLock::new();
    K.get_or_init(|| V_KEYWORDS.split(' ').collect())
}

/// Text without comments, attributes and compiler directives.
pub fn strip_verilog(text: &str) -> String {
    static R: OnceLock<[Regex; 4]> = OnceLock::new();
    let rs = R.get_or_init(|| {
        [re(r"(?s)/\*.*?\*/"), re(r"//[^\n]*"), re(r"(?s)\(\*.*?\*\)"), re(r"(?m)^\s*`(?:timescale|include|define|default_nettype|ifdef|ifndef|else|endif|elsif|undef|resetall)\b[^\n]*")]
    });
    let mut s = rs[0].replace_all(text, " ").to_string();
    s = rs[1].replace_all(&s, "").to_string();
    s = rs[2].replace_all(&s, " ").to_string();
    rs[3].replace_all(&s, "").to_string()
}

struct PortDecl {
    name: String,
    dir: &'static str,
    width: Option<NumOrStr>,
}

struct ModuleDef {
    name: String,
    params: HashMap<String, f64>,
    ports: Vec<PortDecl>,
    body: String,
}

fn range_width(range: Option<&str>, params: &HashMap<String, f64>) -> Option<NumOrStr> {
    let Some(range) = range else { return width_num(1.) };
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (rg, minus) = R.get_or_init(|| (re(r"^\[\s*(.+?)\s*:\s*(.+?)\s*\]$"), re(r"^(.+?)\s*-\s*1$")));
    let c = rg.captures(range.trim())?;
    let num = |s: &str| -> Option<f64> { if s.chars().all(|c| c.is_ascii_digit()) && !s.is_empty() { s.parse().ok() } else { params.get(s).copied() } };
    if let (Some(a), Some(b)) = (num(&c[1]), num(&c[2])) {
        return width_num((a - b).abs() + 1.);
    }
    if let Some(m) = minus.captures(&c[1])
        && &c[2] == "0"
    {
        let k = m[1].trim();
        return Some(match num(k) {
            Some(v) => NumOrStr::Num(Num(v)),
            None => NumOrStr::Str(k.to_string()),
        });
    }
    None
}

fn numeric_params(text: &str) -> HashMap<String, f64> {
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| re(r"\b(?:parameter|localparam)\b(?:\s+(?:integer|int|unsigned|logic|bit|signed))?(?:\s*\[[^\]]*\])?\s+(\w+)\s*=\s*(\d+)\b"));
    r.captures_iter(text).filter_map(|c| Some((c[1].to_string(), c[2].parse().ok()?))).collect()
}

fn parse_ports(list: &str, body: &str, params: &HashMap<String, f64>) -> Vec<PortDecl> {
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (decl, body_decl) = R.get_or_init(|| {
        (
            re(r"(?s)^(input|output|inout)?\s*(?:(?:wire|reg|logic|var|tri|signed|unsigned|bit)\s+)*(\[[^\]]*\])?\s*(\w+)\s*(?:\[[^\]]*\])?\s*(?:=.*)?$"),
            re(r"\b(input|output|inout)\b\s*(?:(?:wire|reg|logic|signed|unsigned)\s+)*(\[[^\]]*\])?\s*([^;]+);"),
        )
    });
    let dir_of = |s: &str| match s {
        "input" => "in",
        "output" => "out",
        _ => "inout",
    };
    let items = split_top(list, ',');
    let ansi = items.iter().any(|i| i.starts_with("input") || i.starts_with("output") || i.starts_with("inout"));
    let mut out = vec![];
    if ansi {
        let mut dir: Option<&'static str> = None;
        let mut range: Option<String> = None;
        for item in &items {
            let norm = item.split_whitespace().collect::<Vec<_>>().join(" ");
            let Some(m) = decl.captures(&norm) else { continue };
            if let Some(d) = m.get(1) {
                dir = Some(dir_of(d.as_str()));
                range = m.get(2).map(|r| r.as_str().to_string());
            } else if let Some(r) = m.get(2) {
                range = Some(r.as_str().to_string());
            }
            if let Some(d) = dir {
                out.push(PortDecl { name: m[3].to_string(), dir: d, width: range_width(range.as_deref(), params) });
            }
        }
        return out;
    }
    let mut dirs: HashMap<String, (&'static str, Option<NumOrStr>)> = HashMap::new();
    for m in body_decl.captures_iter(body) {
        for n in m[3].split(',') {
            let n = n.trim().split('[').next().unwrap_or("").trim().to_string();
            dirs.insert(n, (dir_of(&m[1]), range_width(m.get(2).map(|r| r.as_str()), params)));
        }
    }
    for n in items.iter().map(|i| i.chars().filter(|c| !c.is_whitespace()).collect::<String>()) {
        if let Some((d, w)) = dirs.get(&n) {
            out.push(PortDecl { name: n, dir: d, width: w.clone() });
        }
    }
    out
}

fn parse_modules(text: &str) -> Vec<ModuleDef> {
    let src = strip_verilog(text);
    let chars: Vec<char> = src.chars().collect();
    // char index ↔ byte index (the regex works on bytes)
    let byte_to_char: HashMap<usize, usize> = src.char_indices().enumerate().map(|(ci, (bi, _))| (bi, ci)).collect();
    let char_str = |a: usize, b: usize| -> String { chars[a.min(chars.len())..b.min(chars.len())].iter().collect() };
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| re(r"\b(?:module|macromodule)\s+(?:automatic\s+|static\s+)?(\w+)"));
    let mut out = vec![];
    let mut at = 0usize;
    while let Some(m) = r.captures_at(&src, at) {
        let whole = m.get(0).expect("match");
        let mut i = byte_to_char.get(&whole.end()).copied().unwrap_or(chars.len());
        let skip_ws = |i: &mut usize| {
            while *i < chars.len() && chars[*i].is_whitespace() {
                *i += 1;
            }
        };
        skip_ws(&mut i);
        while char_str(i, i + 6) == "import" {
            match (i..chars.len()).find(|&k| chars[k] == ';') {
                Some(k) => i = k + 1,
                None => break,
            }
            skip_ws(&mut i);
        }
        let mut param_text = String::new();
        if chars.get(i) == Some(&'#') {
            i += 1;
            skip_ws(&mut i);
            let Some(end) = close_paren(&chars, i) else { break };
            param_text = char_str(i + 1, end - 1);
            i = end;
            skip_ws(&mut i);
        }
        let mut port_text = String::new();
        if chars.get(i) == Some(&'(') {
            let Some(end) = close_paren(&chars, i) else { break };
            port_text = char_str(i + 1, end - 1);
            i = end;
        }
        let rest: String = chars[i.min(chars.len())..].iter().collect();
        let Some(semi) = rest.find(';') else { break };
        let Some(endm) = rest[semi..].find("endmodule").map(|e| e + semi) else { break };
        let body = rest[semi + 1..endm].to_string();
        let mut params = numeric_params(&format!("parameter {}", param_text.replace(',', ", parameter ")));
        params.extend(numeric_params(&body));
        let ports = parse_ports(&port_text, &body, &params);
        out.push(ModuleDef { name: m[1].to_string(), params, ports, body });
        // continue after this module's endmodule (byte offset in src)
        let consumed: usize = chars[..i.min(chars.len())].iter().map(|c| c.len_utf8()).sum::<usize>() + rest[..endm].len() + "endmodule".len();
        at = consumed.min(src.len());
    }
    out
}

struct VInst {
    ty: String,
    name: String,
    params: Vec<(String, Value)>,
    conns: Vec<(String, String)>,
}

fn parse_instances(body: &str, defs: &HashMap<String, &ModuleDef>) -> Vec<VInst> {
    static R: OnceLock<(Regex, Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (cond, kw, label, head, named) = R.get_or_init(|| {
        (
            re(r"^(?:if|for|case)\s*\("),
            re(r"^(?:begin|end|generate|endgenerate|else|fork|join)\b\s*(?::\s*\w+\s*)?"),
            re(r"^\w+\s*:"),
            re(r"^(\w+)\s*"),
            re(r"(?s)^\.(\w+)\s*(?:\((.*)\))?$"),
        )
    });
    let mut out = vec![];
    for stmt in split_top(body, ';') {
        let mut stmt = stmt;
        loop {
            if let Some(m) = cond.find(&stmt) {
                let chars: Vec<char> = stmt.chars().collect();
                let open = stmt[..m.end()].chars().count() - 1;
                match close_paren(&chars, open) {
                    Some(end) => {
                        stmt = chars[end..].iter().collect::<String>().trim().to_string();
                        continue;
                    }
                    None => break,
                }
            }
            if let Some(m) = kw.find(&stmt) {
                stmt = stmt[m.end()..].trim().to_string();
                continue;
            }
            if let Some(m) = label.find(&stmt)
                && !stmt[m.end()..].starts_with(':')
            {
                stmt = stmt[m.end()..].trim().to_string();
                continue;
            }
            break;
        }
        let Some(h) = head.captures(&stmt) else { continue };
        let ty = h[1].to_string();
        if v_keywords().contains(ty.as_str()) {
            continue;
        }
        let chars: Vec<char> = stmt.chars().collect();
        let mut i = h[0].chars().count();
        let mut params = vec![];
        if chars.get(i) == Some(&'#') {
            i += 1;
            while chars.get(i).is_some_and(|c| c.is_whitespace()) {
                i += 1;
            }
            if chars.get(i) != Some(&'(') {
                continue;
            }
            let Some(end) = close_paren(&chars, i) else { continue };
            let inner: String = chars[i + 1..end - 1].iter().collect();
            for p in split_top(&inner, ',') {
                if let Some(c) = named.captures(&p)
                    && let Some(v) = c.get(2)
                {
                    params.push((c[1].to_string(), num_or_str(v.as_str())));
                }
            }
            i = end;
        }
        let rest: String = chars[i..].iter().collect();
        static RR: OnceLock<Regex> = OnceLock::new();
        let Some(rm) = RR.get_or_init(|| re(r"^\s*(\w+)\s*(\[[^\]]*\])?\s*\(")).captures(&rest) else { continue };
        let open = i + rm[0].chars().count() - 1;
        let Some(close) = close_paren(&chars, open) else { continue };
        if !chars[close..].iter().collect::<String>().trim().is_empty() {
            continue;
        }
        let def = defs.get(&ty);
        let inner: String = chars[open + 1..close - 1].iter().collect();
        let mut conns = vec![];
        for (k, c) in split_top(&inner, ',').into_iter().enumerate() {
            if let Some(m) = named.captures(&c) {
                conns.push((m[1].to_string(), m.get(2).map(|v| v.as_str().trim().to_string()).unwrap_or_else(|| m[1].to_string())));
            } else if c != ".*" {
                conns.push((def.and_then(|d| d.ports.get(k)).map(|p| p.name.clone()).unwrap_or_else(|| format!("#{}", k + 1)), c));
            }
        }
        out.push(VInst { ty, name: rm[1].to_string(), params, conns });
    }
    out
}

/// Identifiers an expression reads or drives (no bit selects, constants or calls).
fn signals_of(expr: &str) -> Vec<String> {
    static R: OnceLock<(Regex, Regex, Regex)> = OnceLock::new();
    let (sel, lit, ident) = R.get_or_init(|| (re(r"\[[^\]]*\]"), re(r"\d*'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ_?]+"), re(r"\b([A-Za-z_]\w*)\b")));
    let s = sel.replace_all(expr, " ");
    let s = lit.replace_all(&s, " ").to_string();
    let mut out = vec![];
    for m in ident.captures_iter(&s) {
        let g = m.get(1).expect("ident");
        let after = s[g.end()..].trim_start();
        if after.starts_with('(') || v_keywords().contains(g.as_str()) {
            continue;
        }
        out.push(g.as_str().to_string());
    }
    out
}

/// Verilog / SystemVerilog → fpga-block of the top module; None without one that instantiates blocks.
pub fn parse_verilog(text: &str, inputs: &str, outputs: &str) -> Option<HdlImport> {
    let mods = parse_modules(text);
    if mods.is_empty() {
        return None;
    }
    let defs: HashMap<String, &ModuleDef> = mods.iter().map(|m| (m.name.clone(), m)).collect();
    let insts: HashMap<String, Vec<VInst>> = mods.iter().map(|m| (m.name.clone(), parse_instances(&m.body, &defs))).collect();
    let used: HashSet<&str> = insts.values().flatten().map(|i| i.ty.as_str()).collect();
    let count = |m: &ModuleDef| insts[&m.name].len();
    let top = mods.iter().filter(|m| !used.contains(m.name.as_str())).max_by_key(|m| count(m)).or_else(|| mods.iter().max_by_key(|m| count(m)))?;
    let instances = &insts[&top.name];
    if instances.is_empty() {
        return None;
    }
    let mut wire_width: HashMap<String, Option<NumOrStr>> = HashMap::new();
    static W: OnceLock<Regex> = OnceLock::new();
    let w = W.get_or_init(|| re(r"\b(?:wire|logic|reg|tri)\b\s*(?:signed\s+)?(\[[^\]]*\])?\s*([^;=]+)[;=]"));
    for m in w.captures_iter(&top.body) {
        for n in m[2].split(',') {
            let n = n.trim().split('[').next().unwrap_or("").trim();
            if !n.is_empty() && n.chars().all(|c| c.is_alphanumeric() || c == '_') {
                wire_width.insert(n.to_string(), range_width(m.get(1).map(|r| r.as_str()), &top.params));
            }
        }
    }
    for p in &top.ports {
        wire_width.insert(p.name.clone(), p.width.clone());
    }
    let t = Top {
        name: top.name.clone(),
        ports: top.ports.iter().map(|p| RawPort { name: p.name.clone(), dir: Some(p.dir), width: p.width.clone() }).collect(),
        wire_width,
        instances: instances
            .iter()
            .map(|inst| {
                let def = defs.get(&inst.ty);
                Instance {
                    ty: inst.ty.clone(),
                    name: inst.name.clone(),
                    defined: def.is_some(),
                    params: inst.params.clone(),
                    ports: inst
                        .conns
                        .iter()
                        .map(|(port, _)| {
                            let d = def.and_then(|d| d.ports.iter().find(|p| p.name == *port));
                            RawPort { name: port.clone(), dir: d.map(|d| d.dir).or_else(|| guess_dir(port)), width: d.and_then(|d| d.width.clone()) }
                        })
                        .collect(),
                    conns: inst
                        .conns
                        .iter()
                        .map(|(port, expr)| Conn { port: port.clone(), signals: signals_of(expr), single: expr.trim().chars().all(|c| c.is_alphanumeric() || c == '_').then(|| expr.trim().to_string()).filter(|s| !s.is_empty()) })
                        .collect(),
                }
            })
            .collect(),
    };
    Some(build_hdl_diagram(&t, inputs, outputs))
}

// ---- VHDL ------------------------------------------------------------------

const VHDL_KEYWORDS: &str = "abs access after alias all and architecture array assert attribute begin block body buffer bus case component configuration constant disconnect downto else elsif end entity exit file for function generate generic group guarded if impure in inertial inout is label library linkage literal loop map mod nand new next nor not null of on open or others out package port postponed procedure process pure range record register reject rem report return rol ror select severity signal shared sla sll sra srl subtype then to transport type unaffected units until use variable wait when while with xnor xor true false rising_edge falling_edge std_logic_vector std_ulogic_vector std_logic std_ulogic unsigned signed to_unsigned to_signed to_integer resize conv_std_logic_vector conv_integer std_match";

fn vhdl_keywords() -> &'static HashSet<&'static str> {
    static K: OnceLock<HashSet<&'static str>> = OnceLock::new();
    K.get_or_init(|| VHDL_KEYWORDS.split(' ').collect())
}

/// Text without `--` and `/* */` comments (strings kept).
pub fn strip_vhdl(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < n {
        let c = chars[i];
        if c == '"' {
            let end = (i + 1..n).find(|&k| chars[k] == '"').map(|k| k + 1).unwrap_or(n);
            out.extend(&chars[i..end]);
            i = end;
        } else if c == '-' && chars.get(i + 1) == Some(&'-') {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && chars.get(i + 1) == Some(&'*') {
            let mut j = i + 2;
            while j + 1 < n && !(chars[j] == '*' && chars[j + 1] == '/') {
                j += 1;
            }
            i = if j + 1 < n { j + 2 } else { n };
            out.push(' ');
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

struct Decl {
    name: String,
    ports: Vec<PortDecl>,
    generics: HashMap<String, f64>,
}

/// Width of a VHDL type: std_logic → 1, (7 downto 0) → 8, (W-1 downto 0) → W or its value.
pub fn vhdl_width(ty: &str, generics: &HashMap<String, f64>) -> Option<NumOrStr> {
    let t = ty.trim().to_ascii_lowercase();
    if matches!(t.as_str(), "std_logic" | "std_ulogic" | "bit" | "boolean") {
        return width_num(1.);
    }
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (rg, minus) = R.get_or_init(|| (re(r"(?i)^\w+\s*\(\s*(.+?)\s+(downto|to)\s+(.+?)\s*\)$"), re(r"^(\w+)\s*-\s*1$")));
    let c = rg.captures(ty.trim())?;
    let value = |s: &str| -> Option<f64> {
        if s.chars().all(|c| c.is_ascii_digit()) && !s.is_empty() {
            return s.parse().ok();
        }
        generics.iter().find(|(g, _)| g.eq_ignore_ascii_case(s)).map(|(_, v)| *v)
    };
    let (hi, lo) = if c[2].eq_ignore_ascii_case("downto") { (c[1].to_string(), c[3].to_string()) } else { (c[3].to_string(), c[1].to_string()) };
    if let (Some(a), Some(b)) = (value(&hi), value(&lo)) {
        return width_num((a - b).abs() + 1.);
    }
    if let Some(m) = minus.captures(&hi)
        && lo == "0"
    {
        return Some(match value(&m[1]) {
            Some(v) => NumOrStr::Num(Num(v)),
            None => NumOrStr::Str(m[1].to_string()),
        });
    }
    None
}

fn clauses(src: &[char], at: usize) -> (HashMap<String, f64>, Vec<PortDecl>) {
    let mut generics = HashMap::new();
    let mut ports = vec![];
    let mut i = at;
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (head, decl) = R.get_or_init(|| (re(r"(?i)^\s*(generic|port)\s*\("), re(r"(?is)^([\w\s,]+?)\s*:\s*(?:(in|out|inout|buffer|linkage)\b\s*)?(.+?)(?:\s*:=\s*(.+))?$")));
    for _ in 0..2 {
        let rest: String = src[i.min(src.len())..(i + 64).min(src.len())].iter().collect();
        let Some(m) = head.captures(&rest) else { break };
        let open = i + m[0].chars().count() - 1;
        let Some(close) = close_paren(src, open) else { break };
        let body: String = src[open + 1..close - 1].iter().collect();
        let generic = m[1].eq_ignore_ascii_case("generic");
        for item in split_top(&body, ';') {
            let Some(d) = decl.captures(&item) else { continue };
            let names: Vec<String> = d[1].split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
            if generic {
                if let Some(v) = d.get(4).map(|v| v.as_str().trim())
                    && v.chars().all(|c| c.is_ascii_digit())
                    && !v.is_empty()
                {
                    for nm in &names {
                        generics.insert(nm.clone(), v.parse().unwrap_or(0.));
                    }
                }
            } else {
                let mode = d.get(2).map(|m| m.as_str().to_ascii_lowercase()).unwrap_or_else(|| "in".into());
                let dir = match mode.as_str() {
                    "in" => "in",
                    "inout" => "inout",
                    _ => "out",
                };
                for nm in names {
                    ports.push(PortDecl { name: nm, dir, width: vhdl_width(&d[3], &generics) });
                }
            }
        }
        i = close;
        while src.get(i).is_some_and(|c| c.is_whitespace() || *c == ';') {
            i += 1;
        }
    }
    (generics, ports)
}

fn char_index(s: &str, byte: usize) -> usize {
    s[..byte].chars().count()
}

fn parse_decls(src: &str) -> (HashMap<String, Decl>, HashMap<String, Decl>) {
    let chars: Vec<char> = src.chars().collect();
    let mut entities = HashMap::new();
    let mut components = HashMap::new();
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (ent, comp) = R.get_or_init(|| (re(r"(?i)\bentity\s+(\w+)\s+is\b"), re(r"(?i)\bcomponent\s+(\w+)(?:\s+is\b)?")));
    for m in ent.captures_iter(src) {
        let (generics, ports) = clauses(&chars, char_index(src, m.get(0).expect("m").end()));
        entities.insert(m[1].to_ascii_lowercase(), Decl { name: m[1].to_string(), ports, generics });
    }
    for m in comp.captures_iter(src) {
        if components.contains_key(&m[1].to_ascii_lowercase()) {
            continue;
        }
        let (generics, ports) = clauses(&chars, char_index(src, m.get(0).expect("m").end()));
        if !ports.is_empty() || !generics.is_empty() {
            components.insert(m[1].to_ascii_lowercase(), Decl { name: m[1].to_string(), ports, generics });
        }
    }
    (entities, components)
}

struct VhInst {
    label: String,
    unit: String,
    generics: Vec<(String, Value)>,
    assoc: Vec<(Option<String>, String)>,
}

fn parse_vhdl_instances(arch: &str) -> Vec<VhInst> {
    static R: OnceLock<(Regex, Regex, Regex)> = OnceLock::new();
    let (inst, map, named) = R.get_or_init(|| {
        (
            re(r"(?i)\b(\w+)\s*:\s*(?:entity\s+(?:\w+\.)?(\w+)(?:\s*\(\s*\w+\s*\))?|component\s+(\w+)|configuration\s+(?:\w+\.)?(\w+)|(\w+))\s*((?:generic|port)\s+map\s*\()"),
            re(r"(?i)^\s*(generic|port)\s+map\s*\("),
            re(r"(?s)^(\w+)\s*(?:\([^)]*\))?\s*=>\s*(.*)$"),
        )
    });
    let chars: Vec<char> = arch.chars().collect();
    let mut out = vec![];
    let mut at = 0usize;
    while let Some(m) = inst.captures_at(arch, at) {
        let unit = m.get(2).or(m.get(3)).or(m.get(4)).or(m.get(5)).map(|x| x.as_str().to_string()).unwrap_or_default();
        let map_start = m.get(6).expect("map").start();
        at = map_start.max(at + 1);
        if vhdl_keywords().contains(m[1].to_ascii_lowercase().as_str()) || m.get(5).is_some_and(|x| vhdl_keywords().contains(x.as_str().to_ascii_lowercase().as_str())) {
            continue;
        }
        let mut i = char_index(arch, map_start);
        let mut maps: HashMap<String, String> = HashMap::new();
        for _ in 0..2 {
            let rest: String = chars[i.min(chars.len())..(i + 64).min(chars.len())].iter().collect();
            let Some(mm) = map.captures(&rest) else { break };
            let open = i + mm[0].chars().count() - 1;
            let Some(close) = close_paren(&chars, open) else { break };
            maps.insert(mm[1].to_ascii_lowercase(), chars[open + 1..close - 1].iter().collect());
            i = close;
        }
        let Some(port) = maps.get("port") else { continue };
        let assoc = |body: &str| -> Vec<(Option<String>, String)> {
            split_top(body, ',')
                .into_iter()
                .map(|a| match named.captures(&a) {
                    Some(c) => (Some(c[1].to_string()), c[2].trim().to_string()),
                    None => (None, a.trim().to_string()),
                })
                .collect()
        };
        let generics = assoc(maps.get("generic").map(String::as_str).unwrap_or("")).into_iter().filter_map(|(k, v)| k.map(|k| (k, num_or_str(&v)))).collect();
        out.push(VhInst { label: m[1].to_string(), unit, generics, assoc: assoc(port) });
        at = arch.char_indices().nth(i).map(|(b, _)| b).unwrap_or(arch.len()).max(at);
    }
    out
}

/// VHDL → fpga-block of its top level; None without an architecture that instantiates blocks.
pub fn parse_vhdl(text: &str, inputs: &str, outputs: &str) -> Option<HdlImport> {
    let src = strip_vhdl(text);
    let (entities, components) = parse_decls(&src);
    static R: OnceLock<Regex> = OnceLock::new();
    let heads: Vec<(usize, String)> = R.get_or_init(|| re(r"(?i)\barchitecture\s+(\w+)\s+of\s+(\w+)\s+is\b")).captures_iter(&src).map(|c| (c.get(0).expect("m").start(), c[2].to_string())).collect();
    if heads.is_empty() {
        return None;
    }
    let archs: Vec<(String, String, Vec<VhInst>)> = heads
        .iter()
        .enumerate()
        .map(|(k, (start, ent))| {
            let end = heads.get(k + 1).map(|h| h.0).unwrap_or(src.len());
            let text = src[*start..end].to_string();
            let insts = parse_vhdl_instances(&text);
            (ent.clone(), text, insts)
        })
        .collect();
    let used: HashSet<String> = archs.iter().flat_map(|a| a.2.iter().map(|i| i.unit.to_ascii_lowercase())).collect();
    let mut with: Vec<&(String, String, Vec<VhInst>)> = archs.iter().filter(|a| !a.2.is_empty()).collect();
    with.sort_by_key(|a| std::cmp::Reverse(a.2.len()));
    let top = with.iter().find(|a| !used.contains(&a.0.to_ascii_lowercase())).or(with.first())?;
    let spell: std::cell::RefCell<HashMap<String, String>> = std::cell::RefCell::new(HashMap::new());
    let say = |n: &str| -> String { spell.borrow_mut().entry(n.to_ascii_lowercase()).or_insert_with(|| n.to_string()).clone() };
    let ent = entities.get(&top.0.to_ascii_lowercase());
    let top_ports: Vec<RawPort> = ent.map(|e| e.ports.iter().map(|p| RawPort { name: say(&p.name), dir: Some(p.dir), width: p.width.clone() }).collect()).unwrap_or_default();
    let empty = HashMap::new();
    let gens = ent.map(|e| &e.generics).unwrap_or(&empty);
    let mut wire_width: HashMap<String, Option<NumOrStr>> = HashMap::new();
    static S: OnceLock<Regex> = OnceLock::new();
    for m in S.get_or_init(|| re(r"(?i)\bsignal\s+([\w\s,]+?)\s*:\s*([^;:]+?)\s*(?::=[^;]*)?;")).captures_iter(&top.1) {
        for nm in m[1].split(',').map(str::trim).filter(|s| !s.is_empty()) {
            wire_width.insert(say(nm), vhdl_width(&m[2], gens));
        }
    }
    for p in &top_ports {
        wire_width.insert(p.name.clone(), p.width.clone());
    }
    let declared: HashSet<String> = spell.borrow().keys().cloned().collect();
    static SIG: OnceLock<(Regex, Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (strs, based, chr, attr, ident) = SIG.get_or_init(|| (re(r#""[^"]*""#), re(r"(?i)\b\d+#[0-9a-f_]+#"), re(r"'[^']'"), re(r"'\w+"), re(r"\b([A-Za-z]\w*)\b(\s*\()?")));
    let mut instances = vec![];
    for inst in &top.2 {
        let key = inst.unit.to_ascii_lowercase();
        let decl = entities.get(&key).or_else(|| components.get(&key));
        let mut ports: Vec<RawPort> = vec![];
        let mut conns = vec![];
        for (k, (formal, actual)) in inst.assoc.iter().enumerate() {
            let d = match formal {
                Some(f) => decl.and_then(|d| d.ports.iter().find(|p| p.name.eq_ignore_ascii_case(f))),
                None => decl.and_then(|d| d.ports.get(k)),
            };
            let name = d.map(|d| d.name.clone()).or(formal.clone()).unwrap_or_else(|| format!("#{}", k + 1));
            if actual.eq_ignore_ascii_case("open") || ports.iter().any(|p| p.name == name) {
                continue;
            }
            let g = match d.and_then(|d| d.width.clone()) {
                Some(NumOrStr::Str(w)) => inst.generics.iter().find(|(gk, _)| gk.eq_ignore_ascii_case(&w)).and_then(|(_, v)| v.as_f64()),
                _ => None,
            };
            let width = match d {
                Some(d) => match g {
                    Some(v) => Some(NumOrStr::Num(Num(v))),
                    None => d.width.clone(),
                },
                None => None,
            };
            ports.push(RawPort { name: name.clone(), dir: d.map(|d| d.dir).or_else(|| guess_dir(&name)), width });
            let s = strs.replace_all(actual, " ");
            let s = based.replace_all(&s, " ");
            let s = chr.replace_all(&s, " ");
            let s = attr.replace_all(&s, " ").to_string();
            let mut signals = vec![];
            for m in ident.captures_iter(&s) {
                let k = m[1].to_ascii_lowercase();
                if vhdl_keywords().contains(k.as_str()) {
                    continue;
                }
                if m.get(2).is_some() && !declared.contains(&k) {
                    continue;
                }
                signals.push(say(&m[1]));
            }
            let single = actual.chars().all(|c| c.is_alphanumeric() || c == '_').then(|| say(actual)).filter(|s| !s.is_empty());
            conns.push(Conn { port: name, signals, single });
        }
        instances.push(Instance { ty: decl.map(|d| d.name.clone()).unwrap_or_else(|| inst.unit.clone()), name: inst.label.clone(), defined: entities.contains_key(&key), params: inst.generics.clone(), ports, conns });
    }
    let t = Top { name: ent.map(|e| e.name.clone()).unwrap_or_else(|| top.0.clone()), ports: top_ports, wire_width, instances };
    Some(build_hdl_diagram(&t, inputs, outputs))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verilog_axi_stream_and_clock_domains() {
        let v = r#"
        module fifo #(parameter W = 64) (input wire s_axis_aclk, input wire [W-1:0] s_axis_tdata, input wire s_axis_tvalid, output wire s_axis_tready,
                     input wire m_axis_aclk, output wire [W-1:0] m_axis_tdata, output wire m_axis_tvalid, input wire m_axis_tready);
        endmodule
        module src (input wire clk, output wire [63:0] m_axis_tdata, output wire m_axis_tvalid, input wire m_axis_tready); endmodule
        module top (input wire clk_a, input wire clk_b);
          wire [63:0] d; wire v, r; wire [63:0] d2; wire v2, r2;
          src u_src (.clk(clk_a), .m_axis_tdata(d), .m_axis_tvalid(v), .m_axis_tready(r));
          fifo #(.W(64)) u_fifo (.s_axis_aclk(clk_a), .s_axis_tdata(d), .s_axis_tvalid(v), .s_axis_tready(r),
                        .m_axis_aclk(clk_b), .m_axis_tdata(d2), .m_axis_tvalid(v2), .m_axis_tready(r2));
        endmodule"#;
        let r = parse_verilog(v, "Inputs", "Outputs").unwrap();
        assert_eq!(r.module, "top");
        assert_eq!(r.blocks, 2);
        let s = r.diagram.edges.iter().find(|e| e.edge_type == "signal").expect("signal");
        assert_eq!((s.source.as_str(), s.target.as_str()), ("u_src", "u_fifo"));
        assert_eq!(s.data.iface.as_deref(), Some("AXI4-Stream"));
        assert!(r.diagram.edges.iter().any(|e| e.edge_type == "clock"));
    }

    #[test]
    fn vhdl_instances() {
        let v = r#"
        entity counter is generic (W : integer := 8); port (clk : in std_logic; q : out std_logic_vector(W-1 downto 0)); end entity;
        entity top is port (clk : in std_logic; led : out std_logic_vector(7 downto 0)); end entity;
        architecture rtl of top is
          signal count : std_logic_vector(7 downto 0);
        begin
          u_cnt : entity work.counter generic map (W => 8) port map (clk => clk, q => count);
          led <= count;
        end architecture;"#;
        let r = parse_vhdl(v, "Inputs", "Outputs").unwrap();
        assert_eq!(r.module, "top");
        let cnt = r.diagram.nodes.iter().find(|n| n.id == "u_cnt").expect("block");
        assert_eq!(cnt.data.ip_type.as_deref(), Some("module"));
        assert!(r.diagram.edges.iter().any(|e| e.edge_type == "clock" && e.target == "u_cnt"));
    }
}
