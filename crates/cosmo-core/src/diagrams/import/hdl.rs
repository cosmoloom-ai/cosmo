//! Shared parts of the FPGA block diagram importers: port grouping into bus
//! interfaces (AXI4 / AXI4-Lite / AXI4-Stream, Avalon, Wishbone, APB),
//! clock and reset names, IP kinds, frequency texts, clock-domain frames,
//! and the builder that turns the instances of an HDL top level (Verilog /
//! VHDL) into blocks and edges. Nothing is elaborated or synthesised.

use crate::diagrams::{Diagram, Edge, EdgeData, Node, NodeData, Num, NumOrStr, Port, Tri};
use regex::Regex;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

fn re(s: &str) -> Regex {
    Regex::new(s).expect("hdl regex")
}

/// Index after the parenthesis that closes the one at `open`; None when unbalanced.
pub fn close_paren(text: &[char], open: usize) -> Option<usize> {
    let mut depth = 0i32;
    for (i, c) in text.iter().enumerate().skip(open) {
        if *c == '(' {
            depth += 1;
        } else if *c == ')' {
            depth -= 1;
            if depth == 0 {
                return Some(i + 1);
            }
        }
    }
    None
}

/// Splits at top-level separators (outside (), [], {}).
pub fn split_top(text: &str, sep: char) -> Vec<String> {
    let mut out = vec![];
    let mut depth = 0i32;
    let mut cur = String::new();
    for c in text.chars() {
        if matches!(c, '(' | '[' | '{') {
            depth += 1;
        } else if matches!(c, ')' | ']' | '}') {
            depth -= 1;
        }
        if c == sep && depth == 0 {
            out.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur);
    }
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

pub fn clock_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r"(?i)^(?:.*_)?(?:a?clk|clock)(?:_?\d+|_?in\d*|_?out\d*|_[pn])?$"))
}
pub fn reset_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r"(?i)^(?:.*_)?(?:a?rst|a?reset)(?:_?n|_ni|_in|_out)?$"))
}

fn groups() -> &'static [(&'static str, Regex)] {
    static R: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    R.get_or_init(|| {
        vec![
            ("AXI4-Stream", re(r"(?i)^(.*?)_?(tdata|tvalid|tready|tlast|tkeep|tstrb|tuser|tid|tdest)$")),
            ("AXI4", re(r"(?i)^(.*axi.*?)_?(aw|w|b|ar|r)(addr|prot|valid|ready|data|strb|resp|len|size|burst|lock|cache|qos|id|last|user|region)$")),
            ("APB", re(r"(?i)^(.*?)_?(psel|penable|pwrite|paddr|pwdata|prdata|pready|pslverr|pprot|pstrb)$")),
            ("Wishbone", re(r"(?i)^(.*wb.*?)_?(cyc|stb|ack|we|adr|dat|sel|err|rty|cti|bte)(_[io])?$")),
            ("Avalon-MM", re(r"(?i)^(avs|avm|.*_avs|.*_avm)_?\w*?_(address|read|write|readdata|writedata|waitrequest|byteenable|readdatavalid|burstcount)$")),
            ("Avalon-ST", re(r"(?i)^(asi|aso|.*_asi|.*_aso)_?\w*?_(data|valid|ready|startofpacket|endofpacket|empty|channel|error)$")),
        ]
    })
}

/// The interface a port belongs to and the group's name ("s_axis_tdata" → AXI4-Stream "s_axis").
pub fn port_group(name: &str) -> (&'static str, String) {
    if clock_re().is_match(name) {
        return ("clock", name.into());
    }
    if reset_re().is_match(name) {
        return ("reset", name.into());
    }
    for (iface, r) in groups() {
        if let Some(c) = r.captures(name)
            && let Some(g) = c.get(1)
            && !g.as_str().is_empty()
        {
            return (iface, g.as_str().trim_end_matches('_').to_string());
        }
    }
    ("native", name.into())
}

/// A port's direction from its name when no definition says.
pub fn guess_dir(name: &str) -> Option<&'static str> {
    static R: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (out1, out2, in2, io) = R.get_or_init(|| {
        (
            re(r"(?i)^(clk_?out\d*|clkout\d*|locked|peripheral_aresetn|interconnect_aresetn|peripheral_reset|.*_rst_out|.*reset_out)$"),
            re(r"(?i)^(m\d*_|M\d+_|aso_|avm_)|_o$|^o_|_out$"),
            re(r"(?i)^(s\d*_|S\d+_|asi_|avs_)|_i$|^i_|_in$"),
            re(r"(?i)_io$|^io_"),
        )
    });
    if out1.is_match(name) {
        return Some("out");
    }
    if clock_re().is_match(name) || reset_re().is_match(name) {
        return Some("in");
    }
    if out2.is_match(name) {
        return Some("out");
    }
    if in2.is_match(name) {
        return Some("in");
    }
    if io.is_match(name) {
        return Some("inout");
    }
    None
}

/// What a block is from its module / IP name.
pub fn ip_type_of(ty: &str, defined: bool) -> &'static str {
    static R: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let rules = R.get_or_init(|| {
        vec![
            (re(r"(?i)clk_wiz|pll|mmcm|clock|altpll|iopll"), "clocking"),
            (re(r"(?i)dma|datamover"), "dma"),
            (re(r"(?i)interconnect|smartconnect|crossbar|xbar|axi_bus|noc|bridge"), "interconnect"),
            (re(r"(?i)zynq|processing_system|ps7|ps8|microblaze|nios|riscv|rv32|cpu|cortex|neorv|picorv|vexriscv|hps"), "processor"),
            (re(r"(?i)bram|ram|rom|fifo|ddr|mig|emif|memory|hbm|blk_mem"), "memory"),
            (re(r"(?i)gpio|uart|iobuf|ibuf|obuf|ibufds|obufds|selectio|serdes|gt[hxy]|transceiver|_io\b|spi|i2c|ethernet|mac|pio"), "io"),
        ]
    });
    rules.iter().find(|(r, _)| r.is_match(ty)).map(|(_, k)| *k).unwrap_or(if defined { "module" } else { "ip" })
}

/// "100 MHz", "32.768 kHz" from hertz.
pub fn freq_text(hz: Option<f64>) -> Option<String> {
    let hz = hz.filter(|h| h.is_finite() && *h > 0.)?;
    let fmt = |v: f64| crate::diagrams::fmt_num((v * 1000.).round() / 1000.);
    Some(if hz >= 1e9 {
        format!("{} GHz", fmt(hz / 1e9))
    } else if hz >= 1e6 {
        format!("{} MHz", fmt(hz / 1e6))
    } else if hz >= 1e3 {
        format!("{} kHz", fmt(hz / 1e3))
    } else {
        format!("{} Hz", fmt(hz))
    })
}

/// Unique ids from free names.
#[derive(Default)]
pub struct Ids {
    taken: HashSet<String>,
}

impl Ids {
    pub fn make(&mut self, base: &str) -> String {
        let mut id: String = base.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect();
        id = id.trim_start_matches(|c: char| !c.is_ascii_alphabetic()).to_string();
        if id.is_empty() {
            id = "b".into();
        }
        let root = id.clone();
        let mut i = 2;
        while self.taken.contains(&id) {
            id = format!("{root}-{i}");
            i += 1;
        }
        self.taken.insert(id.clone());
        id
    }
}

/// Two or more clock domains: each a frame around its blocks.
pub fn domain_frames(nodes: &[Node], ids: &mut Ids, freq: &dyn Fn(&str) -> Option<String>) -> Vec<Node> {
    let mut domains: Vec<String> = vec![];
    for n in nodes {
        if let Some(cd) = &n.data.clock_domain
            && !domains.contains(cd)
        {
            domains.push(cd.clone());
        }
    }
    if domains.len() < 2 {
        return vec![];
    }
    domains
        .iter()
        .map(|cd| Node {
            id: ids.make(&format!("cd-{cd}")),
            node_type: "zone".into(),
            label: cd.clone(),
            data: NodeData {
                scope: Some("clock-domain".into()),
                clock_domain: Some(cd.clone()),
                frequency: Tri::from_opt(freq(cd)),
                contains: Some(nodes.iter().filter(|n| n.node_type == "ip" && n.data.clock_domain.as_ref() == Some(cd)).map(|n| n.id.clone()).collect()),
                ..Default::default()
            },
            ..Default::default()
        })
        .collect()
}

/// A block whose clock inputs all come from one clock is in that domain.
pub fn set_domains(nodes: &mut [Node], clocks: &HashMap<String, Vec<String>>, io: &HashSet<String>) {
    for n in nodes.iter_mut() {
        if let Some(cs) = clocks.get(&n.id)
            && cs.len() == 1
            && n.data.ip_type.as_deref() != Some("clocking")
            && !io.contains(&n.id)
        {
            n.data.clock_domain = Some(cs[0].clone());
        }
    }
}

#[derive(Clone, Debug)]
pub struct RawPort {
    pub name: String,
    pub dir: Option<&'static str>,
    pub width: Option<NumOrStr>,
}

pub fn width_tri(w: &Option<NumOrStr>) -> Tri<NumOrStr> {
    Tri::from_opt(w.clone())
}

/// Grouped ports of a block: one port per interface group.
pub fn group_ports(list: &[RawPort]) -> Vec<Port> {
    static R: OnceLock<(Regex, Regex, Regex)> = OnceLock::new();
    let (data, drives, burst) = R.get_or_init(|| {
        (
            re(r"(?i)(tdata|wdata|rdata|pwdata|prdata|writedata|readdata|_dat(_[io])?|_data)$"),
            re(r"(?i)(tvalid|awvalid|arvalid|psel|cyc|stb|_valid|_read|_write)$"),
            re(r"(?i)(len|burst|last|id)$"),
        )
    });
    let mut out: Vec<(String, Port, bool)> = vec![];
    for p in list {
        let (iface, group) = port_group(&p.name);
        let simple = matches!(iface, "native" | "clock" | "reset");
        let width = if simple || data.is_match(&p.name) { Some(width_tri(&p.width)) } else { None };
        let dir = if simple || drives.is_match(&p.name) { p.dir } else { None };
        match out.iter_mut().find(|x| x.0 == group) {
            None => out.push((
                group.clone(),
                Port { name: group, dir: dir.or(p.dir).unwrap_or("inout").into(), iface: (iface != "native").then(|| iface.into()), width: width.unwrap_or_default(), ..Default::default() },
                dir.is_some(),
            )),
            Some(cur) => {
                if let Some(d) = dir
                    && !cur.2
                {
                    cur.1.dir = d.into();
                    cur.2 = true;
                }
                if let Some(w) = width
                    && cur.1.width.is_absent()
                {
                    cur.1.width = w;
                }
            }
        }
    }
    for (g, p, _) in out.iter_mut() {
        if p.iface.as_deref() == Some("AXI4") && !list.iter().any(|x| port_group(&x.name).1 == *g && burst.is_match(&x.name)) {
            p.iface = Some("AXI4-Lite".into());
        }
    }
    out.into_iter().map(|x| x.1).collect()
}

#[derive(Clone, Debug)]
pub struct Conn {
    pub port: String,
    pub signals: Vec<String>,
    pub single: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Instance {
    pub ty: String,
    pub name: String,
    pub defined: bool,
    pub params: Vec<(String, Value)>,
    pub ports: Vec<RawPort>,
    pub conns: Vec<Conn>,
}

pub struct Top {
    pub name: String,
    pub ports: Vec<RawPort>,
    pub wire_width: HashMap<String, Option<NumOrStr>>,
    pub instances: Vec<Instance>,
}

pub struct HdlImport {
    pub diagram: Diagram,
    pub module: String,
    pub blocks: usize,
    pub links: usize,
}

/// The instances of an HDL top level → fpga-block diagram.
pub fn build_hdl_diagram(top: &Top, inputs: &str, outputs: &str) -> HdlImport {
    #[derive(Clone)]
    struct End {
        node: String,
        group: String,
        iface: &'static str,
        dir: Option<&'static str>,
    }
    let mut ends: Vec<(String, Vec<End>)> = vec![];
    let add_end = |net: &str, e: End, ends: &mut Vec<(String, Vec<End>)>| match ends.iter_mut().find(|x| x.0 == net) {
        Some(x) => x.1.push(e),
        None => ends.push((net.to_string(), vec![e])),
    };
    let mut ids = Ids::default();
    let mut nodes: Vec<Node> = vec![];
    for inst in &top.instances {
        let id = ids.make(&inst.name);
        let mut list = inst.ports.clone();
        for l in list.iter_mut() {
            if l.width.is_none()
                && let Some(single) = inst.conns.iter().find(|c| c.port == l.name).and_then(|c| c.single.clone())
                && let Some(w) = top.wire_width.get(&single)
            {
                l.width = w.clone();
            }
        }
        let ports = group_ports(&list);
        let params: Option<Map<String, Value>> = (!inst.params.is_empty()).then(|| inst.params.iter().cloned().collect());
        nodes.push(Node {
            id: id.clone(),
            node_type: "ip".into(),
            label: inst.name.clone(),
            description: inst.defined.then(|| inst.ty.clone()),
            data: NodeData {
                ip_type: Some(ip_type_of(&inst.ty, inst.defined).into()),
                vendor_ip: if inst.defined { Tri::Absent } else { Tri::Val(inst.ty.clone()) },
                params,
                ports: Some(ports),
                ..Default::default()
            },
            ..Default::default()
        });
        for c in &inst.conns {
            let (iface, group) = port_group(&c.port);
            let dir = list.iter().find(|l| l.name == c.port).and_then(|l| l.dir);
            for s in &c.signals {
                add_end(s, End { node: id.clone(), group: group.clone(), iface, dir }, &mut ends);
            }
        }
    }
    let mut io: HashSet<String> = HashSet::new();
    let top_in: Vec<&RawPort> = top.ports.iter().filter(|p| p.dir == Some("in")).collect();
    let top_out: Vec<&RawPort> = top.ports.iter().filter(|p| p.dir != Some("in")).collect();
    for (list, label, mirror) in [(top_in, inputs, "out"), (top_out, outputs, "in")] {
        if list.is_empty() {
            continue;
        }
        let id = ids.make(if mirror == "out" { "top_in" } else { "top_out" });
        io.insert(id.clone());
        let raw: Vec<RawPort> = list.iter().map(|p| RawPort { name: p.name.clone(), dir: Some(if p.dir == Some("inout") { "inout" } else { mirror }), width: p.width.clone() }).collect();
        nodes.push(Node {
            id: id.clone(),
            node_type: "ip".into(),
            label: format!("{} · {label}", top.name),
            data: NodeData { ip_type: Some("io".into()), ports: Some(group_ports(&raw)), ..Default::default() },
            ..Default::default()
        });
        for p in list {
            let (iface, group) = port_group(&p.name);
            add_end(&p.name, End { node: id.clone(), group, iface, dir: Some(if p.dir == Some("inout") { "inout" } else { mirror }) }, &mut ends);
        }
    }
    let mut clock_nets: HashMap<String, Vec<String>> = HashMap::new();
    for (net, es) in &ends {
        for e in es {
            if e.iface == "clock" && e.dir != Some("out") {
                let v = clock_nets.entry(e.node.clone()).or_default();
                if !v.contains(net) {
                    v.push(net.clone());
                }
            }
        }
    }
    set_domains(&mut nodes, &clock_nets, &io);
    let mut edges: Vec<Edge> = vec![];
    let mut seen: HashSet<String> = HashSet::new();
    let mut edge_ids: HashSet<String> = HashSet::new();
    let ports_of = |nodes: &[Node], node: &str| -> Vec<Port> { nodes.iter().find(|n| n.id == node).and_then(|n| n.data.ports.clone()).unwrap_or_default() };
    for (net, es) in &ends {
        let on: HashSet<&str> = es.iter().map(|e| e.node.as_str()).collect();
        if on.len() < 2 {
            continue;
        }
        let clock = es.iter().any(|e| e.iface == "clock") || clock_re().is_match(net);
        let reset = !clock && (es.iter().any(|e| e.iface == "reset") || reset_re().is_match(net));
        let ty = if clock { "clock" } else if reset { "reset" } else { "signal" };
        let grouped = |e: &End| !matches!(e.iface, "native" | "clock" | "reset");
        let group_dir = |e: &End| ports_of(&nodes, &e.node).into_iter().find(|p| p.name == e.group).map(|p| p.dir);
        let driver = (if es.iter().all(grouped) { es.iter().find(|e| group_dir(e).as_deref() == Some("out")) } else { None })
            .or_else(|| es.iter().find(|e| e.dir == Some("out")))
            .or_else(|| es.iter().find(|e| e.dir == Some("inout")))
            .unwrap_or(&es[0])
            .clone();
        for e in es {
            if e.node == driver.node {
                continue;
            }
            let key = format!("{ty}|{}|{}|{}|{}", driver.node, driver.group, e.node, e.group);
            if !seen.insert(key) {
                continue;
            }
            let mut id = format!("{}-{}-{}", if ty == "signal" { "s" } else { ty }, driver.node, e.node);
            let root = id.clone();
            let mut i = 2;
            while edge_ids.contains(&id) {
                id = format!("{root}-{i}");
                i += 1;
            }
            edge_ids.insert(id.clone());
            let iface = (grouped(&driver) && driver.iface == e.iface).then_some(driver.iface);
            let src_ports = ports_of(&nodes, &driver.node);
            let src_width = src_ports.iter().find(|p| p.name == driver.group).map(|p| p.width.clone());
            let width: Tri<NumOrStr> = if ty != "signal" {
                Tri::Absent
            } else if iface.is_some() {
                src_width.unwrap_or_default()
            } else {
                match top.wire_width.get(net) {
                    Some(w) => Tri::from_opt(w.clone()),
                    None => src_width.unwrap_or_default(),
                }
            };
            let width = match &width {
                Tri::Val(NumOrStr::Num(Num(n))) if *n == 1. => Tri::Absent,
                w => w.clone(),
            };
            let group_net = if iface.is_some() {
                let g = port_group(net).1;
                if g != *net { g } else { driver.group.clone() }
            } else {
                net.clone()
            };
            let lite = src_ports.iter().find(|p| p.name == driver.group).and_then(|p| p.iface.clone()).as_deref() == Some("AXI4-Lite");
            edges.push(Edge {
                id,
                source: driver.node.clone(),
                target: e.node.clone(),
                edge_type: ty.into(),
                data: EdgeData {
                    net: Some(group_net),
                    source_pin: Some(driver.group.clone()),
                    target_pin: Some(e.group.clone()),
                    iface: iface.map(|i| if i == "AXI4" && lite { "AXI4-Lite".to_string() } else { i.to_string() }),
                    width,
                    clock_domain: (ty == "clock").then(|| net.clone()),
                    frequency: if ty == "clock" { Tri::Null } else { Tri::Absent },
                    ..Default::default()
                },
                ..Default::default()
            });
        }
    }
    let frames = domain_frames(&nodes, &mut ids, &|_| None);
    nodes.extend(frames);
    HdlImport {
        diagram: Diagram { kind: "fpga-block".into(), nodes, edges, meta: Some(serde_json::json!({ "generatedBy": "cosmo-editor" })), ..Default::default() },
        module: top.name.clone(),
        blocks: top.instances.len(),
        links: 0,
    }
    .with_links()
}

impl HdlImport {
    fn with_links(mut self) -> Self {
        self.links = self.diagram.edges.len();
        self
    }
}
