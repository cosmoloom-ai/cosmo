//! Vivado IP Integrator block designs (`.bd`, JSON) and Quartus Platform
//! Designer systems (`.qsys`, XML) → `fpga-block`. Only the text is read.
//!
//! Vivado: every leaf cell is a block (VLNV → vendor IP and kind, at most 40
//! parameters), hierarchies become subsystem frames, nets and interface nets
//! are followed through hierarchy pins (union-find), interfaces from the
//! bus definition and `PROTOCOL`, clocks / resets from port types and names,
//! frequencies from `FREQ_HZ`, clk_wiz and the Zynq PS, address segments on
//! the edges into a slave.
//!
//! Qsys: enabled `<module>`s are blocks, `<connection>`s the edges (Avalon,
//! Avalon-ST, AXI, clock, reset, interrupt, conduit), exported
//! `<interface>`s the I/O blocks.

use super::Warning;
use super::hdl::{Ids, clock_re, domain_frames, freq_text, guess_dir, ip_type_of, reset_re, set_domains};
use crate::diagrams::{Diagram, Edge, EdgeData, Node, NodeData, Num, NumOrStr, Port, Tri};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

pub struct BlockImport {
    pub diagram: Diagram,
    pub module: String,
    pub blocks: usize,
    pub links: usize,
    pub warnings: Vec<Warning>,
}

const MAX_PARAMS: usize = 40;

fn obj(v: Option<&Value>) -> Map<String, Value> {
    match v {
        Some(Value::Object(m)) => m.clone(),
        _ => Map::new(),
    }
}
fn str_of(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}
fn pval(params: &Map<String, Value>, key: &str) -> Option<String> {
    let p = params.get(key)?;
    str_of(obj(Some(p)).get("value")).or_else(|| str_of(Some(p)))
}
fn param_value(v: &str) -> Value {
    if v.len() < 16 && let Ok(i) = v.parse::<i64>() { Value::from(i) } else { Value::String(v.into()) }
}

fn iface_of(def: Option<&str>, protocol: Option<&str>, name: &str) -> &'static str {
    let d = def.unwrap_or("").to_ascii_lowercase();
    let lname = name.to_ascii_lowercase();
    if d.contains(":axis:") {
        return "AXI4-Stream";
    }
    if d.contains(":aximm:") {
        return match protocol {
            Some(p) if p.to_ascii_lowercase().contains("lite") => "AXI4-Lite",
            Some(_) => "AXI4",
            None if lname.contains("lite") => "AXI4-Lite",
            None => "AXI4",
        };
    }
    if d.contains("avalon_streaming") || d.contains("avalon_st") {
        return "Avalon-ST";
    }
    if d.contains("avalon") {
        return "Avalon-MM";
    }
    if d.contains(":apb:") {
        return "APB";
    }
    if d.contains(":clock:") {
        return "clock";
    }
    if d.contains(":reset:") {
        return "reset";
    }
    if !d.is_empty() {
        return "native";
    }
    if lname.contains("axis") {
        "AXI4-Stream"
    } else if lname.contains("axi_lite") || lname.contains("axilite") || lname.contains("axil") {
        "AXI4-Lite"
    } else if lname.contains("axi") {
        "AXI4"
    } else if lname.contains("apb") {
        "APB"
    } else {
        "native"
    }
}

struct Cell {
    name_path: String,
    vlnv: Option<String>,
    params: Map<String, Value>,
    ifaces: Map<String, Value>,
    ports: Map<String, Value>,
    hier: bool,
    parent: Option<String>,
}

struct Desc {
    node: String,
    port: String,
    iface: &'static str,
    dir: Option<&'static str>,
    width: Option<f64>,
    freq: Option<String>,
    stated: bool,
}

fn add_port(ports_of: &mut Vec<(String, Vec<Port>)>, node: &str, p: Port) {
    let idx = match ports_of.iter().position(|x| x.0 == node) {
        Some(i) => i,
        None => {
            ports_of.push((node.to_string(), vec![]));
            ports_of.len() - 1
        }
    };
    let list = &mut ports_of[idx].1;
    match list.iter_mut().find(|x| x.name == p.name) {
        Some(had) => {
            if had.width.is_absent() && !p.width.is_absent() {
                had.width = p.width;
            }
        }
        None => list.push(p),
    }
}

/// A Vivado block design → fpga-block; None when the text is not one.
pub fn parse_vivado_bd(text: &str, inputs: &str, outputs: &str) -> Option<BlockImport> {
    let json: Value = serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()?;
    let design = obj(json.get("design"));
    if obj(design.get("components")).is_empty() {
        return None;
    }
    let mut warnings = vec![];
    let design_name = str_of(obj(design.get("design_info")).get("name")).unwrap_or_else(|| "design".into());
    let mut cells: Vec<(String, Cell)> = vec![];
    let mut nets: Vec<(String, bool, String, Vec<String>)> = vec![]; // scope, iface, name, ends
    let mut stack: Vec<(Map<String, Value>, String, Option<String>, usize)> = vec![(design.clone(), String::new(), None, 0)];
    while let Some((scope, prefix, parent, depth)) = stack.pop() {
        if depth > 32 {
            continue;
        }
        for (name, raw) in obj(scope.get("components")) {
            let c = obj(Some(&raw));
            let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let hier = !obj(c.get("components")).is_empty();
            cells.push((path.clone(), Cell { name_path: path.clone(), vlnv: str_of(c.get("vlnv")), params: obj(c.get("parameters")), ifaces: obj(c.get("interface_ports")), ports: obj(c.get("ports")), hier, parent: parent.clone() }));
            if hier {
                stack.push((c, path.clone(), Some(path), depth + 1));
            }
        }
        for (name, raw) in obj(scope.get("interface_nets")) {
            if let Some(Value::Array(ends)) = obj(Some(&raw)).get("interface_ports") {
                nets.push((prefix.clone(), true, name, ends.iter().filter_map(|e| e.as_str().map(str::to_string)).collect()));
            }
        }
        for (name, raw) in obj(scope.get("nets")) {
            if let Some(Value::Array(ends)) = obj(Some(&raw)).get("ports") {
                nets.push((prefix.clone(), false, name, ends.iter().filter_map(|e| e.as_str().map(str::to_string)).collect()));
            }
        }
    }
    let cell = |p: &str| cells.iter().find(|c| c.0 == p).map(|c| &c.1);
    // union-find over "<cell path>/<pin>"
    let mut up: HashMap<String, String> = HashMap::new();
    fn find(up: &HashMap<String, String>, k: &str) -> String {
        let mut k = k.to_string();
        let mut guard = 0;
        while let Some(p) = up.get(&k) {
            if *p == k || guard > 100_000 {
                break;
            }
            k = p.clone();
            guard += 1;
        }
        k
    }
    let key_of = |scope: &str, e: &str| if !scope.is_empty() { format!("{scope}/{e}") } else if e.contains('/') { e.to_string() } else { format!("@top/{e}") };
    for (scope, _, _, ends) in &nets {
        let keys: Vec<String> = ends.iter().map(|e| key_of(scope, e)).collect();
        for k in &keys {
            let (a, b) = (find(&up, k), find(&up, &keys[0]));
            if a != b {
                up.insert(a, b);
            }
        }
    }
    struct Group {
        iface: bool,
        name: String,
        depth: usize,
        ends: Vec<String>,
    }
    let mut groups: Vec<(String, Group)> = vec![];
    let mut unresolved = 0;
    for (scope, iface, name, ends) in &nets {
        for e in ends {
            let k = key_of(scope, e);
            let r = find(&up, &k);
            let depth = if scope.is_empty() { 0 } else { scope.split('/').count() };
            let gi = match groups.iter().position(|g| g.0 == r) {
                Some(i) => i,
                None => {
                    groups.push((r.clone(), Group { iface: *iface, name: name.clone(), depth, ends: vec![] }));
                    groups.len() - 1
                }
            };
            let g = &mut groups[gi].1;
            if depth < g.depth {
                g.name = name.clone();
                g.depth = depth;
            }
            let owner = &k[..k.rfind('/').unwrap_or(0)];
            if owner == "@top" || cell(owner).is_some_and(|c| !c.hier) {
                if !g.ends.contains(&k) {
                    g.ends.push(k.clone());
                }
            } else if cell(owner).is_none() {
                unresolved += 1;
            }
        }
    }
    let mut ids = Ids::default();
    let mut node_of: Vec<(String, String)> = vec![];
    let mut nodes: Vec<Node> = vec![];
    for (path, c) in &cells {
        if c.hier {
            continue;
        }
        let id = ids.make(&path.replace('/', "_"));
        node_of.push((path.clone(), id.clone()));
        let parts: Vec<&str> = c.vlnv.as_deref().unwrap_or("").split(':').collect();
        let ip_name = parts.get(2).filter(|s| !s.is_empty()).map(|s| s.to_string());
        let lib = parts.get(1).copied().unwrap_or("");
        let ip_type = match lib {
            "module_ref" => "module",
            "hls" => "hls",
            _ => ip_type_of(ip_name.as_deref().unwrap_or(&c.name_path), false),
        };
        let mut keys: Vec<&String> = c.params.keys().collect();
        keys.sort();
        let entries: Vec<(String, String)> = keys.into_iter().filter_map(|k| pval(&c.params, k).map(|v| (k.clone(), v))).collect();
        if entries.len() > MAX_PARAMS {
            warnings.push(Warning { code: "paramsTruncated".into(), n: Some(entries.len() - MAX_PARAMS), name: Some(path.clone()) });
        }
        let params: Map<String, Value> = entries.iter().take(MAX_PARAMS).map(|(k, v)| (k.clone(), param_value(v))).collect();
        nodes.push(Node {
            id,
            node_type: "ip".into(),
            label: path.clone(),
            description: c.vlnv.clone(),
            data: NodeData { ip_type: Some(ip_type.into()), vendor_ip: Tri::from_opt(ip_name), params: (!params.is_empty()).then_some(params), ports: Some(vec![]), ..Default::default() },
            ..Default::default()
        });
    }
    let node_id = |p: &str| node_of.iter().find(|x| x.0 == p).map(|x| x.1.clone());
    let top_ports = obj(design.get("ports"));
    let top_ifaces = obj(design.get("interface_ports"));
    let describe = |key: &str| -> Option<Desc> {
        let slash = key.rfind('/')?;
        let (owner, port) = (&key[..slash], &key[slash + 1..]);
        if owner == "@top" {
            let p = obj(top_ports.get(port));
            let ip = obj(top_ifaces.get(port));
            let typ = str_of(p.get("type"));
            let is_if = top_ifaces.contains_key(port);
            let iface = if is_if {
                iface_of(str_of(ip.get("vlnv_bus_definition")).or(str_of(ip.get("vlnv"))).as_deref(), pval(&obj(ip.get("parameters")), "PROTOCOL").as_deref(), port)
            } else if typ.as_deref() == Some("clk") {
                "clock"
            } else if typ.as_deref() == Some("rst") {
                "reset"
            } else {
                "native"
            };
            let dir = if is_if {
                match str_of(ip.get("mode")).map(|m| m.to_ascii_lowercase()).as_deref() {
                    Some("slave") => "out",
                    Some("master") => "in",
                    _ => "inout",
                }
            } else {
                match str_of(p.get("direction")).as_deref() {
                    Some("I") => "out",
                    Some("O") => "in",
                    _ => "inout",
                }
            };
            let hz: f64 = pval(&obj(p.get("parameters")), "FREQ_HZ").or_else(|| pval(&obj(ip.get("parameters")), "FREQ_HZ")).and_then(|v| v.parse().ok()).unwrap_or(0.);
            let (l, r): (Option<f64>, Option<f64>) = (str_of(p.get("left")).and_then(|v| v.parse().ok()), str_of(p.get("right")).and_then(|v| v.parse().ok()));
            return Some(Desc { node: "@top".into(), port: port.into(), iface, dir: Some(dir), width: l.zip(r).map(|(l, r)| (l - r).abs() + 1.), freq: freq_text(Some(hz)), stated: is_if });
        }
        let c = cell(owner)?;
        let node = node_id(owner)?;
        let ip = obj(c.ifaces.get(port));
        let p = obj(c.ports.get(port));
        let typ = str_of(p.get("type"));
        let mode = str_of(ip.get("mode"));
        let def = str_of(ip.get("vlnv_bus_definition")).or(str_of(ip.get("vlnv")));
        let is_if = mode.is_some() || def.is_some();
        let iface = if typ.as_deref() == Some("clk") || (!is_if && clock_re().is_match(port)) {
            "clock"
        } else if typ.as_deref() == Some("rst") || (!is_if && reset_re().is_match(port)) {
            "reset"
        } else {
            iface_of(def.as_deref(), pval(&obj(ip.get("parameters")), "PROTOCOL").as_deref(), port)
        };
        let dir = match &mode {
            Some(m) if m.to_ascii_lowercase().contains("master") => Some("out"),
            Some(m) if m.to_ascii_lowercase().contains("slave") => Some("in"),
            Some(_) => None,
            None => match str_of(p.get("direction")).as_deref() {
                Some("O") => Some("out"),
                Some("I") => Some("in"),
                Some("IO") => Some("inout"),
                _ => guess_dir(port).or(if port.starts_with('M') && port.chars().nth(1).is_some_and(|c| c.is_ascii_digit() || c == '_') || port.starts_with("m_") {
                    Some("out")
                } else if port.starts_with('S') && port.chars().nth(1).is_some_and(|c| c.is_ascii_digit() || c == '_') || port.starts_with("s_") {
                    Some("in")
                } else {
                    None
                }),
            },
        };
        let mut hz: f64 = pval(&obj(p.get("parameters")), "FREQ_HZ").or_else(|| pval(&obj(ip.get("parameters")), "FREQ_HZ")).and_then(|v| v.parse().ok()).unwrap_or(0.);
        let mhz = |k: &str| -> f64 { pval(&c.params, k).or_else(|| pval(&c.params, &format!("CONFIG.{k}"))).and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.) * 1e6 };
        let lp = port.to_ascii_lowercase();
        if hz <= 0.
            && let Some(n) = lp.strip_prefix("clk_out")
            && n.chars().all(|c| c.is_ascii_digit())
            && !n.is_empty()
        {
            hz = mhz(&format!("CLKOUT{n}_REQUESTED_OUT_FREQ"));
        }
        if hz <= 0.
            && let Some(n) = lp.strip_prefix("fclk_clk")
            && n.len() == 1
        {
            hz = mhz(&format!("PCW_FPGA{n}_PERIPHERAL_FREQMHZ"));
        }
        if hz <= 0.
            && let Some(n) = lp.strip_prefix("pl_clk")
            && n.len() == 1
        {
            hz = mhz(&format!("PSU__CRL_APB__PL{n}_REF_CTRL__FREQMHZ"));
        }
        let bytes: f64 = pval(&obj(ip.get("parameters")), "TDATA_NUM_BYTES").and_then(|v| v.parse().ok()).unwrap_or(0.);
        let dw: f64 = pval(&obj(ip.get("parameters")), "DATA_WIDTH").and_then(|v| v.parse().ok()).unwrap_or(0.);
        let (l, r): (Option<f64>, Option<f64>) = (str_of(p.get("left")).and_then(|v| v.parse().ok()), str_of(p.get("right")).and_then(|v| v.parse().ok()));
        let width = if bytes > 0. {
            Some(bytes * 8.)
        } else if dw > 0. {
            Some(dw)
        } else {
            l.zip(r).map(|(l, r)| (l - r).abs() + 1.)
        };
        Some(Desc { node, port: port.into(), iface, dir, width, freq: freq_text(Some(hz)), stated: def.is_some() })
    };
    let mut edges: Vec<Edge> = vec![];
    let mut edge_ids: HashSet<String> = HashSet::new();
    let mut clock_of: HashMap<String, Vec<String>> = HashMap::new();
    let mut domain_freq: HashMap<String, Option<String>> = HashMap::new();
    let mut ports_of: Vec<(String, Vec<Port>)> = vec![];
    let (mut top_in, mut top_out): (Option<String>, Option<String>) = (None, None);
    for (_, g) in &groups {
        let descs: Vec<Option<Desc>> = g.ends.iter().map(|k| describe(k)).collect();
        unresolved += descs.iter().filter(|d| d.is_none()).count();
        let es: Vec<Desc> = descs.into_iter().flatten().collect();
        if es.len() < 2 {
            for e in es.iter().filter(|e| e.node != "@top") {
                add_port(&mut ports_of, &e.node, Port { name: e.port.clone(), dir: e.dir.unwrap_or("inout").into(), iface: (e.iface != "native").then(|| e.iface.into()), ..Default::default() });
            }
            continue;
        }
        let clock = es.iter().any(|e| e.iface == "clock") || (!g.iface && clock_re().is_match(&g.name));
        let reset = !clock && (es.iter().any(|e| e.iface == "reset") || (!g.iface && reset_re().is_match(&g.name)));
        let ty = if clock { "clock" } else if reset { "reset" } else { "signal" };
        let di = es.iter().position(|e| e.dir == Some("out")).or_else(|| es.iter().position(|e| e.dir == Some("inout"))).unwrap_or(0);
        let freq = es.iter().find_map(|e| e.freq.clone());
        let iface = if g.iface {
            // a stated AXI4-Lite end (PROTOCOL) is more specific than a plain AXI4 one
            let stated: Vec<&'static str> = es.iter().filter(|e| e.stated).map(|e| e.iface).filter(|f| *f != "native").collect();
            Some(if stated.contains(&"AXI4-Lite") && stated.iter().all(|f| matches!(*f, "AXI4" | "AXI4-Lite")) {
                "AXI4-Lite"
            } else {
                stated.first().copied().or_else(|| es.iter().map(|e| e.iface).find(|f| *f != "native")).unwrap_or("native")
            })
        } else {
            None
        };
        let width = es.iter().find_map(|e| e.width);
        let mut io_id = |n: &str, dir_in: bool, ids: &mut Ids| -> String {
            if n != "@top" {
                return n.to_string();
            }
            if dir_in { top_out.get_or_insert_with(|| ids.make("top_out")).clone() } else { top_in.get_or_insert_with(|| ids.make("top_in")).clone() }
        };
        let src = io_id(&es[di].node, false, &mut ids);
        for (k, e) in es.iter().enumerate() {
            let tgt = io_id(&e.node, k != di, &mut ids);
            if k == di || tgt == src {
                continue;
            }
            let port_iface = if ty == "clock" {
                Some("clock")
            } else if ty == "reset" {
                Some("reset")
            } else {
                iface.filter(|i| *i != "native")
            };
            let w = if ty == "signal" { Tri::from_opt(width.map(|w| NumOrStr::Num(Num(w)))) } else { Tri::Absent };
            let d = &es[di];
            add_port(&mut ports_of, &src, Port { name: d.port.clone(), dir: if d.node == "@top" { "out".into() } else { d.dir.unwrap_or("out").into() }, iface: port_iface.map(str::to_string), width: if width.is_some() && ty == "signal" { w.clone() } else { Tri::Absent }, ..Default::default() });
            add_port(&mut ports_of, &tgt, Port {
                name: e.port.clone(),
                dir: if e.node == "@top" {
                    "in".into()
                } else if e.dir == Some("out") {
                    "inout".into()
                } else {
                    e.dir.unwrap_or("in").into()
                },
                iface: port_iface.map(str::to_string),
                width: if width.is_some() && ty == "signal" { w.clone() } else { Tri::Absent },
                ..Default::default()
            });
            let mut id = format!("{}-{src}-{tgt}", if ty == "signal" { "s" } else { ty });
            let root = id.clone();
            let mut i = 2;
            while edge_ids.contains(&id) {
                id = format!("{root}-{i}");
                i += 1;
            }
            edge_ids.insert(id.clone());
            if ty == "clock" {
                let v = clock_of.entry(tgt.clone()).or_default();
                if !v.contains(&g.name) {
                    v.push(g.name.clone());
                }
                if domain_freq.get(&g.name).is_none_or(|f| f.is_none()) {
                    domain_freq.insert(g.name.clone(), freq.clone());
                }
            }
            edges.push(Edge {
                id,
                source: src.clone(),
                target: tgt,
                edge_type: ty.into(),
                data: EdgeData {
                    net: Some(g.name.clone()),
                    source_pin: Some(d.port.clone()),
                    target_pin: Some(e.port.clone()),
                    iface: if ty == "signal" { port_iface.map(str::to_string) } else { None },
                    width: if ty == "signal" && width.is_some_and(|w| w > 1.) { w } else { Tri::Absent },
                    clock_domain: (ty == "clock").then(|| g.name.clone()),
                    frequency: if ty == "clock" { Tri::from_opt(freq.clone()) } else { Tri::Absent },
                    ..Default::default()
                },
                ..Default::default()
            });
        }
    }
    // address segments
    for (_, master) in obj(design.get("addressing")) {
        for (_, space) in obj(obj(Some(&master)).get("address_spaces")) {
            for (_, seg) in obj(obj(Some(&space)).get("segments")) {
                let s = obj(Some(&seg));
                let (Some(block), Some(offset)) = (str_of(s.get("address_block")), str_of(s.get("offset"))) else { continue };
                let parts: Vec<&str> = block.trim_start_matches('/').split('/').collect();
                if parts.len() < 2 {
                    continue;
                }
                let iface = parts[parts.len() - 2];
                let cellp = parts[..parts.len() - 2].join("/");
                let Some(node) = node_id(&cellp) else { continue };
                let range = str_of(s.get("range"));
                for e in edges.iter_mut() {
                    if e.target == node && e.data.target_pin.as_deref() == Some(iface) && e.data.address.is_none() {
                        e.data.address = Some(match &range {
                            Some(r) => format!("{offset} ({r})"),
                            None => offset.clone(),
                        });
                    }
                }
            }
        }
    }
    if let Some(id) = &top_in {
        nodes.push(Node { id: id.clone(), node_type: "ip".into(), label: format!("{design_name} · {inputs}"), data: NodeData { ip_type: Some("io".into()), ports: Some(vec![]), ..Default::default() }, ..Default::default() });
    }
    if let Some(id) = &top_out {
        nodes.push(Node { id: id.clone(), node_type: "ip".into(), label: format!("{design_name} · {outputs}"), data: NodeData { ip_type: Some("io".into()), ports: Some(vec![]), ..Default::default() }, ..Default::default() });
    }
    for n in nodes.iter_mut().filter(|n| n.node_type == "ip") {
        n.data.ports = Some(ports_of.iter().find(|x| x.0 == n.id).map(|x| x.1.clone()).unwrap_or_default());
    }
    let io: HashSet<String> = [top_in.clone(), top_out.clone()].into_iter().flatten().collect();
    set_domains(&mut nodes, &clock_of, &io);
    let hiers: Vec<&Cell> = cells.iter().map(|c| &c.1).filter(|c| c.hier).collect();
    if !hiers.is_empty() {
        let frame_ids: Vec<(String, String)> = hiers.iter().map(|h| (h.name_path.clone(), ids.make(&format!("hier-{}", h.name_path.replace('/', "_"))))).collect();
        for h in &hiers {
            let contains: Vec<String> = cells
                .iter()
                .filter(|c| c.1.parent.as_deref() == Some(h.name_path.as_str()))
                .filter_map(|c| if c.1.hier { frame_ids.iter().find(|f| f.0 == c.0).map(|f| f.1.clone()) } else { node_id(&c.0) })
                .collect();
            nodes.push(Node {
                id: frame_ids.iter().find(|f| f.0 == h.name_path).map(|f| f.1.clone()).unwrap_or_default(),
                node_type: "zone".into(),
                label: h.name_path.clone(),
                data: NodeData { scope: Some("subsystem".into()), contains: Some(contains), ..Default::default() },
                ..Default::default()
            });
        }
    } else {
        let frames = domain_frames(&nodes, &mut ids, &|cd| domain_freq.get(cd).cloned().flatten());
        nodes.extend(frames);
    }
    if unresolved > 0 {
        warnings.push(Warning::count("unresolvedEnds", unresolved));
    }
    let links = edges.len();
    Some(BlockImport {
        diagram: Diagram { kind: "fpga-block".into(), nodes, edges, meta: Some(serde_json::json!({ "generatedBy": "cosmo-editor" })), ..Default::default() },
        module: design_name,
        blocks: node_of.len(),
        links,
        warnings,
    })
}

// ---- Qsys ------------------------------------------------------------------

/// A small XML element tree (elements, attributes, text; no DTDs, no namespaces).
#[derive(Clone, Debug, Default)]
pub struct XmlEl {
    pub tag: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XmlEl>,
    pub text: String,
}

impl XmlEl {
    pub fn attr(&self, k: &str) -> Option<&str> {
        self.attrs.iter().find(|a| a.0 == k).map(|a| a.1.as_str())
    }
    pub fn all(&self, tag: &str) -> Vec<&XmlEl> {
        let mut out = vec![];
        let mut stack: Vec<&XmlEl> = self.children.iter().rev().collect();
        while let Some(e) = stack.pop() {
            if e.tag == tag {
                out.push(e);
            }
            for c in e.children.iter().rev() {
                stack.push(c);
            }
        }
        out
    }
}

fn decode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|e| *e < 12) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "amp" => Some('&'),
            e if e.starts_with("#x") || e.starts_with("#X") => u32::from_str_radix(&e[2..], 16).ok().and_then(char::from_u32),
            e if e.starts_with('#') => e[1..].parse().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Elements of an XML text; unclosed elements close at the end (a partial paste). Depth is capped.
pub fn parse_xml(text: &str) -> (XmlEl, bool) {
    let re = regex::Regex::new(r#"(?s)<!--.*?-->|<!\[CDATA\[(.*?)\]\]>|<\?.*?\?>|<!DOCTYPE[^>]*>|<(/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(/?)>|([^<]+)"#).expect("xml regex");
    let attr = regex::Regex::new(r#"([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')"#).expect("attr regex");
    let mut stack: Vec<XmlEl> = vec![XmlEl { tag: "#root".into(), ..Default::default() }];
    let mut balanced = true;
    for m in re.captures_iter(text) {
        if let Some(c) = m.get(1) {
            stack.last_mut().expect("root").text.push_str(c.as_str());
        } else if let Some(t) = m.get(6) {
            stack.last_mut().expect("root").text.push_str(&decode(t.as_str()));
        } else if let Some(tag) = m.get(3) {
            let tag = tag.as_str();
            if m.get(2).is_some_and(|s| s.as_str() == "/") {
                match stack.iter().rposition(|e| e.tag == tag) {
                    Some(at) if at > 0 => {
                        if at != stack.len() - 1 {
                            balanced = false;
                        }
                        while stack.len() > at {
                            let el = stack.pop().expect("el");
                            stack.last_mut().expect("parent").children.push(el);
                        }
                    }
                    _ => balanced = false,
                }
                continue;
            }
            let attrs: Vec<(String, String)> = attr.captures_iter(m.get(4).map(|x| x.as_str()).unwrap_or("")).map(|a| (a[1].to_string(), decode(a.get(2).or(a.get(3)).map(|x| x.as_str()).unwrap_or("")))).collect();
            let el = XmlEl { tag: tag.into(), attrs, ..Default::default() };
            if m.get(5).is_some_and(|s| s.as_str() == "/") || stack.len() > 128 {
                stack.last_mut().expect("parent").children.push(el);
            } else {
                stack.push(el);
            }
        }
    }
    if stack.len() > 1 {
        balanced = false;
    }
    while stack.len() > 1 {
        let el = stack.pop().expect("el");
        stack.last_mut().expect("parent").children.push(el);
    }
    (stack.pop().unwrap_or_default(), balanced)
}

fn conn_kind(kind: &str) -> (&'static str, bool) {
    let k = kind.to_ascii_lowercase();
    match k.as_str() {
        "avalon" => ("Avalon-MM", false),
        "avalon_streaming" => ("Avalon-ST", false),
        "axi4lite" => ("AXI4-Lite", false),
        k if k.starts_with("axi") => ("AXI4", false),
        "clock" => ("clock", false),
        "reset" => ("reset", false),
        "interrupt" => ("native", true),
        _ => ("native", false),
    }
}

/// A Platform Designer system (.qsys XML) → fpga-block; None when the text is not one.
pub fn parse_qsys(text: &str, inputs: &str, outputs: &str) -> Option<BlockImport> {
    if !text.contains("<system") && !(text.contains("<module") && text.contains("kind=")) {
        return None;
    }
    let (root, balanced) = parse_xml(text);
    let system = root.all("system").into_iter().next().cloned().unwrap_or(root);
    let modules: Vec<&XmlEl> = system.all("module").into_iter().filter(|m| m.attr("name").is_some() && !matches!(m.attr("enabled"), Some("0") | Some("false"))).collect();
    if modules.is_empty() {
        return None;
    }
    let mut warnings = vec![];
    if !balanced {
        warnings.push(Warning::new("unbalanced"));
    }
    let name = system.attr("name").unwrap_or("system").to_string();
    let params_of = |el: &XmlEl| -> Vec<(String, String)> {
        el.children.iter().filter(|c| c.tag == "parameter" && c.attr("name").is_some()).map(|c| (c.attr("name").unwrap_or("").to_string(), c.attr("value").map(str::to_string).unwrap_or_else(|| c.text.clone()).trim().to_string())).collect()
    };
    let mut ids = Ids::default();
    let mut node_of: HashMap<String, String> = HashMap::new();
    let mut nodes: Vec<Node> = vec![];
    let mut params: HashMap<String, HashMap<String, String>> = HashMap::new();
    for m in &modules {
        let mname = m.attr("name").unwrap_or("").to_string();
        let id = ids.make(&mname);
        node_of.insert(mname.clone(), id.clone());
        let ps = params_of(m);
        params.insert(mname.clone(), ps.iter().cloned().collect());
        if ps.len() > MAX_PARAMS {
            warnings.push(Warning { code: "paramsTruncated".into(), n: Some(ps.len() - MAX_PARAMS), name: Some(mname.clone()) });
        }
        let kind = m.attr("kind").unwrap_or("").to_string();
        nodes.push(Node {
            id,
            node_type: "ip".into(),
            label: mname.clone(),
            description: (!kind.is_empty()).then(|| match m.attr("version") {
                Some(v) => format!("{kind} {v}"),
                None => kind.clone(),
            }),
            data: NodeData {
                ip_type: Some(ip_type_of(if kind.is_empty() { &mname } else { &kind }, false).into()),
                vendor_ip: if kind.is_empty() { Tri::Null } else { Tri::Val(kind.clone()) },
                params: (!ps.is_empty()).then(|| ps.iter().take(MAX_PARAMS).map(|(k, v)| (k.clone(), param_value(v))).collect()),
                ports: Some(vec![]),
                ..Default::default()
            },
            ..Default::default()
        });
    }
    let freq_of = |m: &str, port: &str| -> Option<String> {
        let p = params.get(m)?;
        let hz: f64 = p.get("clockFrequency").and_then(|v| v.parse().ok()).unwrap_or(0.);
        let lp = port.to_ascii_lowercase();
        if hz > 0. && matches!(lp.as_str(), "clk" | "clk_out" | "clock") {
            return freq_text(Some(hz));
        }
        let n: String = port.chars().rev().take_while(|c| c.is_ascii_digit()).collect::<Vec<_>>().into_iter().rev().collect();
        let n = if n.is_empty() { "0".to_string() } else { n };
        let mhz: f64 = p.get(&format!("gui_output_clock_frequency{n}")).or_else(|| p.get(&format!("output_clock_frequency{n}"))).and_then(|v| v.split_whitespace().next().and_then(|x| x.parse().ok())).unwrap_or(0.);
        if mhz > 0. {
            freq_text(Some(mhz * 1e6))
        } else if hz > 0. {
            freq_text(Some(hz))
        } else {
            None
        }
    };
    let mut ports_of: Vec<(String, Vec<Port>)> = vec![];
    let mut edges: Vec<Edge> = vec![];
    let mut edge_ids: HashSet<String> = HashSet::new();
    let mut clock_of: HashMap<String, Vec<String>> = HashMap::new();
    let mut domain_freq: HashMap<String, Option<String>> = HashMap::new();
    let mut unresolved = 0;
    let split = |end: Option<&str>| -> Option<(String, String)> {
        let e = end?;
        let i = e.rfind('.')?;
        (i > 0).then(|| (e[..i].to_string(), e[i + 1..].to_string()))
    };
    let new_id = |ty: &str, src: &str, tgt: &str, edge_ids: &mut HashSet<String>| -> String {
        let mut id = format!("{}-{src}-{tgt}", if ty == "signal" { "s" } else { ty });
        let root = id.clone();
        let mut i = 2;
        while edge_ids.contains(&id) {
            id = format!("{root}-{i}");
            i += 1;
        }
        edge_ids.insert(id.clone());
        id
    };
    for c in system.all("connection") {
        let kind = c.attr("kind").unwrap_or("").to_string();
        let (Some(a), Some(z)) = (split(c.attr("start")), split(c.attr("end"))) else { continue };
        let (iface, reverse) = conn_kind(&kind);
        let (from, to) = if reverse { (z, a) } else { (a, z) };
        let (Some(src), Some(tgt)) = (node_of.get(&from.0).cloned(), node_of.get(&to.0).cloned()) else {
            unresolved += 1;
            continue;
        };
        let ty = match iface {
            "clock" => "clock",
            "reset" => "reset",
            _ => "signal",
        };
        let conduit = kind.eq_ignore_ascii_case("conduit");
        let iface_opt = (iface != "native").then(|| iface.to_string());
        add_port(&mut ports_of, &src, Port { name: from.1.clone(), dir: if conduit { "inout".into() } else { "out".into() }, iface: iface_opt.clone(), ..Default::default() });
        add_port(&mut ports_of, &tgt, Port { name: to.1.clone(), dir: if conduit { "inout".into() } else { "in".into() }, iface: iface_opt.clone(), ..Default::default() });
        let id = new_id(ty, &src, &tgt, &mut edge_ids);
        let cp: HashMap<String, String> = params_of(c).into_iter().collect();
        let domain = format!("{}.{}", from.0, from.1);
        let freq = if ty == "clock" { freq_of(&from.0, &from.1) } else { None };
        if ty == "clock" {
            let v = clock_of.entry(tgt.clone()).or_default();
            if !v.contains(&domain) {
                v.push(domain.clone());
            }
            if domain_freq.get(&domain).is_none_or(|f| f.is_none()) {
                domain_freq.insert(domain.clone(), freq.clone());
            }
        }
        let irq = if kind.eq_ignore_ascii_case("interrupt") { cp.get("irqNumber").cloned() } else { None };
        edges.push(Edge {
            id,
            source: src,
            target: tgt,
            edge_type: ty.into(),
            label: irq.map(|n| format!("IRQ {n}")),
            data: EdgeData {
                net: Some(domain.clone()),
                source_pin: Some(from.1.clone()),
                target_pin: Some(to.1.clone()),
                iface: if ty == "signal" { iface_opt } else { None },
                address: cp.get("baseAddress").cloned(),
                clock_domain: (ty == "clock").then(|| domain.clone()),
                frequency: if ty == "clock" { Tri::from_opt(freq) } else { Tri::Absent },
                ..Default::default()
            },
            ..Default::default()
        });
    }
    let (mut in_ports, mut out_ports): (Vec<Port>, Vec<Port>) = (vec![], vec![]);
    let (mut in_id, mut out_id): (Option<String>, Option<String>) = (None, None);
    for it in system.all("interface") {
        let (Some(end), Some(iname)) = (split(it.attr("internal")), it.attr("name")) else { continue };
        let Some(node) = node_of.get(&end.0).cloned() else { continue };
        let t = it.attr("type").unwrap_or("").to_ascii_lowercase();
        let conduit = !(t == "avalon_streaming" || t == "avalon" || t == "clock" || t == "reset" || t.starts_with("axi"));
        let (iface, _) = conn_kind(if conduit { "conduit" } else { &t });
        let outside_in = !conduit && it.attr("dir") != Some("start");
        let iface_opt = (iface != "native").then(|| iface.to_string());
        let port = Port { name: iname.into(), dir: if conduit { "inout".into() } else if outside_in { "out".into() } else { "in".into() }, iface: iface_opt.clone(), ..Default::default() };
        let io = if outside_in { in_id.get_or_insert_with(|| ids.make("top_in")).clone() } else { out_id.get_or_insert_with(|| ids.make("top_out")).clone() };
        if outside_in {
            in_ports.push(port);
        } else {
            out_ports.push(port);
        }
        add_port(&mut ports_of, &node, Port { name: end.1.clone(), dir: if conduit { "inout".into() } else if outside_in { "in".into() } else { "out".into() }, iface: iface_opt.clone(), ..Default::default() });
        let ty = match iface {
            "clock" => "clock",
            "reset" => "reset",
            _ => "signal",
        };
        let (src, tgt, sp, tp) = if outside_in { (io.clone(), node.clone(), iname.to_string(), end.1.clone()) } else { (node.clone(), io.clone(), end.1.clone(), iname.to_string()) };
        let id = new_id(ty, &src, &tgt, &mut edge_ids);
        if ty == "clock" && outside_in {
            clock_of.entry(node.clone()).or_default().push(iname.to_string());
        }
        edges.push(Edge {
            id,
            source: src,
            target: tgt,
            edge_type: ty.into(),
            data: EdgeData {
                net: Some(iname.into()),
                source_pin: Some(sp),
                target_pin: Some(tp),
                iface: if ty == "signal" { iface_opt } else { None },
                clock_domain: (ty == "clock").then(|| iname.to_string()),
                frequency: if ty == "clock" { Tri::Null } else { Tri::Absent },
                ..Default::default()
            },
            ..Default::default()
        });
    }
    if let Some(id) = &in_id {
        nodes.push(Node { id: id.clone(), node_type: "ip".into(), label: format!("{name} · {inputs}"), data: NodeData { ip_type: Some("io".into()), ports: Some(in_ports), ..Default::default() }, ..Default::default() });
    }
    if let Some(id) = &out_id {
        nodes.push(Node { id: id.clone(), node_type: "ip".into(), label: format!("{name} · {outputs}"), data: NodeData { ip_type: Some("io".into()), ports: Some(out_ports), ..Default::default() }, ..Default::default() });
    }
    for n in nodes.iter_mut() {
        if n.data.ip_type.as_deref() != Some("io") || n.data.ports.as_ref().is_none_or(|p| p.is_empty()) {
            n.data.ports = Some(ports_of.iter().find(|x| x.0 == n.id).map(|x| x.1.clone()).unwrap_or_default());
        }
    }
    let io: HashSet<String> = [in_id, out_id].into_iter().flatten().collect();
    set_domains(&mut nodes, &clock_of, &io);
    let frames = domain_frames(&nodes, &mut ids, &|cd| domain_freq.get(cd).cloned().flatten());
    nodes.extend(frames);
    if unresolved > 0 {
        warnings.push(Warning::count("unresolvedEnds", unresolved));
    }
    let links = edges.len();
    Some(BlockImport {
        diagram: Diagram { kind: "fpga-block".into(), nodes, edges, meta: Some(serde_json::json!({ "generatedBy": "cosmo-editor" })), ..Default::default() },
        module: name,
        blocks: modules.len(),
        links,
        warnings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vivado_axi_and_clock() {
        let bd = r#"{"design":{"design_info":{"name":"dma_sys"},
          "components":{
            "ps":{"vlnv":"xilinx.com:ip:processing_system7:5.5","parameters":{"PCW_FPGA0_PERIPHERAL_FREQMHZ":{"value":"100"}},
                  "interface_ports":{"M_AXI_GP0":{"mode":"Master","vlnv_bus_definition":"xilinx.com:interface:aximm:1.0"}},
                  "ports":{"FCLK_CLK0":{"type":"clk","direction":"O"}}},
            "dma":{"vlnv":"xilinx.com:ip:axi_dma:7.1",
                  "interface_ports":{"S_AXI_LITE":{"mode":"Slave","vlnv_bus_definition":"xilinx.com:interface:aximm:1.0","parameters":{"PROTOCOL":{"value":"AXI4LITE"}}}},
                  "ports":{"s_axi_lite_aclk":{"type":"clk","direction":"I"}}}},
          "interface_nets":{"ps_M_AXI_GP0":{"interface_ports":["ps/M_AXI_GP0","dma/S_AXI_LITE"]}},
          "nets":{"clk":{"ports":["ps/FCLK_CLK0","dma/s_axi_lite_aclk"]}},
          "addressing":{"/ps":{"address_spaces":{"Data":{"segments":{"SEG":{"address_block":"/dma/S_AXI_LITE/Reg","offset":"0x40400000","range":"64K"}}}}}}}}"#;
        let r = parse_vivado_bd(bd, "Inputs", "Outputs").unwrap();
        assert_eq!(r.blocks, 2);
        let s = r.diagram.edges.iter().find(|e| e.edge_type == "signal").unwrap();
        assert_eq!(s.data.iface.as_deref(), Some("AXI4-Lite"));
        assert_eq!(s.data.address.as_deref(), Some("0x40400000 (64K)"));
        let c = r.diagram.edges.iter().find(|e| e.edge_type == "clock").unwrap();
        assert_eq!(c.data.frequency.get().map(String::as_str), Some("100 MHz"));
    }

    #[test]
    fn qsys_connections() {
        let q = r#"<?xml version="1.0"?><system name="soc">
          <module name="clk_0" kind="clock_source" version="20.1" enabled="1"><parameter name="clockFrequency" value="50000000"/></module>
          <module name="cpu" kind="altera_nios2_gen2" enabled="1"/>
          <module name="ram" kind="altera_avalon_onchip_memory2" enabled="1"/>
          <connection kind="clock" start="clk_0.clk" end="cpu.clk"/>
          <connection kind="clock" start="clk_0.clk" end="ram.clk1"/>
          <connection kind="avalon" start="cpu.data_master" end="ram.s1"><parameter name="baseAddress" value="0x0000"/></connection>
          <interface name="clk" internal="clk_0.clk_in" type="clock" dir="end"/>
        </system>"#;
        let r = parse_qsys(q, "Inputs", "Outputs").unwrap();
        assert_eq!(r.module, "soc");
        let s = r.diagram.edges.iter().find(|e| e.edge_type == "signal" && e.source == "cpu").unwrap();
        assert_eq!(s.data.iface.as_deref(), Some("Avalon-MM"));
        let cpu = r.diagram.nodes.iter().find(|n| n.id == "cpu").unwrap();
        assert_eq!(cpu.data.clock_domain.as_deref(), Some("clk_0.clk"));
        assert_eq!(cpu.data.ip_type.as_deref(), Some("processor"));
    }
}
