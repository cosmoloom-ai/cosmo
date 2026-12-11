//! STM32CubeMX projects (`.ioc`, Java properties) → `hw-schematic`. The
//! .ioc describes the microcontroller only: its part, the signal of each
//! pin, GPIO labels and the clock sources. The MCU gets one pin per enabled
//! peripheral and one per GPIO; HSE / LSE become crystal parts. What sits on
//! the other end of a bus is not in the file: each external bus gets an
//! "unknown device" placeholder without a part number (never invented).

use super::Warning;
use super::hdl::freq_text;
use super::sch::{NetOpts, SchEnd, SchImport, SchematicBuilder, part_data};
use crate::diagrams::{Pin, Tri};
use regex::Regex;
use std::collections::HashMap;
use std::sync::OnceLock;

fn re(s: &str) -> Regex {
    Regex::new(s).expect("ioc regex")
}

/// Java-properties lines → key/value pairs (escapes and `\` continuations).
pub fn parse_properties(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let mut i = 0;
    while i < lines.len() {
        let mut line = lines[i].trim_start().to_string();
        i += 1;
        if line.is_empty() || line.starts_with('#') || line.starts_with('!') {
            continue;
        }
        while ends_with_odd_backslashes(&line) && i < lines.len() {
            line.pop();
            line.push_str(lines[i].trim_start());
            i += 1;
        }
        let chars: Vec<char> = line.chars().collect();
        let mut k = String::new();
        let mut j = 0;
        let mut found = false;
        while j < chars.len() {
            let c = chars[j];
            if c == '\\' && j + 1 < chars.len() {
                k.push(chars[j + 1]);
                j += 2;
                continue;
            }
            if c == '=' || c == ':' {
                found = true;
                break;
            }
            k.push(c);
            j += 1;
        }
        if !found {
            continue;
        }
        let raw: String = chars[j + 1..].iter().collect();
        let mut v = String::new();
        let mut it = raw.trim().chars();
        while let Some(c) = it.next() {
            if c == '\\' {
                if let Some(n) = it.next() {
                    v.push(n);
                }
            } else {
                v.push(c);
            }
        }
        let key = k.trim().to_string();
        match out.iter_mut().find(|(x, _)| *x == key) {
            Some(e) => e.1 = v,
            None => out.push((key, v)),
        }
    }
    out
}

fn ends_with_odd_backslashes(s: &str) -> bool {
    s.chars().rev().take_while(|c| *c == '\\').count() % 2 == 1
}

/// "PC14-OSC32_IN (PC14)" → "PC14"; virtual pins → None.
fn port_pin(key: &str) -> Option<String> {
    if key.to_ascii_uppercase().starts_with("VP_") {
        return None;
    }
    static R: OnceLock<(Regex, Regex)> = OnceLock::new();
    let (a, b) = R.get_or_init(|| (re(r"^(P[A-Z]\d{1,2})\b"), re(r"\((P[A-Z]\d{1,2})\)")));
    a.captures(key).or_else(|| b.captures(key)).map(|c| c[1].to_string())
}

/// "I2C1_SDA" → ("I2C1", "SDA"); "USB_OTG_FS_DM" → ("USB_OTG_FS", "DM").
pub fn split_signal(signal: &str) -> (String, String) {
    let s = signal.strip_prefix("S_").unwrap_or(signal);
    static R: OnceLock<Regex> = OnceLock::new();
    let r = R.get_or_init(|| re(r"^(USB_OTG_(?:FS|HS)|USB_DRD_FS|USB_OTG|USB|ETH|QUADSPI\d*|OCTOSPIM?\d*|SDMMC\d*|SDIO|FMC|FSMC|LTDC|DCMI|RCC|SYS|DEBUG|GPIO|[A-Z][A-Z0-9]*)(?:_(.*))?$"));
    match r.captures(s) {
        Some(c) => (c[1].to_string(), c.get(2).map(|m| m.as_str().to_string()).unwrap_or_default()),
        None => (s.to_string(), String::new()),
    }
}

fn bus_of_peripheral(p: &str, f: &str, pwm: &[String]) -> &'static str {
    static R: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let rules = R.get_or_init(|| {
        vec![
            (re(r"^(FMP)?I2C\d*$"), "I2C"),
            (re(r"^(I2S|SAI)\d*$"), "I2S"),
            (re(r"^(SPI|QUADSPI|OCTOSPI)"), "SPI"),
            (re(r"^(LP)?US?ART\d*$"), "UART"),
            (re(r"^(FD)?CAN\d*$"), "CAN"),
            (re(r"^USB"), "USB"),
            (re(r"^(SDMMC|SDIO)"), "SDIO"),
            (re(r"^ETH"), "Ethernet"),
            (re(r"^ADC\d*$"), "ADC"),
        ]
    });
    if let Some((_, b)) = rules.iter().find(|(r, _)| r.is_match(p)) {
        return b;
    }
    if timer(p) {
        return if pwm.iter().any(|x| x == p) { "PWM" } else { "other" };
    }
    if p == "SYS" || p == "DEBUG" {
        return if f.starts_with('J') || f.starts_with("SW") || f.starts_with("TRACE") { "SWD/JTAG" } else { "GPIO" };
    }
    match p {
        "RCC" => "clock",
        "GPIO" => "GPIO",
        _ => "other",
    }
}

fn timer(p: &str) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r"^(LP|HR)?TIM\d*$")).is_match(p)
}

const EXTERNAL: &[&str] = &["I2C", "SPI", "UART", "CAN", "USB", "SDIO", "Ethernet", "I2S", "SWD/JTAG", "other"];

/// An STM32CubeMX .ioc → hw-schematic; None when the text is not one.
pub fn parse_ioc(text: &str, unknown_device: &dyn Fn(&str) -> String) -> Option<SchImport> {
    let props = parse_properties(text);
    let map: HashMap<&str, &str> = props.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let get = |k: &str| map.get(k).filter(|v| !v.is_empty()).map(|v| v.to_string());
    let user_name = get("Mcu.UserName");
    let mcu_name = get("Mcu.Name");
    let family = get("Mcu.Family");
    struct P {
        signal: Option<String>,
        mode: Option<String>,
        label: Option<String>,
    }
    let mut pins: Vec<(String, P)> = vec![];
    for (k, v) in &props {
        let Some(dot) = k.rfind('.') else { continue };
        let Some(pin) = port_pin(&k[..dot]) else { continue };
        let field = &k[dot + 1..];
        let idx = match pins.iter().position(|(p, _)| *p == pin) {
            Some(i) => i,
            None => {
                pins.push((pin, P { signal: None, mode: None, label: None }));
                pins.len() - 1
            }
        };
        match field {
            "Signal" => pins[idx].1.signal = Some(v.clone()),
            "Mode" => pins[idx].1.mode = Some(v.clone()),
            "GPIO_Label" => pins[idx].1.label = Some(v.clone()),
            _ => {}
        }
    }
    let mut with_signal: Vec<&(String, P)> = pins.iter().filter(|(_, p)| p.signal.is_some()).collect();
    if user_name.is_none() && mcu_name.is_none() && family.is_none() && with_signal.is_empty() {
        return None;
    }
    // timers configured for PWM
    let mut pwm: Vec<String> = vec![];
    static T: OnceLock<Regex> = OnceLock::new();
    let tim = T.get_or_init(|| re(r"(^|[^A-Za-z0-9])((?:LP|HR)?TIM\d*)([._\s=,]|$)"));
    for (k, v) in &props {
        let s = format!("{k}={v}");
        if s.to_ascii_uppercase().contains("PWM") {
            for c in tim.captures_iter(&s) {
                if !pwm.contains(&c[2].to_string()) {
                    pwm.push(c[2].to_string());
                }
            }
        }
    }
    let mut b = SchematicBuilder::default();
    let mpu = family.as_deref().or(user_name.as_deref()).or(mcu_name.as_deref()).unwrap_or("").to_ascii_uppercase().starts_with("STM32MP");
    let part_number = user_name.clone().or(mcu_name.clone().filter(|n| !n.contains('(') && !n.contains(')')));
    let label = part_number.clone().or(mcu_name.clone()).or(family.clone()).unwrap_or_else(|| "MCU".into());
    b.add_part("MCU", label, None, part_data(if mpu { "soc" } else { "mcu" }, part_number.clone(), get("Mcu.Package")), "");

    let mut periph: Vec<(String, &'static str, Vec<String>)> = vec![];
    let mut gpios: Vec<(String, &'static str, Option<String>)> = vec![];
    let (mut hse, mut lse): (Option<String>, Option<String>) = (None, None);
    with_signal.sort_by(|a, c| super::kicad::natural(&a.0, &c.0));
    for (pin, p) in with_signal {
        let signal = p.signal.clone().unwrap_or_default();
        let (name, f) = split_signal(&signal);
        if name == "GPIO" {
            let dir = if f.starts_with("Output") { "out" } else if f.starts_with("Analog") { "analog" } else { "in" };
            gpios.push((pin.clone(), dir, p.label.clone()));
            continue;
        }
        if name == "RCC" && (f == "OSC_IN" || f == "OSC_OUT" || f == "OSC32_IN" || f == "OSC32_OUT") {
            if f.starts_with("OSC32") {
                lse = Some(p.mode.clone().or(lse).unwrap_or_default());
            } else {
                hse = Some(p.mode.clone().or(hse).unwrap_or_default());
            }
            continue;
        }
        let bus = bus_of_peripheral(&name, &f, &pwm);
        let entry = format!("{}={}{}", if f.is_empty() { signal.clone() } else { f.clone() }, pin, p.label.as_ref().map(|l| format!(" ({l})")).unwrap_or_default());
        match periph.iter_mut().find(|x| x.0 == name) {
            Some(x) => x.2.push(entry),
            None => periph.push((name, bus, vec![entry])),
        }
    }
    let mut lines: Vec<String> = periph.iter().map(|(n, _, f)| format!("{n}: {}", f.join(", "))).collect();
    let labelled: Vec<String> = gpios.iter().filter_map(|(pin, _, l)| l.as_ref().map(|l| format!("{l}={pin}"))).collect();
    if !labelled.is_empty() {
        lines.push(format!("GPIO: {}", labelled.join(", ")));
    }
    if !lines.is_empty()
        && let Some(m) = b.part_mut("MCU")
    {
        m.node.description = Some(lines.join("\n"));
    }
    static AN: OnceLock<Regex> = OnceLock::new();
    let analog = AN.get_or_init(|| re(r"^(DAC|COMP|OPAMP|VREFBUF)\d*$"));
    let mut placeholders = 0;
    for (name, bus, fns) in &periph {
        let dir = if *bus == "ADC" || analog.is_match(name) {
            "analog"
        } else if *bus == "PWM" {
            "out"
        } else {
            "io"
        };
        if !EXTERNAL.contains(bus) || analog.is_match(name) || timer(name) || (name == "SYS" && *bus != "SWD/JTAG") {
            if let Some(m) = b.part_mut("MCU") {
                m.set_pin(Pin { name: name.clone(), dir: dir.into(), net: Some(name.clone()), ..Default::default() });
            }
            continue;
        }
        let debug = *bus == "SWD/JTAG";
        let bus_name = if debug {
            if fns.iter().any(|f| f.starts_with("JTDI") || f.starts_with("JTDO") || f.starts_with("JTRST")) { "JTAG".to_string() } else { "SWD".to_string() }
        } else {
            name.clone()
        };
        let dev = b.add_part(&format!("dev_{name}"), unknown_device(&bus_name), None, part_data(if debug { "debug" } else { "other" }, None, None), "");
        placeholders += 1;
        let pin_name = if debug { bus_name.clone() } else if *bus == "other" { name.clone() } else { bus.to_string() };
        let mut own = SchEnd::new("MCU", if debug { &bus_name } else { name });
        own.dir = Some(dir);
        own.driver = true;
        let mut other = SchEnd::new(&dev, &pin_name);
        other.dir = Some("io");
        b.add_net(if debug { &bus_name } else { name }, vec![own, other], NetOpts::bus(bus));
    }
    if let Some(m) = b.part_mut("MCU") {
        for (pin, dir, label) in &gpios {
            m.set_pin(Pin { name: pin.clone(), number: Tri::Null, dir: dir.to_string(), net: label.clone() });
        }
    }
    for (which, mode) in [("HSE", hse), ("LSE", lse)] {
        let Some(mode) = mode else { continue };
        let hz: f64 = get(&format!("RCC.{which}_VALUE")).and_then(|v| v.parse().ok()).unwrap_or(0.);
        let f = freq_text(if hz > 0. { Some(hz) } else { None });
        let label = match &f {
            Some(f) => format!("{which} {f}"),
            None => which.to_string(),
        };
        let x = b.add_part(which, label, Some(mode).filter(|m| !m.is_empty()), part_data("crystal", None, None), "");
        let mut a = SchEnd::new(&x, "OSC");
        a.dir = Some("out");
        a.driver = true;
        let mut z = SchEnd::new("MCU", which);
        z.dir = Some("in");
        b.add_net(which, vec![a, z], NetOpts::bus("clock"));
    }
    let mut warnings = vec![];
    if placeholders > 0 {
        warnings.push(Warning::count("placeholders", placeholders));
    }
    let name = get("ProjectManager.ProjectName").or(part_number).or(mcu_name).unwrap_or_else(|| "MCU".into());
    Some(b.result(name, warnings))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ioc_peripherals_and_placeholders() {
        let ioc = "#MicroXplorer Configuration settings\nMcu.Family=STM32L4\nMcu.UserName=STM32L432KCUx\nMcu.Package=UFQFPN32\nPB7.Signal=I2C1_SDA\nPB6.Signal=I2C1_SCL\nPA5.Signal=GPIO_Output\nPA5.GPIO_Label=LED\nRCC.HSE_VALUE=8000000\nPA0-CK_IN.Signal=RCC_OSC_IN\nPA0-CK_IN.Mode=HSE-External-Oscillator\nProjectManager.ProjectName=blink\n";
        let r = parse_ioc(ioc, &|b| format!("? ({b})")).unwrap();
        assert_eq!(r.name, "blink");
        let labels: Vec<&str> = r.diagram.nodes.iter().map(|n| n.label.as_str()).collect();
        assert!(labels.contains(&"? (I2C1)") && labels.contains(&"HSE 8 MHz"), "{labels:?}");
        assert!(r.diagram.edges.iter().any(|e| e.data.bus.as_deref() == Some("I2C")));
        assert!(r.warnings.iter().any(|w| w.code == "placeholders"));
    }
}
