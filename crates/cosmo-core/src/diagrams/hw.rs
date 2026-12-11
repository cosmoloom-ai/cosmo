//! Hardware diagrams: an embedded board's schematic (`hw-schematic`) and an
//! FPGA design's block diagram (`fpga-block`). Pin / port texts for the
//! inspector, the pin geometry the canvas, layout and router share, edge
//! labels and colours, clock domains and clock-domain crossings.

use super::scene::Ink;
use super::{Diagram, Edge, Node, NumOrStr, Pin, Port, Tri};
use std::collections::HashMap;

pub const PART_KINDS: &[&str] = &[
    "mcu", "soc", "fpga", "sensor", "actuator", "regulator", "pmic", "battery", "connector", "crystal", "memory", "transceiver", "protection", "passive", "debug", "display", "other",
];
pub const PIN_DIRS: &[&str] = &["in", "out", "io", "power", "gnd", "analog"];
pub const IP_TYPES: &[&str] = &["module", "ip", "hls", "processor", "memory", "clocking", "io", "interconnect", "dma", "other"];
pub const PORT_DIRS: &[&str] = &["in", "out", "inout"];
pub const IFACES: &[&str] = &["AXI4", "AXI4-Lite", "AXI4-Stream", "Avalon-MM", "Avalon-ST", "Wishbone", "APB", "native", "clock", "reset"];
pub const BUSES: &[&str] = &["I2C", "SPI", "UART", "CAN", "USB", "I2S", "SDIO", "Ethernet", "GPIO", "ADC", "PWM", "SWD/JTAG", "clock", "RF", "power", "other"];
pub const HW_SCOPES: &[&str] = &["board", "power-domain", "shield", "subsystem"];
pub const FPGA_SCOPES: &[&str] = &["subsystem", "clock-domain"];

// ---- pins and ports as inspector text --------------------------------------

/// "PB7 io #43 I2C1_SDA" per pin.
pub fn pins_to_lines(pins: &[Pin]) -> String {
    pins.iter()
        .map(|p| {
            let mut parts = vec![p.name.clone(), p.dir.clone()];
            match &p.number {
                Tri::Null => parts.push("#?".into()),
                Tri::Val(n) if !n.is_empty() => parts.push(format!("#{n}")),
                _ => {}
            }
            if let Some(n) = &p.net {
                parts.push(n.clone());
            }
            parts.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn lines_to_pins(text: &str) -> Option<Vec<Pin>> {
    let mut out = vec![];
    for line in text.lines() {
        let tok: Vec<&str> = line.split_whitespace().collect();
        if tok.is_empty() {
            continue;
        }
        let mut pin = Pin { name: tok[0].into(), dir: "io".into(), ..Default::default() };
        let mut i = 1;
        if let Some(t) = tok.get(1)
            && PIN_DIRS.contains(&t.to_ascii_lowercase().as_str())
        {
            pin.dir = t.to_ascii_lowercase();
            i = 2;
        }
        for t in &tok[i..] {
            if let Some(n) = t.strip_prefix('#') {
                pin.number = if n == "?" || n.is_empty() { Tri::Null } else { Tri::Val(n.into()) };
            } else if pin.net.is_none() {
                pin.net = Some(t.to_string());
            }
        }
        out.push(pin);
    }
    (!out.is_empty()).then_some(out)
}

/// "s_axis in 64 AXI4-Stream clk=aclk rst=aresetn" per port.
pub fn ports_to_lines(ports: &[Port]) -> String {
    ports
        .iter()
        .map(|p| {
            let mut parts = vec![p.name.clone(), p.dir.clone()];
            match &p.width {
                Tri::Null => parts.push("w=?".into()),
                Tri::Val(NumOrStr::Num(n)) => parts.push(super::fmt_num(n.0)),
                Tri::Val(NumOrStr::Str(s)) => parts.push(format!("w={s}")),
                Tri::Absent => {}
            }
            if let Some(i) = &p.iface {
                parts.push(i.clone());
            }
            if let Some(c) = &p.clock {
                parts.push(format!("clk={c}"));
            }
            if let Some(r) = &p.reset {
                parts.push(format!("rst={r}"));
            }
            parts.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn lines_to_ports(text: &str) -> Option<Vec<Port>> {
    let mut out = vec![];
    for line in text.lines() {
        let tok: Vec<&str> = line.split_whitespace().collect();
        if tok.is_empty() {
            continue;
        }
        let mut port = Port { name: tok[0].into(), dir: "in".into(), ..Default::default() };
        let mut i = 1;
        if let Some(t) = tok.get(1)
            && PORT_DIRS.contains(&t.to_ascii_lowercase().as_str())
        {
            port.dir = t.to_ascii_lowercase();
            i = 2;
        }
        for t in &tok[i..] {
            let lower = t.to_ascii_lowercase();
            if t.chars().all(|c| c.is_ascii_digit()) {
                port.width = Tri::Val(NumOrStr::Num(super::Num(t.parse().unwrap_or(1.))));
            } else if lower.starts_with("w=") {
                let w = &t[2..];
                port.width = if w == "?" {
                    Tri::Null
                } else if w.chars().all(|c| c.is_ascii_digit()) && !w.is_empty() {
                    Tri::Val(NumOrStr::Num(super::Num(w.parse().unwrap_or(1.))))
                } else {
                    Tri::Val(NumOrStr::Str(w.into()))
                };
            } else if lower.starts_with("clk=") {
                port.clock = Some(t[4..].to_string()).filter(|s| !s.is_empty());
            } else if lower.starts_with("rst=") {
                port.reset = Some(t[4..].to_string()).filter(|s| !s.is_empty());
            } else if let Some(f) = IFACES.iter().find(|f| f.eq_ignore_ascii_case(t)) {
                port.iface = Some(f.to_string());
            }
        }
        out.push(port);
    }
    (!out.is_empty()).then_some(out)
}

// ---- pin geometry ----------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Side {
    L,
    R,
    T,
    B,
}

/// One pin (port) as drawn: its side and where the stub meets the box edge
/// (relative to the box's top-left corner).
#[derive(Clone, Debug)]
pub struct PinSpot {
    pub name: String,
    pub side: Side,
    pub x: f32,
    pub y: f32,
    pub text: String,
    pub dir: String,
    pub iface: Option<String>,
}

#[derive(Clone, Debug)]
pub struct PinBox {
    pub w: f32,
    pub h: f32,
    pub head: f32,
    pub rows_top: f32,
    pub pins: Vec<PinSpot>,
}

pub const PIN_ROW: f32 = 16.;
pub const PIN_STUB: f32 = 10.;
const HEAD: f32 = 30.;
const SUB: f32 = 16.;
const PAD: f32 = 6.;
const CHAR: f32 = 6.1;

/// "[63:0]" for 64 bits, "[DATA_W-1:0]" for a parameter, nothing for one bit or unknown.
pub fn width_text(w: &Tri<NumOrStr>) -> String {
    match w {
        Tri::Val(NumOrStr::Num(n)) if n.0 > 1. => format!("[{}:0]", super::fmt_num(n.0 - 1.)),
        Tri::Val(NumOrStr::Str(s)) if !s.trim().is_empty() => {
            let s = s.trim();
            if s.starts_with('[') && s.ends_with(']') { s.to_string() } else { format!("[{s}-1:0]") }
        }
        _ => String::new(),
    }
}

/// Second header line: part number · package · voltage, or vendor IP · clock.
pub fn sub_line(n: &Node) -> String {
    let d = &n.data;
    let parts: Vec<String> = if n.node_type == "part" {
        [d.part_number.get(), d.package.get(), d.voltage.get()].into_iter().flatten().filter(|s| !s.is_empty()).cloned().collect()
    } else {
        [d.vendor_ip.get().cloned(), d.clock_domain.as_ref().map(|c| format!("clk {c}"))].into_iter().flatten().filter(|s| !s.is_empty()).collect()
    };
    parts.join(" · ")
}

/// The drawn box of a `part` or an `ip` block: size and pin anchors.
pub fn pin_box(n: &Node) -> PinBox {
    struct Raw {
        name: String,
        side: Side,
        text: String,
        dir: String,
        iface: Option<String>,
    }
    let d = &n.data;
    let (mut l, mut r) = (0, 0);
    let mut raw: Vec<Raw> = vec![];
    if n.node_type == "part" {
        for p in d.pins.iter().flatten() {
            let side = match p.dir.as_str() {
                "power" => Side::T,
                "gnd" => Side::B,
                "in" | "analog" => Side::L,
                "out" => Side::R,
                _ => {
                    if r < l {
                        Side::R
                    } else if l < r {
                        Side::L
                    } else {
                        Side::R
                    }
                }
            };
            match side {
                Side::L => l += 1,
                Side::R => r += 1,
                _ => {}
            }
            let num = p.number.get().cloned().unwrap_or_default();
            let text = match side {
                Side::L if !num.is_empty() => format!("{num} {}", p.name),
                Side::R if !num.is_empty() => format!("{} {num}", p.name),
                _ => p.name.clone(),
            };
            raw.push(Raw { name: p.name.clone(), side, text, dir: p.dir.clone(), iface: None });
        }
    } else {
        for p in d.ports.iter().flatten() {
            let iface = p.iface.as_deref();
            // clock and reset inputs, inputs and slaves left; outputs (clock outputs too) right
            let side = if p.dir == "out" {
                Side::R
            } else if matches!(iface, Some("clock") | Some("reset")) || p.dir == "in" {
                Side::L
            } else if r <= l {
                Side::R
            } else {
                Side::L
            };
            match side {
                Side::L => l += 1,
                Side::R => r += 1,
                _ => {}
            }
            let w = width_text(&p.width);
            let bus = iface.filter(|i| !matches!(*i, "native" | "clock" | "reset"));
            let text = match bus {
                Some(i) => format!("{} {}{}", p.name, if i == "AXI4-Stream" { "AXIS" } else { i }, if w.is_empty() { String::new() } else { format!(" {w}") }),
                None => format!("{}{}", p.name, if w.is_empty() { String::new() } else { format!(" {w}") }),
            };
            raw.push(Raw { name: p.name.clone(), side, text, dir: p.dir.clone(), iface: p.iface.clone() });
        }
    }
    let of = |s: Side| raw.iter().filter(move |p| p.side == s);
    let longest = |s: Side| of(s).map(|p| p.text.chars().count()).max().unwrap_or(0) as f32;
    let (nl, nr, nt, nb) = (of(Side::L).count(), of(Side::R).count(), of(Side::T).count(), of(Side::B).count());
    let sub = sub_line(n);
    let head = HEAD + if sub.is_empty() { 0. } else { SUB };
    let title_w = (48. + CHAR * n.label.chars().count() as f32 + 150.).max(24. + CHAR * sub.chars().count() as f32).min(360.);
    let sides_w = 28. + CHAR * (longest(Side::L) + longest(Side::R)) + if nl > 0 && nr > 0 { 24. } else { 0. };
    let edge_w = 40. * nt.max(nb) as f32 + 20.;
    let w = title_w.max(sides_w).max(edge_w).clamp(200., 380.).round();
    let rows = nl.max(nr) as f32;
    let rows_top = head + PAD;
    let body = if rows > 0. {
        PAD + rows * PIN_ROW + PAD
    } else if let Some(desc) = &n.description {
        12. + 16. * ((desc.chars().count() as f32 * CHAR) / (w - 20.)).ceil().min(3.)
    } else {
        8.
    };
    let extras = if d.security.as_ref().is_some_and(|s| !s.is_empty()) || d.standards.as_ref().is_some_and(|s| !s.is_empty()) { 29. } else { 0. }
        + if d.code.as_ref().is_some_and(|c| !c.is_empty()) { 26. } else { 0. };
    let h = (head + body + extras).round();
    let mut pins = vec![];
    for (i, p) in of(Side::L).enumerate() {
        pins.push(PinSpot { name: p.name.clone(), side: Side::L, x: 0., y: rows_top + i as f32 * PIN_ROW + PIN_ROW / 2., text: p.text.clone(), dir: p.dir.clone(), iface: p.iface.clone() });
    }
    for (i, p) in of(Side::R).enumerate() {
        pins.push(PinSpot { name: p.name.clone(), side: Side::R, x: w, y: rows_top + i as f32 * PIN_ROW + PIN_ROW / 2., text: p.text.clone(), dir: p.dir.clone(), iface: p.iface.clone() });
    }
    for (i, p) in of(Side::T).enumerate() {
        pins.push(PinSpot { name: p.name.clone(), side: Side::T, x: (w * (i + 1) as f32 / (nt + 1) as f32).round(), y: 0., text: p.text.clone(), dir: p.dir.clone(), iface: None });
    }
    for (i, p) in of(Side::B).enumerate() {
        pins.push(PinSpot { name: p.name.clone(), side: Side::B, x: (w * (i + 1) as f32 / (nb + 1) as f32).round(), y: h, text: p.text.clone(), dir: p.dir.clone(), iface: None });
    }
    PinBox { w, h, head, rows_top, pins }
}

// ---- edges -----------------------------------------------------------------

/// "I2C1 @0x48", "+3V3 3.3 V", "AXI4-Stream m_axis [63:0]", "clk_100 100 MHz".
pub fn hw_edge_text(e: &Edge) -> Option<String> {
    if let Some(l) = e.label.as_ref().filter(|l| !l.is_empty()) {
        return Some(l.clone());
    }
    let d = &e.data;
    let parts: Vec<String> = match e.edge_type.as_str() {
        "net" => {
            let net = d.net.clone().unwrap_or_default();
            let bus = d
                .bus
                .as_deref()
                .filter(|b| *b != "other" && *b != "power" && !net.to_uppercase().contains(&b.split('/').next().unwrap_or("").to_uppercase()))
                .map(str::to_string)
                .unwrap_or_default();
            vec![bus, net, d.address.as_ref().map(|a| format!("@{a}")).unwrap_or_default(), d.voltage.get().cloned().unwrap_or_default()]
        }
        "signal" => vec![
            d.iface.clone().filter(|i| i != "native").unwrap_or_default(),
            d.net.clone().unwrap_or_default(),
            width_text(&d.width),
            d.address.as_ref().map(|a| format!("@{a}")).unwrap_or_default(),
        ],
        "clock" => vec![d.net.clone().or(d.clock_domain.clone()).unwrap_or_default(), d.frequency.get().cloned().unwrap_or_default()],
        _ => vec![d.net.clone().unwrap_or_default()],
    };
    let text = parts.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

/// A net name that is a ground.
pub fn is_ground_net(name: &str) -> bool {
    let n = name.trim_start_matches(['/', '+', '-']).to_ascii_lowercase();
    ["gnd", "vss", "agnd", "dgnd", "pgnd", "gnda", "gndd", "0v", "earth", "chassis"]
        .iter()
        .any(|g| n.starts_with(g) && n[g.len()..].chars().next().is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_'))
}

/// A supply rail name: +3V3, 3V3, VCC, VDD, VBUS, VBAT, VIN, +5V, 1V8 …
pub fn is_power_net(name: &str) -> bool {
    let n = name.trim_start_matches('/');
    if n.is_empty() {
        return false;
    }
    let lower = n.to_ascii_lowercase();
    let body = lower.trim_start_matches('+');
    // "+?\d+V\d*" or "+?\d+.\d+V"
    let digits_v = {
        let mut chars = body.chars().peekable();
        let mut seen_digit = false;
        while chars.peek().is_some_and(|c| c.is_ascii_digit()) {
            chars.next();
            seen_digit = true;
        }
        let rest: String = chars.collect();
        seen_digit && (rest.strip_prefix('v').is_some_and(|r| r.chars().all(|c| c.is_ascii_digit())) || rest.strip_prefix('.').is_some_and(|r| r.trim_start_matches(|c: char| c.is_ascii_digit()) == "v" && r.len() > 1))
    };
    if digits_v {
        return true;
    }
    let prefixes = ["vcc", "vdd", "vbus", "vbat", "vin", "vsys", "vio", "vref", "vaa", "vdda", "vddio", "vcore", "vout"];
    if prefixes.iter().any(|p| lower.starts_with(p) && lower.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')) {
        return true;
    }
    n.starts_with('+') && n.len() > 1 && n[1..].chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// "3.3 V" from "+3V3", "3V3", "+5V", "1V8", "3.3V"; None when the name does not say.
pub fn voltage_of_net(name: &str) -> Option<String> {
    let n = name.trim_start_matches('/').trim_start_matches('+');
    let lower = n.to_ascii_lowercase();
    if let Some((a, b)) = lower.split_once('v')
        && !a.is_empty()
        && a.chars().all(|c| c.is_ascii_digit())
        && b.chars().all(|c| c.is_ascii_digit())
    {
        return Some(if b.is_empty() { format!("{a} V") } else { format!("{a}.{b} V") });
    }
    if let Some(body) = lower.strip_suffix('v')
        && let Some((a, b)) = body.split_once('.')
        && !a.is_empty()
        && !b.is_empty()
        && a.chars().chain(b.chars()).all(|c| c.is_ascii_digit())
    {
        return Some(format!("{a}.{b} V"));
    }
    None
}

/// Stroke colour of a hardware net by bus; power red, ground the text colour.
pub fn bus_ink(bus: Option<&str>, net: Option<&str>) -> Ink {
    if net.is_some_and(is_ground_net) {
        return Ink::Fg2;
    }
    match bus {
        Some("power") => Ink::Danger,
        Some("I2C") => Ink::Blue,
        Some("SPI") => Ink::Orange,
        Some("UART") => Ink::Ok,
        Some("CAN") => Ink::Warn,
        Some("USB") | Some("Ethernet") => Ink::Accent,
        Some("I2S") | Some("SDIO") | Some("RF") => Ink::Violet,
        Some("SWD/JTAG") | Some("clock") => Ink::Fg3,
        _ => Ink::Edge,
    }
}

/// Colour of a clock domain (frame border, clock edges), stable per name.
pub fn domain_ink(name: Option<&str>) -> Ink {
    let Some(name) = name else { return Ink::Fg3 };
    let mut h: u32 = 0;
    for c in name.chars() {
        h = h.wrapping_mul(31).wrapping_add(c as u32);
    }
    [Ink::Blue, Ink::Orange, Ink::Accent, Ink::Warn, Ink::Ok, Ink::Violet][(h % 6) as usize]
}

/// Accent per part kind / block type: power red, clocking amber, compute teal.
pub fn part_ink(kind: &str) -> Ink {
    match kind {
        "regulator" | "pmic" | "battery" | "protection" => Ink::Danger,
        "crystal" | "clocking" => Ink::Warn,
        "mcu" | "soc" | "fpga" | "processor" => Ink::Accent,
        "sensor" | "transceiver" | "interconnect" | "dma" => Ink::Blue,
        "memory" | "hls" => Ink::Orange,
        "actuator" | "io" | "connector" => Ink::Ok,
        _ => Ink::Fg2,
    }
}

/// Lucide icon per part kind / block type (no vendor logos).
pub fn part_icon(node_type: &str, kind: &str) -> &'static str {
    if node_type == "part" {
        match kind {
            "mcu" => "cpu",
            "soc" => "microchip",
            "fpga" => "grid-3x3",
            "sensor" => "gauge",
            "actuator" => "cog",
            "regulator" | "pmic" => "zap",
            "battery" => "battery-full",
            "connector" => "plug",
            "crystal" => "audio-waveform",
            "memory" => "memory-stick",
            "transceiver" => "radio-tower",
            "protection" => "shield-half",
            "passive" => "minus",
            "debug" => "bug",
            "display" => "monitor",
            _ => "box",
        }
    } else {
        match kind {
            "ip" => "package",
            "hls" => "square-function",
            "processor" => "cpu",
            "memory" => "memory-stick",
            "clocking" => "clock",
            "io" => "arrow-left-right",
            "interconnect" => "network",
            "dma" => "cable",
            _ => "box",
        }
    }
}

// ---- clock domains (fpga-block) --------------------------------------------

fn frame_parents(d: &Diagram) -> HashMap<String, String> {
    let mut out = HashMap::new();
    for n in d.nodes.iter().filter(|n| n.node_type == "zone") {
        for c in n.data.contains.iter().flatten() {
            if *c != n.id && !out.contains_key(c) {
                out.insert(c.clone(), n.id.clone());
            }
        }
    }
    out
}

/// The clock domain of a node: its own, else that of the nearest frame holding it.
pub fn clock_domain_of(d: &Diagram, id: &str, parent: &HashMap<String, String>) -> Option<String> {
    let mut cur = Some(id.to_string());
    let mut guard = 0;
    while let Some(c) = cur {
        if let Some(cd) = d.node(&c).and_then(|n| n.data.clock_domain.clone()) {
            return Some(cd);
        }
        guard += 1;
        if guard > 64 {
            break;
        }
        cur = parent.get(&c).cloned();
    }
    None
}

#[derive(Clone, Debug)]
pub struct Crossing {
    pub from: String,
    pub to: String,
    pub sync: Option<String>,
}

/// Clock-domain crossings: `signal` edges between nodes of two different known domains.
pub fn cdc_crossings(d: &Diagram) -> HashMap<String, Crossing> {
    let mut out = HashMap::new();
    if d.kind != "fpga-block" {
        return out;
    }
    let parent = frame_parents(d);
    for e in d.edges.iter().filter(|e| e.edge_type == "signal") {
        if let (Some(a), Some(b)) = (clock_domain_of(d, &e.source, &parent), clock_domain_of(d, &e.target, &parent))
            && a != b
        {
            out.insert(e.id.clone(), Crossing { from: a, to: b, sync: e.data.cdc.clone().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) });
        }
    }
    out
}

/// Pin (port) names of a node, for the edge inspector.
pub fn pin_names(n: &Node) -> Vec<String> {
    match n.node_type.as_str() {
        "part" => n.data.pins.iter().flatten().map(|p| p.name.clone()).collect(),
        "ip" => n.data.ports.iter().flatten().map(|p| p.name.clone()).collect(),
        _ => vec![],
    }
}

/// An interrupt line (drawn back to the processor, never a step of the data path).
pub fn is_interrupt_edge(e: &Edge) -> bool {
    [e.label.as_deref(), e.data.net.as_deref(), e.data.source_pin.as_deref(), e.data.target_pin.as_deref()].into_iter().flatten().any(|s| {
        let l = s.to_ascii_lowercase();
        if l.contains("irq") || l.contains("interrupt") {
            return true;
        }
        // "int", "nint", "int0" as a whole token
        l.split(|c: char| !c.is_ascii_alphanumeric()).any(|t| {
            let t = t.strip_prefix('n').filter(|r| r.starts_with("int")).unwrap_or(t);
            t.strip_prefix("int").is_some_and(|r| r.chars().all(|c| c.is_ascii_digit()))
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nets_and_rails() {
        assert!(is_ground_net("GND") && is_ground_net("/AGND") && !is_ground_net("GNDX1"));
        assert!(is_power_net("+3V3") && is_power_net("VBUS") && is_power_net("1V8") && !is_power_net("I2C1_SDA"));
        assert_eq!(voltage_of_net("+3V3").as_deref(), Some("3.3 V"));
        assert_eq!(voltage_of_net("5V").as_deref(), Some("5 V"));
        assert_eq!(voltage_of_net("3.3V").as_deref(), Some("3.3 V"));
    }

    #[test]
    fn pins_round_trip_and_sides() {
        let pins = lines_to_pins("PB7 io #43 I2C1_SDA\nVDD power\nGND gnd").unwrap();
        assert_eq!(pins_to_lines(&pins), "PB7 io #43 I2C1_SDA\nVDD power\nGND gnd");
        let n = Node { id: "u".into(), node_type: "part".into(), label: "MCU".into(), data: crate::diagrams::NodeData { pins: Some(pins), ..Default::default() }, ..Default::default() };
        let b = pin_box(&n);
        let side = |name: &str| b.pins.iter().find(|p| p.name == name).unwrap().side;
        assert_eq!((side("VDD"), side("GND")), (Side::T, Side::B));
    }
}
