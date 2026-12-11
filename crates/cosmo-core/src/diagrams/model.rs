//! The Cosmo diagram format v1 (`cosmo-skills/shared/diagram-format.md`), the
//! same JSON the skills write: nodes with `data`, edges with `source` /
//! `target`, optional positions. Older Rust files (`details`, `parent`,
//! `from` / `to`, `x` / `y`) are read and written back in this format.
//! Fields Cosmo does not know are kept as they are (`extra`).

use serde::de::Deserializer;
use serde::ser::Serializer;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// A value that may be absent, written as `null` (unknown) or set. The
/// format uses `null` for "not known" (never guessed), so it differs from
/// a missing key.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Tri<T> {
    #[default]
    Absent,
    Null,
    Val(T),
}

impl<T> Tri<T> {
    pub fn is_absent(&self) -> bool {
        matches!(self, Tri::Absent)
    }
    pub fn get(&self) -> Option<&T> {
        match self {
            Tri::Val(v) => Some(v),
            _ => None,
        }
    }
    pub fn from_opt(v: Option<T>) -> Self {
        match v {
            Some(v) => Tri::Val(v),
            None => Tri::Null,
        }
    }
}

impl<T: Serialize> Serialize for Tri<T> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Tri::Val(v) => v.serialize(s),
            _ => s.serialize_none(),
        }
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Tri<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(Tri::from_opt(Option::<T>::deserialize(d)?))
    }
}

/// A number written back as an integer when it is one (`9408`, not `9408.0`).
#[derive(Clone, Copy, Debug, Default, PartialEq, PartialOrd)]
pub struct Num(pub f64);

impl Serialize for Num {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        if self.0.fract() == 0. && self.0.abs() < 9.0e15 { s.serialize_i64(self.0 as i64) } else { s.serialize_f64(self.0) }
    }
}

impl<'de> Deserialize<'de> for Num {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(Num(f64::deserialize(d)?))
    }
}

/// Bits as a number, or a parameter name (`"DATA_W"`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum NumOrStr {
    Num(Num),
    Str(String),
}

impl NumOrStr {
    pub fn num(&self) -> Option<f64> {
        match self {
            NumOrStr::Num(n) => Some(n.0),
            NumOrStr::Str(_) => None,
        }
    }
    pub fn text(&self) -> String {
        match self {
            NumOrStr::Num(n) => fmt_num(n.0),
            NumOrStr::Str(s) => s.clone(),
        }
    }
}

pub fn fmt_num(v: f64) -> String {
    if v.fract() == 0. && v.abs() < 9.0e15 { format!("{}", v as i64) } else { format!("{v}") }
}

fn is_false(b: &bool) -> bool {
    !*b
}

// Members and columns come from agents, which write the same thing in
// several shapes: flags as `true`, `"yes"`, `1` or `null`, a default as
// `0`, a foreign key as `true` (no target named), `"users.id"` or
// `{"table": "users", "column": "id"}`, parameters as a list. Every shape
// reads; one strict field used to fail the whole diagram (an ERD reply
// with `"fk": false` on every column was refused).

/// A flag in any of the shapes agents write; anything else is `false`.
fn loose_bool<'de, D: Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Bool(b) => b,
        Value::Number(n) => n.as_f64().is_some_and(|v| v != 0.),
        Value::String(s) => matches!(s.trim().to_ascii_lowercase().as_str(), "true" | "yes" | "y" | "1"),
        _ => false,
    })
}

/// Text of a scalar or a list (`null` is none); a list of `{name, type}`
/// reads as `name: type, …`.
pub(crate) fn loose_text(v: &Value) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => Some(s.clone()),
        Value::Bool(_) | Value::Number(_) => Some(v.to_string()),
        Value::Array(items) => Some(items.iter().filter_map(|i| match i {
            Value::Object(m) => {
                let name = m.get("name").and_then(loose_text).unwrap_or_default();
                match m.get("type").and_then(loose_text) {
                    Some(t) if !name.is_empty() => Some(format!("{name}: {t}")),
                    _ if !name.is_empty() => Some(name),
                    _ => Some(i.to_string()),
                }
            }
            other => loose_text(other),
        }).collect::<Vec<_>>().join(", ")),
        Value::Object(_) => Some(v.to_string()),
    }
}

fn loose_opt<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(loose_text(&Value::deserialize(d)?))
}

fn loose_string<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(loose_text(&Value::deserialize(d)?).unwrap_or_default())
}

/// A foreign key: the column it references (`"users.id"`), `Some("")`
/// for a key whose target is not named (`true`), none for `false` / `null`.
fn fk_ref<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Bool(true) => Some(String::new()),
        Value::Bool(false) | Value::Null => None,
        Value::String(s) => Some(s.trim().to_string()),
        Value::Object(m) => {
            let part = |k: &str| m.get(k).and_then(loose_text).filter(|s| !s.trim().is_empty());
            match (part("table").or_else(|| part("entity")), part("column").or_else(|| part("field"))) {
                (Some(t), Some(c)) => Some(format!("{t}.{c}")),
                (Some(t), None) => Some(t),
                _ => part("references").or(Some(String::new())),
            }
        }
        other => loose_text(&other),
    })
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Member {
    #[serde(deserialize_with = "loose_string")]
    pub name: String,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none", deserialize_with = "loose_opt")]
    pub ty: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "loose_opt")]
    pub params: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "loose_opt")]
    pub returns: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "loose_opt")]
    pub visibility: Option<String>,
    #[serde(rename = "static", skip_serializing_if = "is_false", deserialize_with = "loose_bool")]
    pub is_static: bool,
    #[serde(rename = "abstract", skip_serializing_if = "is_false", deserialize_with = "loose_bool")]
    pub is_abstract: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Column {
    #[serde(deserialize_with = "loose_string")]
    pub name: String,
    #[serde(rename = "type", deserialize_with = "loose_string")]
    pub ty: String,
    #[serde(skip_serializing_if = "is_false", deserialize_with = "loose_bool")]
    pub pk: bool,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "fk_ref")]
    pub fk: Option<String>,
    #[serde(skip_serializing_if = "is_false", deserialize_with = "loose_bool")]
    pub nullable: bool,
    #[serde(skip_serializing_if = "is_false", deserialize_with = "loose_bool")]
    pub unique: bool,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "loose_opt")]
    pub default: Option<String>,
}

/// hw-schematic: one pin of a part.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Pin {
    pub name: String,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub number: Tri<String>,
    pub dir: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub net: Option<String>,
}

/// fpga-block: one port or bus interface of a block (`out` = master).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Port {
    pub name: String,
    pub dir: String,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub width: Tri<NumOrStr>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub iface: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reset: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Size {
    pub w: f32,
    pub h: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Pos {
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NodeData {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub technology: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub responsibilities: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stereotype: Option<String>,
    #[serde(rename = "abstract", skip_serializing_if = "Option::is_none")]
    pub is_abstract: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attributes: Option<Vec<Member>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub methods: Option<Vec<Member>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub values: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub columns: Option<Vec<Column>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elements: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirements: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub security: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub standards: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<Vec<String>>,
    /// Frames: ids of the nodes drawn inside.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contains: Option<Vec<String>>,
    /// Frames: drawn size; fitted around the members when missing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<Size>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub service: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exposure: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sku: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tech: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ml_role: Option<String>,
    /// nn-architecture: layer type ("Conv2d", "Dense").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub params: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub out_shape: Tri<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub param_count: Tri<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub part: Option<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub part_number: Tri<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub package: Tri<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pins: Option<Vec<Pin>>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub voltage: Tri<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ip_type: Option<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub vendor_ip: Tri<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ports: Option<Vec<Port>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock_domain: Option<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub frequency: Tri<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl NodeData {
    pub fn is_empty(&self) -> bool {
        *self == NodeData::default()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct EdgeData {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub technology: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_cardinality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_cardinality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guard: Option<String>,
    /// Sequence diagrams: 1-based position of the message.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order: Option<Num>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fragment: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub net: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bus: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_pin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_pin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub voltage: Tri<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub iface: Option<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub width: Tri<NumOrStr>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub frequency: Tri<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock_domain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cdc: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl EdgeData {
    pub fn is_empty(&self) -> bool {
        *self == EdgeData::default()
    }
}

/// nn-architecture: the model as a whole.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModelInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tech: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub input_shape: Tri<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub output_shape: Tri<String>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub total_params: Tri<Num>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub trainable_params: Tri<Num>,
    #[serde(skip_serializing_if = "Tri::is_absent")]
    pub flops: Tri<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Node {
    pub id: String,
    #[serde(rename = "type")]
    pub node_type: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<Pos>,
    #[serde(skip_serializing_if = "NodeData::is_empty")]
    pub data: NodeData,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
    /// Older Rust files: the frame this node sat in (moved into the frame's
    /// `data.contains` by [`Diagram::migrate`]).
    #[serde(skip)]
    pub legacy_parent: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Edge {
    pub id: String,
    pub source: String,
    pub target: String,
    #[serde(rename = "type")]
    pub edge_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "EdgeData::is_empty")]
    pub data: EdgeData,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Edge {
    pub fn label(&self) -> &str {
        self.label.as_deref().unwrap_or("")
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Diagram {
    #[serde(rename = "$schema", skip_serializing_if = "Option::is_none")]
    pub schema: Option<String>,
    pub version: u32,
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meta: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<ModelInfo>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

impl Default for Diagram {
    fn default() -> Self {
        Self {
            schema: None,
            version: 1,
            kind: "uml-class".into(),
            title: String::new(),
            description: None,
            nodes: vec![],
            edges: vec![],
            meta: None,
            model: None,
            extra: Map::new(),
        }
    }
}

// ---- reading (v1 and the older Rust shape) ---------------------------------

#[derive(Deserialize, Default)]
#[serde(default)]
struct NodeIn {
    id: Value,
    #[serde(rename = "type")]
    node_type: String,
    label: Option<String>,
    description: Option<String>,
    position: Option<Pos>,
    data: Option<NodeData>,
    // older Rust files
    details: Vec<String>,
    parent: Option<String>,
    tech: Option<String>,
    x: Option<f32>,
    y: Option<f32>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

impl<'de> Deserialize<'de> for Node {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let n = NodeIn::deserialize(d)?;
        let id = match n.id {
            Value::String(s) => s,
            Value::Number(v) => v.to_string(),
            _ => String::new(),
        };
        let mut data = n.data.unwrap_or_default();
        let mut description = n.description;
        if !n.details.is_empty() {
            legacy_details(&n.node_type, &n.details, &mut data, &mut description);
        }
        if data.tech.is_none() {
            data.tech = n.tech.filter(|t| !t.trim().is_empty());
        }
        let position = n.position.or(match (n.x, n.y) {
            (Some(x), Some(y)) => Some(Pos { x, y }),
            _ => None,
        });
        Ok(Node {
            label: n.label.unwrap_or_default(),
            id,
            node_type: n.node_type,
            description,
            position,
            data,
            extra: n.extra,
            legacy_parent: n.parent.filter(|p| !p.is_empty()),
        })
    }
}

/// `details` lines of the older format → the v1 fields of the node's type.
fn legacy_details(t: &str, details: &[String], data: &mut NodeData, description: &mut Option<String>) {
    let parts: Vec<Vec<String>> = details.split(|l| l.trim() == "---").map(|c| c.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).collect();
    match t {
        "class" | "interface" => {
            let attrs = parts.first().cloned().unwrap_or_default().join("\n");
            let methods = parts.get(1).cloned().unwrap_or_default().join("\n");
            // a single list of "name()" lines is methods only
            if parts.len() == 1 && attrs.lines().all(|l| l.contains('(')) {
                data.methods = Some(text_to_members(&attrs, true));
            } else {
                data.attributes = Some(text_to_members(&attrs, false)).filter(|v| !v.is_empty());
                data.methods = Some(text_to_members(&methods, true)).filter(|v| !v.is_empty());
            }
        }
        "enum" => data.values = Some(details.iter().filter(|l| l.trim() != "---").map(|s| s.trim().to_string()).collect()),
        "entity" => {
            // "id: uuid PK" or "id uuid PK"
            let text = details.iter().map(|l| l.replacen(':', " ", 1)).collect::<Vec<_>>().join("\n");
            data.columns = Some(text_to_columns(&text));
        }
        _ => {
            let text = details.iter().filter(|l| l.trim() != "---").cloned().collect::<Vec<_>>().join("\n");
            if description.is_none() && !text.trim().is_empty() {
                *description = Some(text);
            }
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct EdgeIn {
    id: Option<Value>,
    source: Option<String>,
    target: Option<String>,
    from: Option<String>,
    to: Option<String>,
    #[serde(rename = "type")]
    edge_type: String,
    label: Option<String>,
    data: Option<EdgeData>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

impl<'de> Deserialize<'de> for Edge {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let e = EdgeIn::deserialize(d)?;
        let id = match e.id {
            Some(Value::String(s)) => s,
            Some(Value::Number(v)) => v.to_string(),
            _ => String::new(),
        };
        Ok(Edge {
            id,
            source: e.source.or(e.from).unwrap_or_default(),
            target: e.target.or(e.to).unwrap_or_default(),
            edge_type: e.edge_type,
            label: e.label.filter(|l| !l.is_empty()),
            data: e.data.unwrap_or_default(),
            extra: e.extra,
        })
    }
}

// ---- text forms used by the inspector --------------------------------------

/// "+ name: type" per attribute; "+ name(params): returns" per method.
pub fn members_to_text(ms: &[Member], methods: bool) -> String {
    ms.iter()
        .map(|m| {
            let vis = m.visibility.as_deref().map(|v| format!("{v} ")).unwrap_or_default();
            let st = if m.is_static { "static " } else { "" };
            if methods {
                format!("{vis}{st}{}({}){}", m.name, m.params.as_deref().unwrap_or(""), m.returns.as_deref().map(|r| format!(": {r}")).unwrap_or_default())
            } else {
                format!("{vis}{st}{}{}", m.name, m.ty.as_deref().map(|t| format!(": {t}")).unwrap_or_default())
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn text_to_members(text: &str, methods: bool) -> Vec<Member> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| {
            let (visibility, rest) = match l.chars().next() {
                Some(c @ ('+' | '-' | '#' | '~')) => (Some(c.to_string()), l[1..].trim_start()),
                _ => (None, l),
            };
            let (is_static, rest) = match rest.strip_prefix("static ") {
                Some(r) => (true, r.trim_start()),
                None => (false, rest),
            };
            let as_method = methods || rest.contains('(');
            if as_method && let (Some(open), Some(close)) = (rest.find('('), rest.rfind(')')) && open < close {
                let name = rest[..open].trim().to_string();
                let params = rest[open + 1..close].trim().to_string();
                let returns = rest[close + 1..].trim().trim_start_matches(':').trim().to_string();
                return Member {
                    name,
                    params: (!params.is_empty()).then_some(params),
                    returns: (!returns.is_empty()).then_some(returns),
                    visibility,
                    is_static,
                    ..Default::default()
                };
            }
            let (name, ty) = match rest.split_once(':') {
                Some((n, t)) => (n.trim().to_string(), Some(t.trim().to_string()).filter(|t| !t.is_empty())),
                None => (rest.replace(['(', ')'], "").trim().to_string(), None),
            };
            Member { name, ty, visibility, is_static, ..Default::default() }
        })
        .collect()
}

/// "name type PK FK=table.col NULL UNIQUE DEFAULT=x" per column.
pub fn columns_to_text(cs: &[Column]) -> String {
    cs.iter()
        .map(|c| {
            let mut parts = vec![c.name.clone(), c.ty.clone()];
            if c.pk {
                parts.push("PK".into());
            }
            match c.fk.as_deref() {
                Some("") => parts.push("FK".into()),
                Some(fk) => parts.push(format!("FK={fk}")),
                None => {}
            }
            if c.nullable {
                parts.push("NULL".into());
            }
            if c.unique {
                parts.push("UNIQUE".into());
            }
            if let Some(d) = &c.default {
                parts.push(format!("DEFAULT={d}"));
            }
            parts.join(" ")
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn text_to_columns(text: &str) -> Vec<Column> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|l| {
            let mut it = l.split_whitespace();
            let name = it.next().unwrap_or_default().to_string();
            let ty = it.next().unwrap_or("text").to_string();
            let mut c = Column { name, ty, ..Default::default() };
            for f in it {
                let up = f.to_ascii_uppercase();
                if up == "PK" {
                    c.pk = true;
                } else if up == "NULL" || up == "NULLABLE" {
                    c.nullable = true;
                } else if up == "UNIQUE" {
                    c.unique = true;
                } else if up.starts_with("FK=") {
                    c.fk = Some(f[3..].to_string());
                } else if up == "FK" {
                    c.fk = Some(String::new());
                } else if up.starts_with("DEFAULT=") {
                    c.default = Some(f[8..].to_string());
                }
            }
            c
        })
        .collect()
}

/// Non-empty trimmed lines, or `None`.
pub fn lines_to_list(text: &str) -> Option<Vec<String>> {
    let l: Vec<String> = text.lines().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect();
    (!l.is_empty()).then_some(l)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_older_rust_files_and_writes_v1() {
        let old = r#"{"version":1,"kind":"uml-class","title":"T","nodes":[
            {"id":"z","type":"package","label":"P"},
            {"id":"a","type":"class","label":"Order","details":["id: UUID","---","+total(): Money"],"parent":"z","tech":"postgresql","x":10,"y":20}],
            "edges":[{"from":"a","to":"z","type":"dependency","label":""}]}"#;
        let mut d: Diagram = serde_json::from_str(old).unwrap();
        d.migrate();
        let a = &d.nodes[1];
        assert_eq!(a.position, Some(Pos { x: 10., y: 20. }));
        assert_eq!(a.data.attributes.as_ref().unwrap()[0].ty.as_deref(), Some("UUID"));
        assert_eq!(a.data.methods.as_ref().unwrap()[0].returns.as_deref(), Some("Money"));
        assert_eq!(a.data.tech.as_deref(), Some("postgresql"));
        assert_eq!(d.nodes[0].data.contains.as_deref(), Some(&["a".to_string()][..]));
        assert_eq!((d.edges[0].source.as_str(), d.edges[0].target.as_str()), ("a", "z"));
        assert!(!d.edges[0].id.is_empty(), "edges get ids");
        let text = serde_json::to_string(&d).unwrap();
        assert!(text.contains("\"source\"") && !text.contains("\"from\"") && !text.contains("details"));
    }

    #[test]
    fn unknown_fields_and_nulls_survive_a_round_trip() {
        let src = r#"{"version":1,"kind":"nn-architecture","title":"M","custom":1,
            "nodes":[{"id":"l","type":"layer","label":"fc","data":{"outShape":null,"paramCount":9408,"mine":"x"}}],"edges":[],
            "model":{"totalParams":null}}"#;
        let d: Diagram = serde_json::from_str(src).unwrap();
        let v: Value = serde_json::to_value(&d).unwrap();
        assert_eq!(v["custom"], 1);
        assert_eq!(v["nodes"][0]["data"]["outShape"], Value::Null);
        assert_eq!(v["nodes"][0]["data"]["paramCount"], 9408);
        assert_eq!(v["nodes"][0]["data"]["mine"], "x");
        assert_eq!(v["model"]["totalParams"], Value::Null);
    }
}
