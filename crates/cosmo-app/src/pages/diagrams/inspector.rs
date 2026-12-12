//! The inspector: the fields of the selected node or edge (by type and
//! kind), the diagram's own properties, and alignment for a multi-selection.
//! Every field edits the drawing at once; typing in one field is one undo step.

use super::{DiagramsPage, node_icon};
use crate::theme::Pal;
use crate::ui::*;
use cosmo_core::diagrams::{self, Diagram, Edge, Kind, Node, Num, NumOrStr, Tri, hw, nn};
use gpui_kit::*;
use serde::{Deserialize, Serialize};

const MULTILINE: &[&str] = &[
    "description",
    "responsibilities",
    "attributes",
    "methods",
    "values",
    "columns",
    "elements",
    "params",
    "pins",
    "ports",
    "security",
    "standards",
    "code",
    "doc_description",
];

/// The node's fields, in order. `tech` (the technology logo) is drawn as
/// the logo picker, not as text.
fn node_fields(kind: Kind, n: &Node) -> Vec<&'static str> {
    let cloud = matches!(kind, Kind::HighLevel | Kind::Microservice | Kind::UmlDeployment);
    if kind == Kind::Freeform {
        // A hand-drawn canvas: the words and, on boxes, a logo; no notation.
        return match n.node_type.as_str() {
            "text" => vec!["label"],
            "rounded" | "ellipse" | "diamond" | "note" | "actor" | "zone" => vec!["label", "description"],
            _ => vec!["label", "tech", "technology", "description"],
        };
    }
    let mut f: Vec<&'static str> = match n.node_type.as_str() {
        "class" | "interface" => vec!["label", "stereotype", "attributes", "methods", "description"],
        "enum" => vec!["label", "values"],
        "entity" => vec!["label", "columns", "description"],
        "screen" => vec!["label", "route", "elements"],
        "state" => vec!["label", "entry", "exit", "description"],
        "initial" | "final" | "fork" | "join" | "merge" => vec!["label"],
        "decision" | "choice" | "usecase" | "start" | "end" | "action" | "note" | "actor" => vec!["label", "description"],
        "process" | "datastore" => vec!["label", "number", "technology", "description"],
        "package" if !diagrams::is_container(n) => vec!["label", "stereotype", "elements", "description"],
        "broker" => vec!["label", "technology", "elements", "description"],
        "layer" | "block" => vec!["label", "layer", "params", "out_shape", "param_count", "repeat", "description"],
        "part" => vec!["label", "part_number", "package", "voltage", "pins", "description"],
        "ip" => vec!["label", "vendor_ip", "clock_domain", "ports", "params", "description"],
        "zone" | "trust-boundary" | "package" | "system" if diagrams::is_container(n) => {
            let mut v = vec!["label", "scope", "technology"];
            if kind.is_hardware() {
                v.extend(["voltage", "clock_domain", "frequency"]);
            }
            if cloud {
                v.extend(["provider", "region", "exposure", "icon"]);
            }
            v.push("description");
            v
        }
        _ => vec!["label", "tech", "technology", "description", "responsibilities"],
    };
    if cloud && matches!(n.node_type.as_str(), "service" | "database" | "queue" | "api-gateway" | "container" | "component" | "client") {
        f.extend(["provider", "service", "category", "ml_role", "icon"]);
    }
    if !matches!(n.node_type.as_str(), "initial" | "final" | "fork" | "join" | "merge" | "note") {
        f.extend(["security", "standards", "code"]);
    }
    f
}

fn edge_fields(kind: Kind, e: &Edge) -> Vec<&'static str> {
    let mut f = vec!["e_label"];
    match e.edge_type.as_str() {
        "association" | "aggregation" | "composition" | "relationship" | "inheritance" | "implementation" | "dependency" if matches!(kind, Kind::UmlClass | Kind::Erd) => f.extend(["src_card", "tgt_card"]),
        "transition" => f.extend(["trigger", "guard"]),
        "flow" => f.push("guard"),
        "message" => f.extend(["order", "fragment", "guard"]),
        "net" => f.extend(["net", "address", "e_voltage"]),
        "signal" => f.extend(["net", "width", "address", "cdc"]),
        "clock" => f.extend(["net", "e_clock_domain", "e_frequency"]),
        "reset" => f.push("net"),
        "uses" | "request" | "publish" | "subscribe" | "dataflow" | "dependency" => f.push("e_technology"),
        _ => {}
    }
    f
}

const DOC_FIELDS: &[&str] = &["title", "doc_description"];
const MODEL_FIELDS: &[&str] = &["m_tech", "m_task", "m_input", "m_output", "m_total", "m_trainable", "m_flops"];

fn list(v: &Option<Vec<String>>) -> String {
    v.as_ref().map(|l| l.join("\n")).unwrap_or_default()
}
fn tri(v: &Tri<String>) -> String {
    match v {
        Tri::Val(s) => s.clone(),
        Tri::Null => "?".into(),
        Tri::Absent => String::new(),
    }
}
fn set_tri(text: &str) -> Tri<String> {
    match text.trim() {
        "" => Tri::Absent,
        "?" => Tri::Null,
        s => Tri::Val(s.to_string()),
    }
}
fn opt(text: &str) -> Option<String> {
    Some(text.trim().to_string()).filter(|s| !s.is_empty())
}
fn count_text(v: &Tri<Num>) -> String {
    match v {
        Tri::Val(n) => diagrams::fmt_num(n.0),
        Tri::Null => "?".into(),
        Tri::Absent => String::new(),
    }
}
fn set_count(text: &str) -> Tri<Num> {
    match text.trim() {
        "" => Tri::Absent,
        "?" => Tri::Null,
        s => nn::parse_count(s).map(|v| Tri::Val(Num(v))).unwrap_or(Tri::Null),
    }
}
fn width_tri_text(w: &Tri<NumOrStr>) -> String {
    match w {
        Tri::Val(v) => v.text(),
        Tri::Null => "?".into(),
        Tri::Absent => String::new(),
    }
}
fn set_width(text: &str) -> Tri<NumOrStr> {
    match text.trim() {
        "" => Tri::Absent,
        "?" => Tri::Null,
        s => match s.parse::<f64>() {
            Ok(n) => Tri::Val(NumOrStr::Num(Num(n))),
            Err(_) => Tri::Val(NumOrStr::Str(s.into())),
        },
    }
}

fn get_node(n: &Node, key: &str) -> String {
    let d = &n.data;
    match key {
        "label" => n.label.clone(),
        "description" => n.description.clone().unwrap_or_default(),
        "technology" => d.technology.clone().unwrap_or_default(),
        "tech" => d.tech.clone().unwrap_or_default(),
        "responsibilities" => list(&d.responsibilities),
        "stereotype" => d.stereotype.clone().unwrap_or_default(),
        "attributes" => diagrams::members_to_text(d.attributes.as_deref().unwrap_or_default(), false),
        "methods" => diagrams::members_to_text(d.methods.as_deref().unwrap_or_default(), true),
        "values" => list(&d.values),
        "columns" => diagrams::columns_to_text(d.columns.as_deref().unwrap_or_default()),
        "entry" => d.entry.clone().unwrap_or_default(),
        "exit" => d.exit.clone().unwrap_or_default(),
        "route" => d.route.clone().unwrap_or_default(),
        "elements" => list(&d.elements),
        "number" => d.number.clone().unwrap_or_default(),
        "provider" => d.provider.clone().unwrap_or_default(),
        "service" => d.service.clone().unwrap_or_default(),
        "category" => d.category.clone().unwrap_or_default(),
        "ml_role" => d.ml_role.clone().unwrap_or_default(),
        "icon" => d.icon.clone().unwrap_or_default(),
        "scope" => d.scope.clone().unwrap_or_default(),
        "exposure" => d.exposure.clone().unwrap_or_default(),
        "region" => d.region.clone().unwrap_or_default(),
        "layer" => d.layer.clone().unwrap_or_default(),
        "params" => nn::params_to_lines(d.params.as_ref()),
        "out_shape" => tri(&d.out_shape),
        "param_count" => count_text(&d.param_count),
        "repeat" => match &d.repeat {
            Some(serde_json::Value::String(s)) => s.clone(),
            Some(v) => v.to_string(),
            None => String::new(),
        },
        "part_number" => tri(&d.part_number),
        "package" => tri(&d.package),
        "voltage" => tri(&d.voltage),
        "pins" => hw::pins_to_lines(d.pins.as_deref().unwrap_or_default()),
        "vendor_ip" => tri(&d.vendor_ip),
        "clock_domain" => d.clock_domain.clone().unwrap_or_default(),
        "frequency" => tri(&d.frequency),
        "ports" => hw::ports_to_lines(d.ports.as_deref().unwrap_or_default()),
        "security" => list(&d.security),
        "standards" => list(&d.standards),
        "code" => list(&d.code),
        _ => String::new(),
    }
}

fn set_node(n: &mut Node, key: &str, v: &str) {
    let d = &mut n.data;
    match key {
        "label" => n.label = v.to_string(),
        "description" => n.description = opt(v),
        "technology" => d.technology = opt(v),
        "tech" => d.tech = opt(v),
        "responsibilities" => d.responsibilities = diagrams::lines_to_list(v),
        "stereotype" => d.stereotype = opt(v),
        "attributes" => d.attributes = Some(diagrams::text_to_members(v, false)).filter(|x| !x.is_empty()),
        "methods" => d.methods = Some(diagrams::text_to_members(v, true)).filter(|x| !x.is_empty()),
        "values" => d.values = diagrams::lines_to_list(v),
        "columns" => d.columns = Some(diagrams::text_to_columns(v)).filter(|x| !x.is_empty()),
        "entry" => d.entry = opt(v),
        "exit" => d.exit = opt(v),
        "route" => d.route = opt(v),
        "elements" => d.elements = diagrams::lines_to_list(v),
        "number" => d.number = opt(v),
        "provider" => d.provider = opt(v),
        "service" => d.service = opt(v),
        "category" => d.category = opt(v),
        "ml_role" => d.ml_role = opt(v),
        "icon" => d.icon = opt(v),
        "scope" => d.scope = opt(v),
        "exposure" => d.exposure = opt(v),
        "region" => d.region = opt(v),
        "layer" => d.layer = opt(v),
        "params" => d.params = nn::lines_to_params(v),
        "out_shape" => d.out_shape = set_tri(v),
        "param_count" => d.param_count = set_count(v),
        "repeat" => {
            d.repeat = match v.trim() {
                "" => None,
                s => Some(s.parse::<i64>().map(serde_json::Value::from).unwrap_or_else(|_| serde_json::Value::String(s.into()))),
            }
        }
        "part_number" => d.part_number = set_tri(v),
        "package" => d.package = set_tri(v),
        "voltage" => d.voltage = set_tri(v),
        "pins" => d.pins = hw::lines_to_pins(v),
        "vendor_ip" => d.vendor_ip = set_tri(v),
        "clock_domain" => d.clock_domain = opt(v),
        "frequency" => d.frequency = set_tri(v),
        "ports" => d.ports = hw::lines_to_ports(v),
        "security" => d.security = diagrams::lines_to_list(v),
        "standards" => d.standards = diagrams::lines_to_list(v),
        "code" => d.code = diagrams::lines_to_list(v),
        _ => {}
    }
}

fn get_edge(e: &Edge, key: &str) -> String {
    let d = &e.data;
    match key {
        "e_label" => e.label.clone().unwrap_or_default(),
        "src_card" => d.source_cardinality.clone().unwrap_or_default(),
        "tgt_card" => d.target_cardinality.clone().unwrap_or_default(),
        "trigger" => d.trigger.clone().unwrap_or_default(),
        "guard" => d.guard.clone().unwrap_or_default(),
        "e_technology" => d.technology.clone().unwrap_or_default(),
        "order" => d.order.map(|o| diagrams::fmt_num(o.0)).unwrap_or_default(),
        "fragment" => d.fragment.clone().unwrap_or_default(),
        "net" => d.net.clone().unwrap_or_default(),
        "address" => d.address.clone().unwrap_or_default(),
        "e_voltage" => tri(&d.voltage),
        "width" => width_tri_text(&d.width),
        "e_frequency" => tri(&d.frequency),
        "e_clock_domain" => d.clock_domain.clone().unwrap_or_default(),
        "cdc" => d.cdc.clone().unwrap_or_default(),
        _ => String::new(),
    }
}

fn set_edge(e: &mut Edge, key: &str, v: &str) {
    let d = &mut e.data;
    match key {
        "e_label" => e.label = opt(v),
        "src_card" => d.source_cardinality = opt(v),
        "tgt_card" => d.target_cardinality = opt(v),
        "trigger" => d.trigger = opt(v),
        "guard" => d.guard = opt(v),
        "e_technology" => d.technology = opt(v),
        "order" => d.order = v.trim().parse::<f64>().ok().map(Num),
        "fragment" => d.fragment = opt(v),
        "net" => d.net = opt(v),
        "address" => d.address = opt(v),
        "e_voltage" => d.voltage = set_tri(v),
        "width" => d.width = set_width(v),
        "e_frequency" => d.frequency = set_tri(v),
        "e_clock_domain" => d.clock_domain = opt(v),
        "cdc" => d.cdc = opt(v),
        _ => {}
    }
}

fn get_doc(d: &Diagram, key: &str) -> String {
    let m = d.model.clone().unwrap_or_default();
    match key {
        "title" => d.title.clone(),
        "doc_description" => d.description.clone().unwrap_or_default(),
        "m_tech" => m.tech.unwrap_or_default(),
        "m_task" => m.task.unwrap_or_default(),
        "m_input" => tri(&m.input_shape),
        "m_output" => tri(&m.output_shape),
        "m_total" => count_text(&m.total_params),
        "m_trainable" => count_text(&m.trainable_params),
        "m_flops" => match &m.flops {
            Tri::Val(serde_json::Value::String(s)) => s.clone(),
            Tri::Val(v) => v.to_string(),
            Tri::Null => "?".into(),
            Tri::Absent => String::new(),
        },
        _ => String::new(),
    }
}

fn set_doc(d: &mut Diagram, key: &str, v: &str) {
    if key.starts_with("m_") {
        let m = d.model.get_or_insert_with(Default::default);
        match key {
            "m_tech" => m.tech = opt(v),
            "m_task" => m.task = opt(v),
            "m_input" => m.input_shape = set_tri(v),
            "m_output" => m.output_shape = set_tri(v),
            "m_total" => m.total_params = set_count(v),
            "m_trainable" => m.trainable_params = set_count(v),
            "m_flops" => {
                m.flops = match v.trim() {
                    "" => Tri::Absent,
                    "?" => Tri::Null,
                    s => Tri::Val(serde_json::Value::String(s.into())),
                }
            }
            _ => {}
        }
        return;
    }
    match key {
        "title" => d.title = v.to_string(),
        "doc_description" => d.description = opt(v),
        _ => {}
    }
}

/// One row of the inspector as the script draws it.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Item {
    Choice { key: &'static str, label: String, current: String, options: Vec<Opt> },
    Chips { key: &'static str, label: String, options: Vec<Opt> },
    Text { key: &'static str, label: String, value: String, multiline: bool, mono: bool },
    Ends { from: String, to: String },
    Buttons { buttons: Vec<Button> },
    Align { buttons: Vec<Button> },
    Label { text: String },
    Warn { text: String },
    /// The technology logo: a picker of the bundled logos by group.
    Logo { key: &'static str, label: String, current: Option<Logo>, raw: String, groups: Vec<LogoGroup> },
}

#[derive(Serialize, Clone)]
pub(crate) struct Logo {
    slug: &'static str,
    title: &'static str,
    /// `#rrggbbaa`, readable on the theme (a near-white logo turns to the
    /// text colour on a light theme, a near-black one on a dark theme).
    color: String,
}

#[derive(Serialize)]
pub(crate) struct LogoGroup {
    id: &'static str,
    label: String,
    items: Vec<Logo>,
}

fn logo(p: &Pal, slug: &'static str) -> Option<Logo> {
    let (title, hex) = cosmo_core::tech::get(slug)?;
    let c = u32::from_str_radix(hex, 16).unwrap_or(0x888888);
    Some(Logo { slug, title, color: crate::jsui::values::hex(super::canvas::logo_color(p, c)) })
}

/// Every bundled logo by group, in the picker's order.
fn logo_groups(p: &Pal) -> Vec<LogoGroup> {
    cosmo_core::tech::GROUPS.iter().map(|(id, slugs)| LogoGroup { id, label: t(&format!("dtech.{id}")), items: slugs.iter().filter_map(|s| logo(p, s)).collect() }).collect()
}

#[derive(Serialize)]
pub(crate) struct Opt {
    value: String,
    label: String,
    on: bool,
}

#[derive(Serialize)]
pub(crate) struct Button {
    id: &'static str,
    icon: &'static str,
    label: String,
}

#[derive(Serialize)]
pub(crate) struct InspectorSnap {
    n: u64,
    label_focus: u64,
    title: String,
    icon: Option<&'static str>,
    can_delete: bool,
    items: Vec<Item>,
}

#[derive(Deserialize)]
pub(crate) struct FieldArg {
    pub key: String,
    pub text: String,
}

#[derive(Deserialize)]
pub(crate) struct ChoiceArg {
    pub key: String,
    pub value: String,
}

fn opts(options: Vec<(String, String)>, current: &str) -> Vec<Opt> {
    options.into_iter().map(|(value, label)| Opt { on: value == current, value, label }).collect()
}

fn choice(key: &'static str, label: String, current: String, options: Vec<(String, String)>) -> Item {
    let shown = options.iter().find(|o| o.0 == current).map(|o| o.1.clone()).unwrap_or(if current.is_empty() { "—".to_string() } else { current.clone() });
    Item::Choice { key, label, current: shown, options: opts(options, &current) }
}

fn chips(key: &'static str, label: String, current: &str, options: &[(&str, String)]) -> Item {
    Item::Chips { key, label, options: options.iter().map(|(v, l)| Opt { value: v.to_string(), label: l.clone(), on: *v == current }).collect() }
}

/// The choice fields `set_choice` knows.
const CHOICES: &[&str] = &["type", "part", "ip_type", "platform", "frame", "message_type", "bus", "iface", "source_pin", "target_pin", "tech"];

impl DiagramsPage {
    /// The value of a field for the current selection.
    fn field_value(&self, key: &str) -> String {
        let Some(doc) = &self.doc else { return String::new() };
        if let Some(id) = self.sel.single_node() {
            return doc.node(id).map(|n| get_node(n, key)).unwrap_or_default();
        }
        if let Some(ix) = self.sel.single_edge() {
            return doc.edges.get(ix).map(|e| get_edge(e, key)).unwrap_or_default();
        }
        get_doc(doc, key)
    }

    /// Start every field again from the selection (after it or the drawing
    /// changed elsewhere): the script's fields get a new round.
    pub(crate) fn sync_inspector(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        self.insp_n += 1;
        cx.notify();
    }

    /// The text fields shown for the selection (their keys, `'static`).
    fn text_keys(&self) -> Vec<&'static str> {
        let Some(doc) = &self.doc else { return vec![] };
        let kind = doc.kind();
        if let Some(n) = self.sel.single_node().and_then(|id| doc.node(id)) {
            return node_fields(kind, n);
        }
        if let Some(e) = self.sel.single_edge().and_then(|ix| doc.edges.get(ix)) {
            return edge_fields(kind, e);
        }
        if self.show_doc {
            let mut keys: Vec<&'static str> = DOC_FIELDS.to_vec();
            if kind == Kind::NnArchitecture {
                keys.extend(MODEL_FIELDS);
            }
            return keys;
        }
        vec![]
    }

    /// Text typed into field `key`: the drawing follows at once (typing in
    /// one field is one undo step).
    pub(crate) fn apply_field(&mut self, key: &str, text: &str, cx: &mut Context<Self>) {
        let Some(key) = self.text_keys().into_iter().find(|k| *k == key) else { return };
        let Some(mut doc) = self.doc.clone() else { return };
        if let Some(id) = self.sel.single_node().map(str::to_string) {
            let Some(n) = doc.node_mut(&id) else { return };
            if get_node(n, key) == text {
                return;
            }
            set_node(n, key, text);
        } else if let Some(ix) = self.sel.single_edge() {
            let Some(e) = doc.edges.get_mut(ix) else { return };
            if get_edge(e, key) == text {
                return;
            }
            set_edge(e, key, text);
            if key == "order" {
                diagrams::renumber(&mut doc);
            }
        } else if self.show_doc {
            if get_doc(&doc, key) == text {
                return;
            }
            set_doc(&mut doc, key, text);
        } else {
            return;
        }
        // frames grow with what they hold; new boxes fit
        diagrams::layout::fit_frames(&mut doc, None);
        self.commit(doc, Some(key), cx);
    }

    /// Set a dropdown / segmented value on the selection.
    pub(crate) fn set_choice(&mut self, field: &str, value: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(field) = CHOICES.iter().copied().find(|c| *c == field) else { return };
        let Some(mut doc) = self.doc.clone() else { return };
        if let Some(id) = self.sel.single_node().map(str::to_string) {
            if field == "frame" {
                for n in doc.nodes.iter_mut() {
                    if let Some(c) = n.data.contains.as_mut() {
                        c.retain(|x| *x != id);
                    }
                    if n.id == value {
                        n.data.contains.get_or_insert_with(Vec::new).push(id.clone());
                    }
                }
                diagrams::layout::fit_frames(&mut doc, None);
            } else if let Some(n) = doc.node_mut(&id) {
                match field {
                    "type" => {
                        n.node_type = value;
                        if n.data.is_empty() {
                            diagrams::size::seed_data(n);
                        }
                    }
                    "part" => n.data.part = Some(value),
                    // a logo by its slug; written as its title ("PostgreSQL"), as agents write it
                    "tech" => n.data.tech = cosmo_core::tech::get(&value).map(|(title, _)| title.to_string()),
                    "ip_type" => n.data.ip_type = Some(value),
                    "platform" => n.data.platform = Some(value),
                    _ => {}
                }
            }
        } else if let Some(ix) = self.sel.single_edge()
            && let Some(e) = doc.edges.get_mut(ix)
        {
            let v = if value.is_empty() { None } else { Some(value.clone()) };
            match field {
                "type" => e.edge_type = value,
                "message_type" => e.data.message_type = v,
                "bus" => e.data.bus = v,
                "iface" => e.data.iface = v,
                "source_pin" => e.data.source_pin = v,
                "target_pin" => e.data.target_pin = v,
                _ => {}
            }
        }
        self.commit(doc, None, cx);
        self.sync_inspector(window, cx);
    }

    pub(crate) fn reverse_edge(&mut self, cx: &mut Context<Self>) {
        let (Some(ix), Some(mut doc)) = (self.sel.single_edge(), self.doc.clone()) else { return };
        if let Some(e) = doc.edges.get_mut(ix) {
            std::mem::swap(&mut e.source, &mut e.target);
            std::mem::swap(&mut e.data.source_pin, &mut e.data.target_pin);
            std::mem::swap(&mut e.data.source_cardinality, &mut e.data.target_cardinality);
        }
        self.commit(doc, None, cx);
    }

    /// Sequence diagrams: move a message up / down, a participant left / right.
    pub(crate) fn move_seq(&mut self, delta: i32, window: &mut Window, cx: &mut Context<Self>) {
        let Some(mut doc) = self.doc.clone() else { return };
        if let Some(ix) = self.sel.single_edge() {
            let order = diagrams::sorted_messages(&doc);
            let Some(k) = order.iter().position(|&i| i == ix) else { return };
            let j = k as i32 + delta;
            if j < 0 || j as usize >= order.len() {
                return;
            }
            let other = order[j as usize];
            let (a, b) = (doc.edges[ix].data.order, doc.edges[other].data.order);
            doc.edges[ix].data.order = b.or(Some(Num(j as f64 + 1.)));
            doc.edges[other].data.order = a.or(Some(Num(k as f64 + 1.)));
            diagrams::renumber(&mut doc);
        } else if let Some(id) = self.sel.single_node().map(str::to_string) {
            let Some(k) = doc.nodes.iter().position(|n| n.id == id) else { return };
            let j = k as i32 + delta;
            if j < 0 || j as usize >= doc.nodes.len() {
                return;
            }
            doc.nodes.swap(k, j as usize);
        }
        self.commit(doc, None, cx);
        self.sync_inspector(window, cx);
    }

    /// Align the selected boxes: 0 left, 1 centre, 2 right, 3 top, 4 middle, 5 bottom.
    pub(crate) fn align(&mut self, how: u8, cx: &mut Context<Self>) {
        let Some(mut doc) = self.doc.clone() else { return };
        let boxes: Vec<(String, diagrams::layout::Rect)> = self.sel.nodes.iter().filter_map(|id| doc.node(id).map(|n| (id.clone(), diagrams::layout::box_of(n)))).collect();
        if boxes.len() < 2 {
            return;
        }
        let all = boxes.iter().map(|b| b.1).reduce(|a, b| a.union(&b)).unwrap_or_default();
        for (id, r) in &boxes {
            let Some(n) = doc.node_mut(id) else { continue };
            let p = n.position.unwrap_or_default();
            n.position = Some(match how {
                0 => diagrams::Pos { x: all.x, y: p.y },
                1 => diagrams::Pos { x: all.x + (all.w - r.w) / 2., y: p.y },
                2 => diagrams::Pos { x: all.right() - r.w, y: p.y },
                3 => diagrams::Pos { x: p.x, y: all.y },
                4 => diagrams::Pos { x: p.x, y: all.y + (all.h - r.h) / 2. },
                _ => diagrams::Pos { x: p.x, y: all.bottom() - r.h },
            });
        }
        diagrams::layout::fit_frames(&mut doc, None);
        self.commit(doc, None, cx);
    }

    fn text_item(&self, key: &'static str) -> Item {
        Item::Text {
            key,
            label: t(&format!("diagrams.f_{key}")),
            value: self.field_value(key),
            multiline: MULTILINE.contains(&key),
            mono: matches!(key, "attributes" | "methods" | "columns" | "params" | "pins" | "ports" | "code"),
        }
    }

    /// What the inspector shows for the selection (`None`: it is closed).
    pub(crate) fn inspector_snap(&self, pal: &Pal) -> Option<InspectorSnap> {
        let doc = self.doc.clone()?;
        let kind = doc.kind();
        let (node_types, edge_types) = kind.rules();
        let mut items: Vec<Item> = vec![];
        let title: String;
        if let Some(id) = self.sel.single_node().map(str::to_string) {
            let n = doc.node(&id)?.clone();
            title = t(&format!("dnode.{}", n.node_type));
            let types: Vec<(String, String)> = node_types.iter().map(|t2| (t2.to_string(), t(&format!("dnode.{t2}")))).collect();
            items.push(choice("type", t("diagrams.type"), n.node_type.clone(), types));
            if n.node_type == "part" {
                let o = hw::PART_KINDS.iter().map(|k| (k.to_string(), t(&format!("dpart.{k}")))).collect();
                items.push(choice("part", t("diagrams.f_part"), n.data.part.clone().unwrap_or_default(), o));
            }
            if n.node_type == "ip" {
                let o = hw::IP_TYPES.iter().map(|k| (k.to_string(), t(&format!("dpart.{k}")))).collect();
                items.push(choice("ip_type", t("diagrams.f_ip_type"), n.data.ip_type.clone().unwrap_or_default(), o));
            }
            if matches!(n.node_type.as_str(), "screen" | "client") {
                // No platform shows none picked (never a guessed "mobile").
                let cur = n.data.platform.clone().unwrap_or_default();
                items.push(chips("platform", t("diagrams.f_platform"), &cur, &[("web", t("diagrams.web")), ("mobile", t("diagrams.mobile")), ("desktop", t("diagrams.desktop"))]));
            }
            for key in node_fields(kind, &n) {
                if key == "tech" {
                    let raw = n.data.tech.clone().unwrap_or_default();
                    let slug = cosmo_core::tech::find(&raw).or_else(|| diagrams::icons::match_tech(&raw));
                    items.push(Item::Logo { key, label: t("diagrams.f_logo"), current: slug.and_then(|s| logo(pal, s)), raw, groups: logo_groups(pal) });
                    continue;
                }
                items.push(self.text_item(key));
            }
            // the frame it sits in
            if kind != Kind::UmlSequence {
                let frames: Vec<(String, String)> = std::iter::once((String::new(), t("diagrams.no_frame")))
                    .chain(doc.nodes.iter().filter(|f| matches!(f.node_type.as_str(), "zone" | "trust-boundary" | "package" | "system" | "block") && f.id != n.id && !diagrams::members_of(&doc, &n.id).contains(&f.id)).map(|f| (f.id.clone(), f.label.clone())))
                    .collect();
                if frames.len() > 1 {
                    let cur = diagrams::parent_map(&doc).get(&n.id).cloned().unwrap_or_default();
                    items.push(choice("frame", t("diagrams.frame"), cur, frames));
                }
            } else {
                items.push(Item::Buttons {
                    buttons: vec![Button { id: "seq-left", icon: "arrow-left", label: t("diagrams.move_left") }, Button { id: "seq-right", icon: "arrow-right", label: t("diagrams.move_right") }],
                });
            }
        } else if let Some(ix) = self.sel.single_edge() {
            let e = doc.edges.get(ix)?.clone();
            title = t(&format!("dedge.{}", e.edge_type));
            let from = doc.node(&e.source).map(|n| n.label.clone()).unwrap_or_default();
            let to = doc.node(&e.target).map(|n| n.label.clone()).unwrap_or_default();
            items.push(Item::Ends { from, to });
            let types: Vec<(&str, String)> = edge_types.iter().map(|t2| (*t2, t(&format!("dedge.{t2}")))).collect();
            if types.len() > 1 {
                items.push(chips("type", t("diagrams.type"), &e.edge_type, &types));
            }
            if e.edge_type == "message" {
                let cur = e.data.message_type.clone().unwrap_or_else(|| "sync".into());
                let o: Vec<(&str, String)> = ["sync", "async", "reply", "create"].iter().map(|m| (*m, t(&format!("diagrams.msg_{m}")))).collect();
                items.push(chips("message_type", t("diagrams.f_message_type"), &cur, &o));
            }
            if e.edge_type == "net" {
                let o = std::iter::once((String::new(), "—".to_string())).chain(hw::BUSES.iter().map(|b| (b.to_string(), b.to_string()))).collect();
                items.push(choice("bus", t("diagrams.f_bus"), e.data.bus.clone().unwrap_or_default(), o));
            }
            if e.edge_type == "signal" {
                let o = std::iter::once((String::new(), "—".to_string())).chain(hw::IFACES.iter().map(|b| (b.to_string(), b.to_string()))).collect();
                items.push(choice("iface", t("diagrams.f_iface"), e.data.iface.clone().unwrap_or_default(), o));
            }
            for key in edge_fields(kind, &e) {
                items.push(self.text_item(key));
            }
            if kind.is_hardware() {
                for (key, node, cur) in [("source_pin", &e.source, e.data.source_pin.clone()), ("target_pin", &e.target, e.data.target_pin.clone())] {
                    let pins = doc.node(node).map(hw::pin_names).unwrap_or_default();
                    if !pins.is_empty() {
                        let o = std::iter::once((String::new(), t("diagrams.pin_none"))).chain(pins.into_iter().map(|p| (p.clone(), p))).collect();
                        items.push(choice(key, t(&format!("diagrams.f_{key}")), cur.unwrap_or_default(), o));
                    }
                }
            }
            let mut buttons = vec![];
            if kind == Kind::UmlSequence {
                buttons.push(Button { id: "seq-up", icon: "arrow-up", label: t("diagrams.move_up") });
                buttons.push(Button { id: "seq-down", icon: "arrow-down", label: t("diagrams.move_down") });
            }
            buttons.push(Button { id: "reverse-edge", icon: "arrow-left-right", label: t("diagrams.reverse") });
            items.push(Item::Buttons { buttons });
        } else if !self.sel.is_empty() {
            title = tf("diagrams.selected_n", &[("n", &(self.sel.nodes.len() + self.sel.edges.len()).to_string())]);
            if self.sel.nodes.len() >= 2 {
                let b = |icon, key: &str| Button { id: "align", icon, label: t(key) };
                items.push(Item::Align {
                    buttons: vec![
                        b("align-start-vertical", "diagrams.align_left"),
                        b("align-center-vertical", "diagrams.align_center"),
                        b("align-end-vertical", "diagrams.align_right"),
                        b("align-start-horizontal", "diagrams.align_top"),
                        b("align-center-horizontal", "diagrams.align_middle"),
                        b("align-end-horizontal", "diagrams.align_bottom"),
                    ],
                });
            }
        } else if self.show_doc {
            title = t("diagrams.properties");
            for key in DOC_FIELDS {
                items.push(self.text_item(key));
            }
            if kind == Kind::NnArchitecture {
                items.push(Item::Label { text: t("diagrams.model") });
                for key in MODEL_FIELDS {
                    items.push(self.text_item(key));
                }
            }
            let problems = doc.problems();
            if !problems.is_empty() {
                items.push(Item::Label { text: tf("diagrams.problems", &[("n", &problems.len().to_string())]) });
                for pr in problems {
                    items.push(Item::Warn { text: pr });
                }
            }
        } else {
            return None;
        }
        let icon = self.sel.single_node().and_then(|id| doc.node(id)).map(|n| node_icon(&n.node_type));
        Some(InspectorSnap { n: self.insp_n, label_focus: self.label_focus, title, icon, can_delete: !self.sel.is_empty(), items })
    }
}
