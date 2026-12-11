//! Shared parts of the embedded schematic importers: S-expressions (KiCad
//! netlist and schematic), what a part is from its reference / library /
//! texts, the bus of a net from its name, pin directions, and the builder
//! that turns parts and nets into a block-level diagram — passives counted,
//! not drawn; ground nets pins without edges; every other net with two or
//! more drawn parts edges from its driver to the others.

use super::Warning;
use crate::diagrams::hw::{is_ground_net, is_power_net, voltage_of_net};
use crate::diagrams::{Diagram, Edge, EdgeData, Node, NodeData, Pin, Tri};
use regex::Regex;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

// ---- S-expressions ---------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum SExpr {
    Atom(String),
    List(Vec<SExpr>),
}

impl SExpr {
    pub fn list(&self) -> Option<&Vec<SExpr>> {
        match self {
            SExpr::List(l) => Some(l),
            _ => None,
        }
    }
    pub fn atom(&self) -> Option<&str> {
        match self {
            SExpr::Atom(a) => Some(a),
            _ => None,
        }
    }
    pub fn head(&self) -> Option<&str> {
        self.list().and_then(|l| l.first()).and_then(SExpr::atom)
    }
}

/// Lists and atoms; `balanced` says whether a `)` had to be added or skipped.
/// Nesting deeper than 256 is cut (a hostile paste must not overflow the stack).
pub fn parse_sexpr(text: &str, lenient: bool) -> Option<(Vec<SExpr>, bool)> {
    let mut balanced = true;
    let mut stack: Vec<Vec<SExpr>> = vec![vec![]];
    let b = text.as_bytes();
    let n = b.len();
    let mut i = 0;
    while i < n {
        let c = b[i];
        match c {
            b'(' => {
                if stack.len() > 256 {
                    return None;
                }
                stack.push(vec![]);
                i += 1;
            }
            b')' => {
                if stack.len() == 1 {
                    balanced = false;
                    if !lenient {
                        return None;
                    }
                } else {
                    let l = stack.pop().unwrap_or_default();
                    stack.last_mut()?.push(SExpr::List(l));
                }
                i += 1;
            }
            b'"' => {
                let mut s = Vec::new();
                i += 1;
                while i < n && b[i] != b'"' {
                    if b[i] == b'\\' && i + 1 < n {
                        s.push(b[i + 1]);
                        i += 2;
                    } else {
                        s.push(b[i]);
                        i += 1;
                    }
                }
                i += 1;
                stack.last_mut()?.push(SExpr::Atom(String::from_utf8_lossy(&s).to_string()));
            }
            b' ' | b'\n' | b'\t' | b'\r' => i += 1,
            _ => {
                let start = i;
                while i < n && !matches!(b[i], b' ' | b'\n' | b'\t' | b'\r' | b'(' | b')' | b'"') {
                    i += 1;
                }
                stack.last_mut()?.push(SExpr::Atom(String::from_utf8_lossy(&b[start..i]).to_string()));
            }
        }
    }
    if stack.len() > 1 {
        if !lenient {
            return None;
        }
        balanced = false;
        while stack.len() > 1 {
            let l = stack.pop().unwrap_or_default();
            stack.last_mut()?.push(SExpr::List(l));
        }
    }
    Some((stack.pop().unwrap_or_default(), balanced))
}

/// Child lists of `x` named `name`.
pub fn kids<'a>(x: Option<&'a SExpr>, name: &str) -> Vec<&'a SExpr> {
    x.and_then(SExpr::list).map(|l| l.iter().filter(|c| c.head() == Some(name)).collect()).unwrap_or_default()
}
pub fn kid<'a>(x: Option<&'a SExpr>, name: &str) -> Option<&'a SExpr> {
    x.and_then(SExpr::list)?.iter().find(|c| c.head() == Some(name))
}
/// `(ref "U1")` → "U1".
pub fn val(x: Option<&SExpr>, name: &str) -> Option<String> {
    kid(x, name)?.list()?.get(1)?.atom().map(str::to_string)
}

// ---- parts, buses, pins ----------------------------------------------------

fn re(s: &str) -> Regex {
    Regex::new(s).expect("importer regex")
}

/// Reference designators left out of a block-level drawing.
pub fn is_passive(reference: &str) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r"(?i)^(R|RN|RV|C|CP|L|FB|TP|JP|NT|MH|H|FID|SJ|G|LOGO)\d")).is_match(reference)
}

/// What a component is, from its reference, library and texts (else `other`).
pub fn part_kind_of(reference: &str, lib: &str, text: &str) -> &'static str {
    static R: OnceLock<(Regex, Vec<(Regex, &'static str)>, Vec<(Regex, &'static str)>)> = OnceLock::new();
    let (debug_re, lib_kind, text_kind) = R.get_or_init(|| {
        (
            re(r"(?i)swd|jtag|debug|tag-?connect|cortex"),
            vec![
                (re(r"(?i)^MCU_|^MPU_"), "mcu"),
                (re(r"(?i)^FPGA_|^CPLD_"), "fpga"),
                (re(r"(?i)^Sensor"), "sensor"),
                (re(r"(?i)^Memory"), "memory"),
                (re(r"(?i)^Regulator"), "regulator"),
                (re(r"(?i)^Power_Management|^Battery_Management"), "pmic"),
                (re(r"(?i)^Power_Protection"), "protection"),
                (re(r"(?i)^Interface|^RF"), "transceiver"),
                (re(r"(?i)^Oscillator|^Device:Crystal"), "crystal"),
                (re(r"(?i)^Display"), "display"),
                (re(r"(?i)^Driver_Motor|^Motor|^Relay"), "actuator"),
                (re(r"(?i)^Battery|^Device:Battery"), "battery"),
                (re(r"(?i)^Connector"), "connector"),
            ],
            vec![
                (re(r"(?i)fpga|ice40|ecp5|xc7[asckz]|artix|spartan|cyclone|max10|gowin|efinix"), "fpga"),
                (re(r"(?i)stm32|esp32|esp8266|atmega|attiny|nrf5\d|rp2040|rp2350|samd|same5|pic1\d|pic3\d|msp430|efr32|cc26\d\d|lpc\d|gd32|ch32|mcu|microcontroller"), "mcu"),
                (re(r"(?i)pmic|axp\d|bq2\d|mcp738|tp4056|charger|power management"), "pmic"),
                (re(r"(?i)regulator|ldo|buck|boost|ams1117|lm1117|ap2112|ap7361|mcp1700|xc6206|tps6\d|tps7\d|lm2596|mp1584|ht73\d\d|tlv7\d|ncp1117|rt9080|sy8089"), "regulator"),
                (re(r"(?i)sensor|bme\d|bmp\d|bmi\d|bno\d|mpu-?\d|lis3|lsm\d|sht\d|hdc\d|tmp1\d|ina2\d|max3010|vl53|apds|hts\d|lps\d|icm-?\d"), "sensor"),
                (re(r"(?i)flash|eeprom|sram|psram|fram|w25q|at24|24lc|is62|mx25|gd25|memory"), "memory"),
                (re(r"(?i)transceiver|rs485|max3485|sn65|tja1|mcp25\d\d|lora|sx12\d|rfm\d|cc1101|nrf24|lan87|w5500|enc28|cp210|ch340|ft232|wifi|radio"), "transceiver"),
                (re(r"(?i)esd|tvs|usblc|prtr|pesd|smbj|smaj"), "protection"),
                (re(r"(?i)oled|lcd|ssd1306|st7789|ili9|display"), "display"),
                (re(r"(?i)drv8|a4988|tmc2\d|l298|uln2003|motor driver"), "actuator"),
            ],
        )
    });
    static REF: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let refs = REF.get_or_init(|| {
        vec![
            (re(r"(?i)^(J|P|CN|CON|USB)\d"), "connector"),
            (re(r"(?i)^(Y|X|XTAL|OSC)\d"), "crystal"),
            (re(r"(?i)^BT\d"), "battery"),
            (re(r"(?i)^F\d"), "protection"),
            (re(r"(?i)^(M|MOT|K|LS|BZ)\d"), "actuator"),
            (re(r"(?i)^(DS|LCD|DISP)\d"), "display"),
            (re(r"(?i)^D\d"), "diode"),
        ]
    });
    let debug = debug_re.is_match(text);
    for (r, k) in refs {
        if r.is_match(reference) {
            return match *k {
                "connector" if debug => "debug",
                "diode" => {
                    static P: OnceLock<Regex> = OnceLock::new();
                    if P.get_or_init(|| re(r"(?i)tvs|esd|pesd|smbj|smaj|usblc|prtr|zener")).is_match(text) { "protection" } else { "other" }
                }
                k => k,
            };
        }
    }
    for (r, k) in lib_kind {
        if r.is_match(lib) {
            return if debug && *k == "connector" { "debug" } else { k };
        }
    }
    for (r, k) in text_kind {
        if r.is_match(text) {
            return k;
        }
    }
    "other"
}

/// "Package_QFP:LQFP-48_7x7mm_P0.5mm" → "LQFP-48".
pub fn package_of(footprint: Option<&str>) -> Option<String> {
    let fp = footprint?;
    let name = fp.rsplit(':').next().unwrap_or(fp);
    let first = name.split('_').next().unwrap_or("");
    if first.chars().any(|c| c.is_ascii_digit()) {
        return Some(first.to_string());
    }
    let two: Vec<&str> = name.split('_').take(2).collect();
    let s = two.join("_");
    (!s.is_empty()).then_some(s)
}

/// A value that names a part ("STM32F103C8Tx", "AMS1117-3.3"), not a generic one.
pub fn part_number_of(value: &str) -> Option<String> {
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (generic, hz) = R.get_or_init(|| (re(r"(?i)^(conn|~|dnp|nc\b)"), re(r"(?i)hz$")));
    let ok = value.chars().any(|c| c.is_ascii_alphabetic()) && value.chars().any(|c| c.is_ascii_digit()) && !generic.is_match(value) && !hz.is_match(value);
    ok.then(|| value.to_string())
}

/// The bus a net belongs to, from its name; `other` when the name does not say.
pub fn bus_of_net(name: &str) -> &'static str {
    if is_power_net(name) {
        return "power";
    }
    static R: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let rules = R.get_or_init(|| {
        vec![
            (re(r"SWD|SWCLK|SWO|JTAG|\bTMS\b|\bTCK\b|\bTDI\b|\bTDO\b|TRST"), "SWD/JTAG"),
            (re(r"I2C|\bSDA\b|\bSCL\b|_SDA$|_SCL$|^SDA|^SCL"), "I2C"),
            (re(r"I2S|\bLRCK\b|\bBCLK\b|\bWS\b|MCLK"), "I2S"),
            (re(r"SPI|MOSI|MISO|SCLK|\bSCK\b|_SCK$|\bNSS\b|\bCS\b|_CS$|_CS\d?$|CS_N"), "SPI"),
            (re(r"SDIO|SDMMC|SD_CMD|SD_D\d|SD_CLK"), "SDIO"),
            (re(r"USB|\bD[+-]$|_D[PM]$|^D[PM]$|VBUS"), "USB"),
            (re(r"CAN(_?[HL])?$|CANH|CANL|CAN_"), "CAN"),
            (re(r"UART|USART|\bTXD?\b|\bRXD?\b|_TXD?$|_RXD?$|\bRTS\b|\bCTS\b"), "UART"),
            (re(r"ETH|RMII|MDIO|MDC|PHY"), "Ethernet"),
            (re(r"ANT|RF_"), "RF"),
            (re(r"OSC|XTAL|HSE|LSE|CLK"), "clock"),
            (re(r"ADC|AIN|ANALOG|VSENSE|_SENSE$"), "ADC"),
            (re(r"PWM"), "PWM"),
            (re(r"GPIO|INT|IRQ|LED|BTN|BUTTON|EN$|RESET|NRST|BOOT"), "GPIO"),
        ]
    });
    let n = name.to_uppercase();
    rules.iter().find(|(r, _)| r.is_match(&n)).map(|(_, b)| *b).unwrap_or("other")
}

/// Pin direction from KiCad's electrical type and the net; None for a no-connect pin.
pub fn pin_dir(ty: Option<&str>, net: &str, name: &str) -> Option<&'static str> {
    let t = ty.unwrap_or("").to_ascii_lowercase();
    let t = t.split('+').next().unwrap_or("");
    if t == "no_connect" {
        return None;
    }
    let lname = name.to_ascii_lowercase();
    if is_ground_net(net) || lname.starts_with("gnd") || lname.starts_with("vss") {
        return Some("gnd");
    }
    if t == "power_in" || t == "power_out" || (t == "passive" && is_power_net(net)) {
        return Some("power");
    }
    if t == "input" {
        static A: OnceLock<Regex> = OnceLock::new();
        return Some(if A.get_or_init(|| re(r"(?i)^(adc|ain|vref|a\d+$)")).is_match(name) { "analog" } else { "in" });
    }
    if t == "output" {
        return Some("out");
    }
    Some("io")
}

// ---- the builder -----------------------------------------------------------

pub struct SchPart {
    pub id: String,
    pub sheet: String,
    pub node: Node,
    /// pins in insertion order
    pub pins: Vec<Pin>,
}

impl SchPart {
    pub fn set_pin(&mut self, p: Pin) {
        match self.pins.iter_mut().find(|x| x.name == p.name) {
            Some(x) => *x = p,
            None => self.pins.push(p),
        }
    }
    pub fn has_pin(&self, name: &str) -> bool {
        self.pins.iter().any(|p| p.name == name)
    }
}

/// One end of a net: a pin of a drawn part.
pub struct SchEnd {
    pub part: String,
    pub pin_name: String,
    /// pin number: Some(None) = unknown, None = no number (a block-level pin)
    pub number: Option<Option<String>>,
    pub ty: Option<String>,
    pub dir: Option<&'static str>,
    pub driver: bool,
}

impl SchEnd {
    pub fn new(part: &str, pin: &str) -> Self {
        SchEnd { part: part.into(), pin_name: pin.into(), number: None, ty: None, dir: None, driver: false }
    }
}

pub struct SchImport {
    pub diagram: Diagram,
    pub parts: usize,
    pub nets: usize,
    pub omitted: usize,
    pub name: String,
    pub warnings: Vec<Warning>,
}

const DRIVER: &[&str] = &["regulator", "pmic", "battery", "mcu", "soc", "fpga"];

fn slug(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect()
}

#[derive(Default)]
pub struct SchematicBuilder {
    /// reference → part (insertion order kept in `order`)
    pub parts: HashMap<String, SchPart>,
    pub order: Vec<String>,
    pub edges: Vec<Edge>,
    pub omitted: usize,
    taken: HashSet<String>,
    edge_ids: HashSet<String>,
}

pub struct NetOpts {
    pub bus: Option<&'static str>,
    pub address: Option<String>,
    pub voltage: Option<Option<String>>,
}

impl NetOpts {
    pub fn none() -> Self {
        NetOpts { bus: None, address: None, voltage: None }
    }
    pub fn bus(bus: &'static str) -> Self {
        NetOpts { bus: Some(bus), address: None, voltage: None }
    }
}

impl SchematicBuilder {
    pub fn node_id(&mut self, reference: &str) -> String {
        let clean = |s: &str| slug(s).trim_start_matches(|c: char| !c.is_ascii_alphabetic()).to_string();
        let mut id = clean(reference);
        if id.is_empty() {
            id = "part".into();
        }
        let mut i = 2;
        while self.taken.contains(&id) {
            id = clean(&format!("{reference}-{i}"));
            if id.is_empty() {
                id = format!("part-{i}");
            }
            i += 1;
        }
        self.taken.insert(id.clone());
        id
    }

    /// A drawn part keyed by its reference (a second call returns the first).
    pub fn add_part(&mut self, reference: &str, label: String, description: Option<String>, data: NodeData, sheet: &str) -> String {
        if self.parts.contains_key(reference) {
            return reference.to_string();
        }
        let id = self.node_id(reference);
        let node = Node { id: id.clone(), node_type: "part".into(), label, description: description.filter(|d| !d.is_empty()), data, ..Default::default() };
        self.parts.insert(reference.to_string(), SchPart { id, sheet: sheet.into(), node, pins: vec![] });
        self.order.push(reference.to_string());
        reference.to_string()
    }

    pub fn part_mut(&mut self, reference: &str) -> Option<&mut SchPart> {
        self.parts.get_mut(reference)
    }

    /// One net: pins on the parts, edges from its driver to the other parts.
    pub fn add_net(&mut self, name: &str, ends: Vec<SchEnd>, opts: NetOpts) {
        struct On {
            part: String,
            pin: String,
            pin_dir: &'static str,
            ty: Option<String>,
            driver: bool,
        }
        let mut on: Vec<On> = vec![];
        for e in ends {
            let Some(dir) = e.dir.or_else(|| pin_dir(e.ty.as_deref(), name, &e.pin_name)) else { continue };
            let Some(part) = self.parts.get_mut(&e.part) else { continue };
            let key = match part.pins.iter().find(|p| p.name == e.pin_name) {
                Some(p) if p.net.as_deref() != Some(name) => format!("{}#{}", e.pin_name, e.number.clone().flatten().unwrap_or_else(|| "?".into())),
                _ => e.pin_name.clone(),
            };
            if !part.has_pin(&key) {
                part.pins.push(Pin {
                    name: key.clone(),
                    number: match &e.number {
                        Some(Some(n)) if !n.is_empty() => Tri::Val(n.clone()),
                        Some(_) => Tri::Null,
                        None => Tri::Absent,
                    },
                    dir: dir.into(),
                    net: Some(name.into()),
                });
            }
            let pdir = part.pins.iter().find(|p| p.name == key).map(|p| if p.dir == "power" { "power" } else { "x" }).unwrap_or("x");
            on.push(On { part: e.part.clone(), pin: key, pin_dir: pdir, ty: e.ty.clone(), driver: e.driver });
        }
        let distinct: HashSet<&str> = on.iter().map(|o| o.part.as_str()).collect();
        if distinct.len() < 2 || is_ground_net(name) {
            return;
        }
        let bus = opts.bus.unwrap_or_else(|| if on.iter().any(|o| o.pin_dir == "power") { "power" } else { bus_of_net(name) });
        let kind_of = |r: &str| self.parts.get(r).and_then(|p| p.node.data.part.clone()).unwrap_or_default();
        let di = on
            .iter()
            .position(|o| o.driver)
            .or_else(|| on.iter().position(|o| o.ty.as_deref().is_some_and(|t| t.to_ascii_lowercase().contains("power_out"))))
            .or_else(|| on.iter().position(|o| o.ty.as_deref().is_some_and(|t| t.to_ascii_lowercase().starts_with("output"))))
            .or_else(|| on.iter().position(|o| DRIVER.contains(&kind_of(&o.part).as_str())))
            .unwrap_or(0);
        let driver_part = on[di].part.clone();
        let driver_pin = on[di].pin.clone();
        let src = self.parts[&driver_part].id.clone();
        let mut done: HashSet<String> = HashSet::from([driver_part.clone()]);
        for o in &on {
            if !done.insert(o.part.clone()) {
                continue;
            }
            let tgt = self.parts[&o.part].id.clone();
            let mut id = slug(&format!("net-{name}-{tgt}"));
            while id.contains("__") {
                id = id.replace("__", "_");
            }
            let base = id.clone();
            let mut i = 2;
            while self.edge_ids.contains(&id) {
                id = slug(&format!("{base}-{i}"));
                i += 1;
            }
            self.edge_ids.insert(id.clone());
            let voltage = if bus == "power" {
                match &opts.voltage {
                    Some(v) => Tri::from_opt(v.clone()),
                    None => Tri::from_opt(voltage_of_net(name)),
                }
            } else {
                Tri::Absent
            };
            self.edges.push(Edge {
                id,
                source: src.clone(),
                target: tgt,
                edge_type: "net".into(),
                data: EdgeData {
                    net: Some(name.into()),
                    bus: Some(bus.into()),
                    source_pin: Some(driver_pin.clone()),
                    target_pin: Some(o.pin.clone()),
                    address: opts.address.clone(),
                    voltage,
                    ..Default::default()
                },
                ..Default::default()
            });
        }
    }

    /// The diagram: parts with their pins, a subsystem frame per hierarchical sheet when there are several.
    pub fn result(mut self, name: String, warnings: Vec<Warning>) -> SchImport {
        let mut nodes = vec![];
        let order = std::mem::take(&mut self.order);
        let mut sheets: Vec<String> = vec![];
        for r in &order {
            let p = &self.parts[r];
            if !p.sheet.is_empty() && !sheets.contains(&p.sheet) {
                sheets.push(p.sheet.clone());
            }
        }
        let any_root = order.iter().any(|r| self.parts[r].sheet.is_empty());
        for r in &order {
            let p = self.parts.get_mut(r).expect("part");
            if !p.pins.is_empty() {
                p.node.data.pins = Some(p.pins.clone());
            }
            nodes.push(p.node.clone());
        }
        if sheets.len() >= 2 || (sheets.len() == 1 && any_root) {
            for s in &sheets {
                let mut id = slug(&format!("sheet-{s}"));
                let base = id.clone();
                let mut i = 2;
                while self.taken.contains(&id) {
                    id = slug(&format!("{base}-{i}"));
                    i += 1;
                }
                self.taken.insert(id.clone());
                let members: Vec<String> = order.iter().filter(|r| self.parts[*r].sheet == *s).map(|r| self.parts[r].id.clone()).collect();
                nodes.push(Node {
                    id,
                    node_type: "zone".into(),
                    label: s.rsplit('/').next().unwrap_or(s).to_string(),
                    data: NodeData { scope: Some("subsystem".into()), contains: Some(members), ..Default::default() },
                    ..Default::default()
                });
            }
        }
        let nets: HashSet<String> = self.edges.iter().filter_map(|e| e.data.net.clone()).collect();
        SchImport {
            diagram: Diagram { kind: "hw-schematic".into(), nodes, edges: self.edges, meta: Some(serde_json::json!({ "generatedBy": "cosmo-editor" })), ..Default::default() },
            parts: order.len(),
            nets: nets.len(),
            omitted: self.omitted,
            name,
            warnings,
        }
    }
}

pub fn part_data(kind: &str, part_number: Option<String>, package: Option<String>) -> NodeData {
    NodeData { part: Some(kind.into()), part_number: Tri::from_opt(part_number), package: Tri::from_opt(package), ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sexpr_and_buses() {
        let (t, ok) = parse_sexpr(r#"(export (comp (ref "U1") (value "STM32F103C8Tx")))"#, false).unwrap();
        assert!(ok);
        assert_eq!(val(kid(Some(&t[0]), "comp"), "ref").as_deref(), Some("U1"));
        assert!(parse_sexpr("((", false).is_none());
        assert_eq!(bus_of_net("I2C1_SDA"), "I2C");
        assert_eq!(bus_of_net("+3V3"), "power");
        assert_eq!(part_kind_of("U3", "MCU_ST_STM32F1", ""), "mcu");
        assert_eq!(package_of(Some("Package_QFP:LQFP-48_7x7mm_P0.5mm")).as_deref(), Some("LQFP-48"));
        assert!(is_passive("R12") && !is_passive("U1"));
    }
}
