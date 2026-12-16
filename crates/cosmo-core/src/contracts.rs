//! API contracts: the OpenAPI and AsyncAPI files in the workspace's
//! `contracts/` folder (what the Plan's "API" step and the `cosmo-api`
//! skill write), plus an `openapi.*` / `asyncapi.*` / `swagger.*` at the
//! root. Read into what the Project › API Contracts view shows: the
//! operations grouped by tag (HTTP) or channel (events), each with its
//! parameters and the request / response / message schemas as an indented
//! field list, and the shared schemas.
//!
//! Pure reading: YAML or JSON in, a [`Doc`] out. Nothing is validated
//! against the specifications; whatever the file has is shown, and what it
//! lacks is left out.

use anyhow::{Result, anyhow};
use serde::Serialize;
use serde_json::{Map, Value};
use std::path::Path;

/// Largest contract read (a big generated OpenAPI file is a few MB).
const MAX_FILE: u64 = 8 * 1024 * 1024;
/// Schema nesting shown under one field (deeper levels are cut).
const MAX_DEPTH: usize = 5;
/// Lines of one schema (a huge schema stays readable).
const MAX_LINES: usize = 400;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Spec {
    OpenApi,
    AsyncApi,
    /// A YAML / JSON file in `contracts/` that names neither.
    Other,
}

/// A contract file, by its path relative to the workspace (`/`-separated).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ContractFile {
    pub rel: String,
    pub name: String,
    pub spec: Spec,
}

fn is_contract_ext(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".yaml") || n.ends_with(".yml") || n.ends_with(".json")
}

/// What a file's first lines say it is.
fn sniff(path: &Path) -> Spec {
    use std::io::Read;
    let mut head = [0u8; 4096];
    let n = std::fs::File::open(path).and_then(|mut f| f.read(&mut head)).unwrap_or(0);
    let text = String::from_utf8_lossy(&head[..n]).to_ascii_lowercase();
    if text.contains("asyncapi") {
        Spec::AsyncApi
    } else if text.contains("openapi") || text.contains("swagger") {
        Spec::OpenApi
    } else {
        Spec::Other
    }
}

/// The contracts of a workspace: `contracts/` (and one folder level below
/// it), then the root's own `openapi.*` / `asyncapi.*` / `swagger.*`.
pub fn list(root: &Path) -> Vec<ContractFile> {
    let mut out = vec![];
    let dir = root.join("contracts");
    let mut push = |rel: String, path: &Path| {
        let name = rel.rsplit('/').next().unwrap_or(&rel).to_string();
        out.push(ContractFile { spec: sniff(path), name, rel });
    };
    let mut entries: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries.into_iter().take(200) {
        let name = e.file_name().to_string_lossy().to_string();
        let path = e.path();
        if path.is_file() && is_contract_ext(&name) {
            push(format!("contracts/{name}"), &path);
        } else if path.is_dir() && !name.starts_with('.') {
            let mut sub: Vec<_> = std::fs::read_dir(&path).into_iter().flatten().flatten().collect();
            sub.sort_by_key(|e| e.file_name());
            for s in sub.into_iter().take(200) {
                let sname = s.file_name().to_string_lossy().to_string();
                if s.path().is_file() && is_contract_ext(&sname) {
                    push(format!("contracts/{name}/{sname}"), &s.path());
                }
            }
        }
    }
    let mut top: Vec<_> = std::fs::read_dir(root).into_iter().flatten().flatten().collect();
    top.sort_by_key(|e| e.file_name());
    for e in top {
        let name = e.file_name().to_string_lossy().to_string();
        let lower = name.to_ascii_lowercase();
        if e.path().is_file() && is_contract_ext(&name) && ["openapi", "asyncapi", "swagger"].iter().any(|p| lower.starts_with(p)) {
            push(name.clone(), &e.path());
        }
    }
    out
}

/// One row of a schema's field list.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Line {
    pub depth: usize,
    pub name: String,
    pub ty: String,
    pub required: bool,
    pub note: String,
}

/// A schema under a title (a media type, a message name).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Body {
    pub title: String,
    pub lines: Vec<Line>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Param {
    pub name: String,
    pub location: String,
    pub required: bool,
    pub ty: String,
    pub description: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Response {
    pub status: String,
    pub description: String,
    pub bodies: Vec<Body>,
}

/// An HTTP operation, or an AsyncAPI operation on a channel (`method` is
/// then SEND / RECEIVE, or PUBLISH / SUBSCRIBE for AsyncAPI 2).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Op {
    pub method: String,
    pub path: String,
    pub id: String,
    pub summary: String,
    pub description: String,
    pub deprecated: bool,
    pub params: Vec<Param>,
    pub request: Vec<Body>,
    pub responses: Vec<Response>,
    pub messages: Vec<Body>,
    /// `x-cosmo-requirements`: the requirement ids the operation serves.
    pub requirements: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Section {
    pub title: String,
    pub description: String,
    pub ops: Vec<Op>,
}

/// A contract as the view shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Doc {
    pub spec: Spec,
    /// "OpenAPI 3.1.0", "AsyncAPI 3.0.0".
    pub spec_version: String,
    pub title: String,
    pub version: String,
    pub description: String,
    pub servers: Vec<String>,
    pub sections: Vec<Section>,
    /// Shared schemas (OpenAPI `components.schemas`) or messages (AsyncAPI).
    pub schemas: Vec<Body>,
    pub op_count: usize,
    /// Lines that were not valid YAML and were read after a repair.
    pub repaired: Vec<usize>,
}

/// Read a contract file (YAML or JSON).
pub fn read(path: &Path) -> Result<(String, Doc)> {
    if std::fs::metadata(path)?.len() > MAX_FILE {
        return Err(anyhow!("{} is too large to show", path.display()));
    }
    let text = std::fs::read_to_string(path)?;
    let doc = parse(&text)?;
    Ok((text, doc))
}

/// YAML (or JSON, which is YAML) → JSON values. Keys that are numbers in
/// YAML (`200:` under `responses`) become text.
pub fn to_json(text: &str) -> Result<Value> {
    Ok(to_json_repaired(text)?.0)
}

/// [`to_json`], repairing the slip agents make most: free text with `{` or
/// `}` in an inline mapping (`{ type: string, description: GET /a/{id} }`).
/// The line number of each repair comes back (the view says the file needs
/// fixing).
fn to_json_repaired(text: &str) -> Result<(Value, Vec<usize>)> {
    let text = text.trim_start_matches('\u{feff}');
    let mut owned: Option<String> = None;
    let mut fixed = vec![];
    loop {
        let cur = owned.as_deref().unwrap_or(text);
        match serde_yaml::from_str::<serde_yaml::Value>(cur) {
            Ok(y) => return Ok((yaml_to_json(y), fixed)),
            Err(e) => {
                let original = anyhow!("not valid YAML: {e}");
                let Some(line) = e.location().map(|l| l.line()) else { return Err(original) };
                let mut lines: Vec<String> = cur.lines().map(str::to_string).collect();
                let Some(repaired) = lines.get(line.wrapping_sub(1)).and_then(|l| quote_inline_text(l)) else { return Err(original) };
                if fixed.len() >= 50 || fixed.contains(&line) {
                    return Err(original);
                }
                lines[line - 1] = repaired;
                fixed.push(line);
                owned = Some(lines.join("\n"));
            }
        }
    }
}

/// `{ a: x, description: text {with} braces }` → the text quoted.
fn quote_inline_text(line: &str) -> Option<String> {
    let open = line.find('{')?;
    let close = line.rfind('}').filter(|&c| c > open)?;
    let key = ["description: ", "summary: ", "title: ", "example: "].iter().filter_map(|k| line[open..close].find(k).map(|i| open + i + k.len())).min()?;
    let value = line[key..close].trim_end();
    if value.starts_with('\'') || value.starts_with('"') {
        return None;
    }
    Some(format!("{}'{}' {}", &line[..key], value.replace('\'', "''"), &line[close..]))
}

fn yaml_to_json(y: serde_yaml::Value) -> Value {
    use serde_yaml::Value as Y;
    match y {
        Y::Null => Value::Null,
        Y::Bool(b) => Value::Bool(b),
        Y::Number(n) => {
            if let Some(i) = n.as_i64() {
                Value::from(i)
            } else if let Some(u) = n.as_u64() {
                Value::from(u)
            } else {
                n.as_f64().map(Value::from).unwrap_or(Value::Null)
            }
        }
        Y::String(s) => Value::String(s),
        Y::Sequence(s) => Value::Array(s.into_iter().map(yaml_to_json).collect()),
        Y::Mapping(m) => {
            let mut out = Map::new();
            for (k, v) in m {
                let key = match k {
                    Y::String(s) => s,
                    Y::Number(n) => n.to_string(),
                    Y::Bool(b) => b.to_string(),
                    other => serde_yaml::to_string(&other).unwrap_or_default().trim().to_string(),
                };
                out.insert(key, yaml_to_json(v));
            }
            Value::Object(out)
        }
        Y::Tagged(t) => yaml_to_json(t.value),
    }
}

pub fn parse(text: &str) -> Result<Doc> {
    let (root, repaired) = to_json_repaired(text)?;
    if !root.is_object() {
        return Err(anyhow!("not an API contract (no top-level mapping)"));
    }
    let mut doc = if let Some(v) = root.get("asyncapi") {
        asyncapi(&root, &scalar(v))
    } else if let Some(v) = root.get("openapi").or_else(|| root.get("swagger")) {
        openapi(&root, &scalar(v))
    } else {
        return Err(anyhow!("neither an OpenAPI nor an AsyncAPI document"));
    };
    doc.repaired = repaired;
    Ok(doc)
}

fn scalar(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn text_of(v: Option<&Value>) -> String {
    v.map(scalar).unwrap_or_default().trim().to_string()
}

fn strings(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a.iter().map(scalar).filter(|s| !s.is_empty()).collect(),
        Some(Value::String(s)) => vec![s.clone()],
        _ => vec![],
    }
}

/// A local `$ref` (`#/components/schemas/Order`) in the document.
fn deref<'a>(root: &'a Value, v: &'a Value) -> &'a Value {
    let mut cur = v;
    for _ in 0..16 {
        let Some(r) = cur.get("$ref").and_then(Value::as_str) else { return cur };
        match r.strip_prefix('#').and_then(|p| root.pointer(p)) {
            Some(next) => cur = next,
            None => return cur,
        }
    }
    cur
}

fn ref_name(v: &Value) -> Option<String> {
    v.get("$ref").and_then(Value::as_str).map(|r| r.rsplit('/').next().unwrap_or(r).to_string())
}

/// A short type: `string (uuid)`, `Order`, `Order[]`, `oneOf`.
fn type_text(v: &Value) -> String {
    if let Some(name) = ref_name(v) {
        return name;
    }
    for k in ["oneOf", "anyOf", "allOf"] {
        if let Some(Value::Array(alts)) = v.get(k) {
            let names: Vec<String> = alts.iter().map(type_text).collect();
            return if k == "allOf" { names.join(" & ") } else { names.join(" | ") };
        }
    }
    let ty = match v.get("type") {
        Some(Value::Array(ts)) => ts.iter().map(scalar).collect::<Vec<_>>().join(" | "),
        Some(t) => scalar(t),
        None if v.get("properties").is_some() => "object".into(),
        None if v.get("items").is_some() => "array".into(),
        None => String::new(),
    };
    if ty == "array" {
        let item = v.get("items").map(type_text).unwrap_or_default();
        return if item.is_empty() { "array".into() } else { format!("{item}[]") };
    }
    match v.get("format").map(scalar) {
        Some(f) if !f.is_empty() => format!("{ty} ({f})"),
        _ => ty,
    }
}

/// What a field's line says besides its type: the description, its values.
fn note_of(v: &Value) -> String {
    let mut parts = vec![];
    let d = text_of(v.get("description")).lines().next().unwrap_or_default().to_string();
    if !d.is_empty() {
        parts.push(d);
    }
    if let Some(Value::Array(e)) = v.get("enum") {
        parts.push(e.iter().map(scalar).collect::<Vec<_>>().join(" | "));
    }
    if let Some(p) = v.get("pattern") {
        parts.push(format!("pattern {}", scalar(p)));
    }
    if let Some(x) = v.get("example") {
        parts.push(format!("e.g. {}", scalar(x)));
    }
    parts.join(" · ")
}

/// The fields of a schema, indented by depth. A `$ref` is followed once per
/// branch (a schema that holds itself stops at its name).
fn schema_lines(root: &Value, v: &Value, depth: usize, chain: &mut Vec<String>, out: &mut Vec<Line>) {
    if depth > MAX_DEPTH || out.len() >= MAX_LINES {
        return;
    }
    let name = ref_name(v);
    if let Some(n) = &name {
        if chain.contains(n) {
            return;
        }
        chain.push(n.clone());
    }
    let s = deref(root, v);
    if let Some(Value::Array(parts)) = s.get("allOf") {
        for p in parts {
            schema_lines(root, p, depth, chain, out);
        }
    }
    for k in ["oneOf", "anyOf"] {
        if let Some(Value::Array(alts)) = s.get(k) {
            for a in alts {
                if out.len() >= MAX_LINES {
                    break;
                }
                let ty = type_text(a);
                out.push(Line { depth, name: format!("({k})"), ty, required: false, note: note_of(deref(root, a)) });
                schema_lines(root, a, depth + 1, chain, out);
            }
        }
    }
    if let Some(Value::Object(props)) = s.get("properties") {
        let required = strings(s.get("required"));
        for (field, p) in props {
            if out.len() >= MAX_LINES {
                break;
            }
            out.push(Line { depth, name: field.clone(), ty: type_text(p), required: required.contains(field), note: note_of(deref(root, p)) });
            schema_lines(root, p, depth + 1, chain, out);
        }
    }
    if let Some(items) = s.get("items") {
        let inner = deref(root, items);
        if inner.get("properties").is_some() || inner.get("allOf").is_some() || inner.get("oneOf").is_some() || inner.get("anyOf").is_some() {
            schema_lines(root, items, depth, chain, out);
        }
    }
    if name.is_some() {
        chain.pop();
    }
}

fn body(root: &Value, title: String, schema: &Value) -> Body {
    let mut lines = vec![];
    let ty = type_text(schema);
    schema_lines(root, schema, 0, &mut vec![], &mut lines);
    if lines.is_empty() && !ty.is_empty() {
        lines.push(Line { depth: 0, name: String::new(), ty, required: false, note: note_of(deref(root, schema)) });
    }
    let title = match ref_name(schema) {
        Some(n) if !title.is_empty() => format!("{title} · {n}"),
        Some(n) => n,
        None => title,
    };
    Body { title, lines }
}

/// `content` of an OpenAPI request or response: one body per media type.
fn content_bodies(root: &Value, v: &Value) -> Vec<Body> {
    let Some(Value::Object(content)) = v.get("content") else { return vec![] };
    content.iter().filter_map(|(media, m)| m.get("schema").map(|s| body(root, media.clone(), s))).collect()
}

const METHODS: &[&str] = &["get", "put", "post", "delete", "options", "head", "patch", "trace"];

fn openapi(root: &Value, version: &str) -> Doc {
    let info = root.get("info").cloned().unwrap_or(Value::Null);
    let mut servers: Vec<String> = root
        .get("servers")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .map(|s| {
                    let url = text_of(s.get("url"));
                    let d = text_of(s.get("description"));
                    if d.is_empty() { url } else { format!("{url} — {d}") }
                })
                .collect()
        })
        .unwrap_or_default();
    if servers.is_empty() && root.get("host").is_some() {
        servers.push(format!("{}{}", text_of(root.get("host")), text_of(root.get("basePath"))));
    }
    // Sections in the order of the top-level `tags`, then as they come.
    let mut sections: Vec<Section> = root
        .get("tags")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(|t| Section { title: text_of(t.get("name")), description: text_of(t.get("description")), ops: vec![] }).filter(|s| !s.title.is_empty()).collect())
        .unwrap_or_default();
    let mut count = 0;
    if let Some(Value::Object(paths)) = root.get("paths") {
        for (path, item) in paths {
            let item = deref(root, item);
            let shared: Vec<&Value> = item.get("parameters").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
            for m in METHODS {
                let Some(op) = item.get(*m) else { continue };
                count += 1;
                let mut params = vec![];
                let mut request = vec![];
                let own: Vec<&Value> = op.get("parameters").and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default();
                for p in shared.iter().chain(own.iter()) {
                    let p = deref(root, p);
                    let location = text_of(p.get("in"));
                    if location == "body" {
                        // Swagger 2: the body is a parameter.
                        if let Some(s) = p.get("schema") {
                            request.push(body(root, "body".into(), s));
                        }
                        continue;
                    }
                    let name = text_of(p.get("name"));
                    let ty = p.get("schema").map(type_text).unwrap_or_else(|| text_of(p.get("type")));
                    // An operation's parameter replaces the path's one of the same name.
                    params.retain(|x: &Param| !(x.name == name && x.location == location));
                    params.push(Param { name, required: p.get("required").and_then(Value::as_bool).unwrap_or(location == "path"), ty, description: text_of(p.get("description")), location });
                }
                if let Some(rb) = op.get("requestBody") {
                    request.extend(content_bodies(root, deref(root, rb)));
                }
                let responses = match op.get("responses") {
                    Some(Value::Object(rs)) => rs
                        .iter()
                        .map(|(status, r)| {
                            let r = deref(root, r);
                            let mut bodies = content_bodies(root, r);
                            if let Some(s) = r.get("schema") {
                                bodies.push(body(root, String::new(), s));
                            }
                            Response { status: status.clone(), description: text_of(r.get("description")), bodies }
                        })
                        .collect(),
                    _ => vec![],
                };
                let tags = strings(op.get("tags"));
                let group = tags.first().cloned().unwrap_or_else(|| {
                    let seg = path.trim_start_matches('/').split('/').next().unwrap_or("");
                    format!("/{seg}")
                });
                let o = Op {
                    method: m.to_ascii_uppercase(),
                    path: path.clone(),
                    id: text_of(op.get("operationId")),
                    summary: text_of(op.get("summary")),
                    description: text_of(op.get("description")),
                    deprecated: op.get("deprecated").and_then(Value::as_bool).unwrap_or(false),
                    params,
                    request,
                    responses,
                    messages: vec![],
                    requirements: strings(op.get("x-cosmo-requirements")),
                };
                match sections.iter_mut().find(|s| s.title == group) {
                    Some(s) => s.ops.push(o),
                    None => sections.push(Section { title: group, description: String::new(), ops: vec![o] }),
                }
            }
        }
    }
    sections.retain(|s| !s.ops.is_empty());
    let schemas = root
        .pointer("/components/schemas")
        .or_else(|| root.get("definitions"))
        .and_then(Value::as_object)
        .map(|m| m.iter().map(|(name, s)| body(root, name.clone(), s)).collect())
        .unwrap_or_default();
    let spec_name = if root.get("swagger").is_some() { "Swagger" } else { "OpenAPI" };
    Doc {
        spec: Spec::OpenApi,
        spec_version: format!("{spec_name} {version}"),
        title: text_of(info.get("title")),
        version: text_of(info.get("version")),
        description: text_of(info.get("description")).or_if_empty(text_of(info.get("summary"))),
        servers,
        sections,
        schemas,
        op_count: count,
        repaired: vec![],
    }
}

trait OrIfEmpty {
    fn or_if_empty(self, other: String) -> String;
}

impl OrIfEmpty for String {
    fn or_if_empty(self, other: String) -> String {
        if self.is_empty() { other } else { self }
    }
}

/// An AsyncAPI message as a body: its name, content type and payload.
fn message(root: &Value, key: &str, m: &Value) -> Body {
    let name = ref_name(m).unwrap_or_else(|| key.to_string());
    let msg = deref(root, m);
    let title = [text_of(msg.get("name")).or_if_empty(name), text_of(msg.get("contentType"))].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
    let mut b = match msg.get("payload") {
        // AsyncAPI 3 may wrap the schema: { schemaFormat, schema }.
        Some(p) => body(root, String::new(), p.get("schema").filter(|_| p.get("schemaFormat").is_some()).unwrap_or(p)),
        None => Body::default(),
    };
    b.title = title;
    let summary = text_of(msg.get("summary")).or_if_empty(text_of(msg.get("title")));
    if !summary.is_empty() {
        b.lines.insert(0, Line { depth: 0, name: String::new(), ty: String::new(), required: false, note: summary });
    }
    b
}

/// The messages a channel or an operation names (a map in v3, `oneOf` in v2).
fn messages_of(root: &Value, v: &Value) -> Vec<Body> {
    match v {
        Value::Object(m) if m.contains_key("$ref") => {
            let target = deref(root, v);
            if target.get("payload").is_some() || target.get("name").is_some() {
                vec![message(root, "", v)]
            } else {
                messages_of(root, target)
            }
        }
        Value::Object(m) if m.contains_key("oneOf") => messages_of(root, &m["oneOf"]),
        Value::Object(m) if m.contains_key("payload") => vec![message(root, "", v)],
        Value::Object(m) => m.iter().map(|(k, x)| message(root, k, x)).collect(),
        Value::Array(a) => a.iter().map(|x| message(root, "", x)).collect(),
        _ => vec![],
    }
}

fn asyncapi(root: &Value, version: &str) -> Doc {
    let info = root.get("info").cloned().unwrap_or(Value::Null);
    let servers = match root.get("servers") {
        Some(Value::Object(m)) => m
            .iter()
            .map(|(name, s)| {
                let host = text_of(s.get("host")).or_if_empty(text_of(s.get("url")));
                let proto = text_of(s.get("protocol"));
                let path = text_of(s.get("pathname"));
                format!("{name}: {}{host}{path}", if proto.is_empty() { String::new() } else { format!("{proto}://") })
            })
            .collect(),
        _ => vec![],
    };
    let channels: Vec<(String, &Value)> = root.get("channels").and_then(Value::as_object).map(|m| m.iter().map(|(k, v)| (k.clone(), v)).collect()).unwrap_or_default();
    let mut sections: Vec<Section> = vec![];
    let mut count = 0;
    let v3 = !version.starts_with('2');
    for (key, ch) in &channels {
        let ch = deref(root, ch);
        // v3: the address is a field (the key is an id); v2: the key is the address.
        let address = if v3 { text_of(ch.get("address")).or_if_empty(key.clone()) } else { key.clone() };
        let mut s = Section { title: address.clone(), description: text_of(ch.get("description")).or_if_empty(text_of(ch.get("summary"))), ops: vec![] };
        if !v3 {
            for action in ["publish", "subscribe"] {
                let Some(op) = ch.get(action) else { continue };
                count += 1;
                s.ops.push(Op {
                    method: action.to_ascii_uppercase(),
                    path: address.clone(),
                    id: text_of(op.get("operationId")),
                    summary: text_of(op.get("summary")),
                    description: text_of(op.get("description")),
                    messages: op.get("message").map(|m| messages_of(root, m)).unwrap_or_default(),
                    requirements: strings(op.get("x-cosmo-requirements")),
                    ..Default::default()
                });
            }
        }
        sections.push(s);
    }
    if v3 && let Some(Value::Object(ops)) = root.get("operations") {
        for (id, op) in ops {
            count += 1;
            let op = deref(root, op);
            let channel = op.get("channel").cloned().unwrap_or(Value::Null);
            let target = deref(root, &channel);
            let address = text_of(target.get("address")).or_if_empty(ref_name(&channel).unwrap_or_default());
            let mut messages = op.get("messages").map(|m| messages_of(root, m)).unwrap_or_default();
            if messages.is_empty() {
                messages = target.get("messages").map(|m| messages_of(root, m)).unwrap_or_default();
            }
            let o = Op {
                method: text_of(op.get("action")).to_ascii_uppercase(),
                path: address.clone(),
                id: id.clone(),
                summary: text_of(op.get("summary")).or_if_empty(text_of(op.get("title"))),
                description: text_of(op.get("description")),
                messages,
                requirements: strings(op.get("x-cosmo-requirements")),
                ..Default::default()
            };
            match sections.iter_mut().find(|s| s.title == address) {
                Some(s) => s.ops.push(o),
                None => sections.push(Section { title: address, description: String::new(), ops: vec![o] }),
            }
        }
    }
    if v3 {
        // A channel no operation uses still shows what flows on it.
        for (key, ch) in &channels {
            let ch = deref(root, ch);
            let address = text_of(ch.get("address")).or_if_empty(key.clone());
            if let Some(s) = sections.iter_mut().find(|s| s.title == address && s.ops.is_empty()) {
                let messages = ch.get("messages").map(|m| messages_of(root, m)).unwrap_or_default();
                if !messages.is_empty() {
                    s.ops.push(Op { method: "CHANNEL".into(), path: address.clone(), messages, ..Default::default() });
                }
            }
        }
    }
    sections.retain(|s| !s.ops.is_empty());
    let schemas = root
        .pointer("/components/messages")
        .and_then(Value::as_object)
        .map(|m| m.iter().map(|(k, x)| message(root, k, x)).collect::<Vec<_>>())
        .filter(|v: &Vec<Body>| !v.is_empty())
        .or_else(|| root.pointer("/components/schemas").and_then(Value::as_object).map(|m| m.iter().map(|(name, s)| body(root, name.clone(), s)).collect()))
        .unwrap_or_default();
    Doc {
        spec: Spec::AsyncApi,
        spec_version: format!("AsyncAPI {version}"),
        title: text_of(info.get("title")),
        version: text_of(info.get("version")),
        description: text_of(info.get("description")),
        servers,
        sections,
        schemas,
        op_count: count,
        repaired: vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closing_brace_before_the_opening_one_is_not_repaired() {
        assert_eq!(quote_inline_text("x: } description: y {"), None);
        assert_eq!(
            quote_inline_text("  schema: { type: string, description: a {b} c }").as_deref(),
            Some("  schema: { type: string, description: 'a {b} c' }")
        );
        assert!(to_json("x: } description: y {\n").is_err());
    }

    const OPENAPI: &str = r#"openapi: 3.1.0
info:
  title: Shop API
  version: 1.2.0
  description: Orders and items.
servers:
  - url: https://api.example.com/v1
    description: production
tags:
  - name: Orders
    description: Order lifecycle
paths:
  /orders/{orderId}:
    parameters:
      - name: orderId
        in: path
        schema: { type: string, format: uuid }
    get:
      tags: [Orders]
      operationId: getOrder
      summary: Read an order
      x-cosmo-requirements: [R-001]
      parameters:
        - $ref: '#/components/parameters/Tenant'
      responses:
        200:
          description: The order
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Order' }
        '404':
          $ref: '#/components/responses/NotFound'
  /health:
    get:
      summary: Liveness
      responses:
        '204': { description: Alive }
components:
  parameters:
    Tenant: { name: X-Tenant, in: header, required: true, schema: { type: string } }
  responses:
    NotFound:
      description: Not found
      content:
        application/problem+json:
          schema: { type: object, properties: { title: { type: string } } }
  schemas:
    Order:
      type: object
      required: [id, lines]
      properties:
        id: { type: string, format: uuid }
        status: { type: string, enum: [open, paid] }
        lines:
          type: array
          items: { $ref: '#/components/schemas/Line' }
        parent: { $ref: '#/components/schemas/Order' }
    Line:
      type: object
      properties:
        sku: { type: string, description: Stock keeping unit }
        qty: { type: integer }
"#;

    #[test]
    fn openapi_operations_are_grouped_with_their_schemas() {
        let d = parse(OPENAPI).unwrap();
        assert_eq!(d.spec, Spec::OpenApi);
        assert_eq!((d.title.as_str(), d.version.as_str(), d.spec_version.as_str()), ("Shop API", "1.2.0", "OpenAPI 3.1.0"));
        assert_eq!(d.servers, vec!["https://api.example.com/v1 — production"]);
        assert_eq!(d.op_count, 2);
        assert_eq!(d.sections.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), vec!["Orders", "/health"], "by tag, else by the path's first part");
        let get = &d.sections[0].ops[0];
        assert_eq!((get.method.as_str(), get.path.as_str(), get.id.as_str()), ("GET", "/orders/{orderId}", "getOrder"));
        assert_eq!(get.requirements, vec!["R-001"]);
        assert_eq!(get.params.iter().map(|p| (p.name.as_str(), p.location.as_str(), p.required, p.ty.as_str())).collect::<Vec<_>>(), vec![("orderId", "path", true, "string (uuid)"), ("X-Tenant", "header", true, "string")]);
        let ok = &get.responses[0];
        assert_eq!(ok.status, "200", "a number key reads as text");
        assert_eq!(ok.bodies[0].title, "application/json · Order");
        let fields: Vec<(usize, &str, &str, bool)> = ok.bodies[0].lines.iter().map(|l| (l.depth, l.name.as_str(), l.ty.as_str(), l.required)).collect();
        assert_eq!(fields, vec![(0, "id", "string (uuid)", true), (0, "status", "string", false), (0, "lines", "Line[]", true), (1, "sku", "string", false), (1, "qty", "integer", false), (0, "parent", "Order", false)], "a schema that holds itself stops at its name");
        assert_eq!(ok.bodies[0].lines[1].note, "open | paid");
        assert_eq!(get.responses[1].description, "Not found", "a response $ref is followed");
        assert_eq!(d.schemas.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), vec!["Order", "Line"]);
    }

    const ASYNCAPI: &str = r#"asyncapi: 3.0.0
info: { title: Events, version: 0.1.0 }
servers:
  bus: { host: 'broker:5672', protocol: amqp }
channels:
  orderPlaced:
    address: orders.placed
    messages:
      OrderPlaced: { $ref: '#/components/messages/OrderPlaced' }
  audit:
    address: audit.changed
    messages:
      Changed: { payload: { type: object, properties: { id: { type: string } } } }
operations:
  publishOrderPlaced:
    action: send
    channel: { $ref: '#/channels/orderPlaced' }
    summary: An order was placed
    x-cosmo-requirements: [R-007]
components:
  messages:
    OrderPlaced:
      name: OrderPlaced
      contentType: application/json
      payload:
        type: object
        required: [order_id]
        properties:
          order_id: { type: string }
"#;

    #[test]
    fn asyncapi_operations_sit_under_their_channels() {
        let d = parse(ASYNCAPI).unwrap();
        assert_eq!(d.spec, Spec::AsyncApi);
        assert_eq!(d.servers, vec!["bus: amqp://broker:5672"]);
        assert_eq!(d.sections.len(), 2);
        let op = &d.sections[0].ops[0];
        assert_eq!((d.sections[0].title.as_str(), op.method.as_str(), op.summary.as_str()), ("orders.placed", "SEND", "An order was placed"));
        assert_eq!(op.messages[0].title, "OrderPlaced · application/json");
        assert_eq!(op.messages[0].lines[0].name, "order_id");
        assert!(op.messages[0].lines[0].required);
        assert_eq!(d.sections[1].ops[0].method, "CHANNEL", "a channel without operations still shows its messages");
        assert_eq!(d.schemas[0].title, "OrderPlaced · application/json");
    }

    #[test]
    fn asyncapi_2_publish_and_subscribe() {
        let d = parse("asyncapi: '2.6.0'\ninfo: {title: T, version: '1'}\nchannels:\n  user/signedup:\n    subscribe:\n      summary: A user signed up\n      message:\n        payload: {type: object, properties: {email: {type: string, format: email}}}\n").unwrap();
        let op = &d.sections[0].ops[0];
        assert_eq!((op.method.as_str(), op.path.as_str()), ("SUBSCRIBE", "user/signedup"));
        assert_eq!(op.messages[0].lines[0].ty, "string (email)");
    }

    #[test]
    fn braces_in_inline_text_are_repaired() {
        let y = "asyncapi: 3.0.0\ninfo: {title: T, version: '1'}\nchannels:\n  c:\n    address: a\n    messages:\n      M:\n        payload:\n          type: object\n          properties:\n            report: { type: boolean, description: Download through `GET /imports/{id}/errors` }\n";
        let d = parse(y).unwrap();
        assert_eq!(d.repaired, vec![11]);
        assert_eq!(d.sections[0].ops[0].messages[0].lines[0].note, "Download through `GET /imports/{id}/errors`");
    }

    #[test]
    fn the_workspaces_contracts_are_listed() {
        let dir = std::env::temp_dir().join(format!("cosmo-contracts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("contracts/v2")).unwrap();
        std::fs::write(dir.join("contracts/openapi.yaml"), OPENAPI).unwrap();
        std::fs::write(dir.join("contracts/asyncapi.yaml"), ASYNCAPI).unwrap();
        std::fs::write(dir.join("contracts/v2/api.json"), r#"{"swagger":"2.0","info":{"title":"Old"},"paths":{}}"#).unwrap();
        std::fs::write(dir.join("contracts/notes.md"), "not a contract").unwrap();
        std::fs::write(dir.join("openapi.json"), r#"{"openapi":"3.0.0","info":{"title":"Root"},"paths":{}}"#).unwrap();
        let l = list(&dir);
        assert_eq!(
            l.iter().map(|c| (c.rel.as_str(), c.spec)).collect::<Vec<_>>(),
            vec![("contracts/asyncapi.yaml", Spec::AsyncApi), ("contracts/openapi.yaml", Spec::OpenApi), ("contracts/v2/api.json", Spec::OpenApi), ("openapi.json", Spec::OpenApi)]
        );
        let (_, doc) = read(&dir.join("contracts/v2/api.json")).unwrap();
        assert_eq!(doc.spec_version, "Swagger 2.0");
        assert!(parse("just: yaml").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
