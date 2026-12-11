//! One paste box for every source the editor imports: the format is
//! recognised from the text (or chosen) and the matching pure parser runs.
//! Nothing is executed; only the pasted text is read, at most
//! `MAX_IMPORT_CHARS`. Each importer returns the diagram, counts for the
//! confirmation and warnings about what it could not read.

pub mod blockdesign;
pub mod cubemx;
pub mod devicetree;
pub mod hdl;
pub mod hdl_text;
pub mod kicad;
pub mod sch;
pub mod summary;

use super::Diagram;
use regex::Regex;
use std::sync::OnceLock;

/// Most characters a pasted source may have.
pub const MAX_IMPORT_CHARS: usize = 8_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    KicadNet,
    KicadSch,
    CubeMx,
    Devicetree,
    Verilog,
    Vhdl,
    VivadoBd,
    Qsys,
    ModelSummary,
}

impl Format {
    pub const ALL: [Format; 9] = [Format::KicadNet, Format::KicadSch, Format::CubeMx, Format::Devicetree, Format::Verilog, Format::Vhdl, Format::VivadoBd, Format::Qsys, Format::ModelSummary];

    /// Product and file names: the same in every language.
    pub fn name(self) -> &'static str {
        match self {
            Format::KicadNet => "KiCad .net",
            Format::KicadSch => "KiCad .kicad_sch",
            Format::CubeMx => "STM32CubeMX .ioc",
            Format::Devicetree => "Devicetree .dts / .overlay",
            Format::Verilog => "Verilog / SystemVerilog",
            Format::Vhdl => "VHDL",
            Format::VivadoBd => "Vivado .bd",
            Format::Qsys => "Quartus .qsys",
            Format::ModelSummary => "torchinfo / Keras summary",
        }
    }

    pub fn kind(self) -> &'static str {
        match self {
            Format::KicadNet | Format::KicadSch | Format::CubeMx | Format::Devicetree => "hw-schematic",
            Format::Verilog | Format::Vhdl | Format::VivadoBd | Format::Qsys => "fpga-block",
            Format::ModelSummary => "nn-architecture",
        }
    }
}

/// What an importer could not read; the app words it (`diagrams.warn_<code>`).
#[derive(Clone, Debug, PartialEq)]
pub struct Warning {
    pub code: String,
    pub n: Option<usize>,
    pub name: Option<String>,
}

impl Warning {
    pub fn new(code: &str) -> Self {
        Warning { code: code.into(), n: None, name: None }
    }
    pub fn count(code: &str, n: usize) -> Self {
        Warning { code: code.into(), n: Some(n), name: None }
    }
    pub fn named(code: &str, name: &str) -> Self {
        Warning { code: code.into(), n: None, name: Some(name.into()) }
    }
}

fn re(s: &str) -> Regex {
    Regex::new(s).expect("detect regex")
}

/// The format of a pasted text, from its first part; None when unsupported.
pub fn detect(text: &str) -> Option<Format> {
    let s: String = text.chars().take(200_000).collect();
    let s = s.trim_start_matches('\u{feff}');
    let t = s.trim_start();
    static R: OnceLock<Vec<Regex>> = OnceLock::new();
    let r = R.get_or_init(|| {
        vec![
            re(r"^\(\s*export\b"),
            re(r"\(\s*(components|nets)\b"),
            re(r"^\(\s*kicad_sch\b"),
            re(r"(?m)^#MicroXplorer|(?m)^Mcu\.(Family|Name|UserName|Pin\d+|IP\d+)\s*="),
            re(r#""design"\s*:"#),
            re(r#""(components|design_info|interface_nets)"\s*:"#),
            re(r"<system\b[^>]*>"),
            re(r"<module\b[^>]*\bkind\s*="),
            re(r"(?i)\bentity\s+\w+\s+is\b|\barchitecture\s+\w+\s+of\s+\w+\s+is\b"),
            re(r"\b(module|macromodule)\s+\w+"),
            re(r"\bendmodule\b"),
            re(r#"/dts-v1/\s*;|(?m)^\s*&[A-Za-z_]\w*\s*\{|(?m)^\s*/\s*\{|\bcompatible\s*=\s*"[^"]*"\s*[,;]"#),
        ]
    });
    if r[0].is_match(t) && r[1].is_match(s) {
        return Some(Format::KicadNet);
    }
    if r[2].is_match(t) {
        return Some(Format::KicadSch);
    }
    if r[3].is_match(s) {
        return Some(Format::CubeMx);
    }
    if (t.starts_with('{') || t.starts_with('[')) && r[4].is_match(s) && r[5].is_match(s) {
        return Some(Format::VivadoBd);
    }
    if r[6].is_match(s) && r[7].is_match(s) {
        return Some(Format::Qsys);
    }
    if s.contains("Layer (type") && (s.contains("Param #") || s.contains("Output Shape")) {
        return Some(Format::ModelSummary);
    }
    if r[8].is_match(s) {
        return Some(Format::Vhdl);
    }
    if r[9].is_match(s) && r[10].is_match(s) {
        return Some(Format::Verilog);
    }
    if r[11].is_match(s) {
        return Some(Format::Devicetree);
    }
    None
}

/// The diagram an import gives, with its counts and warnings.
pub struct Imported {
    pub format: Format,
    pub diagram: Diagram,
    /// design, module, board or MCU name
    pub name: String,
    /// parts / blocks / layers
    pub items: usize,
    /// nets / connections
    pub links: usize,
    /// passives left out
    pub omitted: usize,
    pub warnings: Vec<Warning>,
}

pub struct Labels<'a> {
    pub inputs: &'a str,
    pub outputs: &'a str,
    pub unknown_device: &'a dyn Fn(&str) -> String,
}

/// Run the parser of `format` on `text`; Ok(None) when it cannot be read as that format.
pub fn import(text: &str, format: Format, labels: &Labels) -> Result<Option<Imported>, String> {
    if text.len() > MAX_IMPORT_CHARS * 4 || text.chars().count() > MAX_IMPORT_CHARS {
        return Err(format!("the text is longer than {MAX_IMPORT_CHARS} characters"));
    }
    let sch = |r: Option<sch::SchImport>| r.map(|r| Imported { format, links: r.nets, items: r.parts, omitted: r.omitted, name: r.name, warnings: r.warnings, diagram: r.diagram });
    let hdl = |r: Option<hdl::HdlImport>| r.map(|r| Imported { format, items: r.blocks, links: r.links, omitted: 0, name: r.module, warnings: vec![], diagram: r.diagram });
    let block = |r: Option<blockdesign::BlockImport>| r.map(|r| Imported { format, items: r.blocks, links: r.links, omitted: 0, name: r.module, warnings: r.warnings, diagram: r.diagram });
    Ok(match format {
        Format::KicadNet => sch(kicad::parse_netlist(text)),
        Format::KicadSch => sch(kicad::parse_schematic(text)),
        Format::CubeMx => sch(cubemx::parse_ioc(text, labels.unknown_device)),
        Format::Devicetree => sch(devicetree::parse_devicetree(text)),
        Format::Verilog => hdl(hdl_text::parse_verilog(text, labels.inputs, labels.outputs)),
        Format::Vhdl => hdl(hdl_text::parse_vhdl(text, labels.inputs, labels.outputs)),
        Format::VivadoBd => block(blockdesign::parse_vivado_bd(text, labels.inputs, labels.outputs)),
        Format::Qsys => block(blockdesign::parse_qsys(text, labels.inputs, labels.outputs)),
        Format::ModelSummary => summary::parse_model_summary(text).map(|p| Imported { format, items: p.layers, links: p.diagram.edges.len(), omitted: 0, name: p.format.name().into(), warnings: vec![], diagram: p.diagram }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_formats() {
        assert_eq!(detect("(export (version \"E\") (components))"), Some(Format::KicadNet));
        assert_eq!(detect("(kicad_sch (version 1))"), Some(Format::KicadSch));
        assert_eq!(detect("#MicroXplorer Configuration settings\nMcu.Family=STM32L4"), Some(Format::CubeMx));
        assert_eq!(detect("module top(input a); endmodule"), Some(Format::Verilog));
        assert_eq!(detect("entity top is end;"), Some(Format::Vhdl));
        assert_eq!(detect("/dts-v1/;\n/ { };"), Some(Format::Devicetree));
        assert_eq!(detect("{\"design\": {\"components\": {}}}"), Some(Format::VivadoBd));
        assert_eq!(detect("<system name=\"x\"><module kind=\"a\" name=\"b\"/></system>"), Some(Format::Qsys));
        assert_eq!(detect("Layer (type)  Output Shape  Param #"), Some(Format::ModelSummary));
        assert_eq!(detect("hello"), None);
    }

    #[test]
    fn oversize_text_is_refused() {
        let big = "x".repeat(MAX_IMPORT_CHARS + 1);
        let labels = Labels { inputs: "In", outputs: "Out", unknown_device: &|b| b.to_string() };
        assert!(import(&big, Format::Verilog, &labels).is_err());
    }
}
