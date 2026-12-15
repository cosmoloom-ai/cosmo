//! Diagrams, created only when the user asks: UML, C4, ER, UX flow,
//! microservice, data flow, high-level / cloud, neural network, hardware
//! schematic and FPGA block — the 19 kinds of the Cosmo diagram format v1
//! (`model`) — plus a free canvas the user draws by hand (generic shapes,
//! no notation). Stored as JSON in `.cosmo/diagrams/<name>.json`; the skills'
//! `diagrams/*.cosmo.json` and `ux/*.cosmo.json` files are listed and edited
//! in place too.
//!
//! Pure parts, shared by the app, the exports and the tests: node sizes
//! (`size`), layered and hardware layouts (`layout`), orthogonal edge
//! routing (`route`), the drawing as a display list (`scene`), SVG and
//! Mermaid export, the hardware and model-summary importers (`import`) and
//! the cloud icon packs (`icons`).

// Geometry and importer code: long argument lists and index loops read better here.
#![allow(clippy::type_complexity, clippy::too_many_arguments, clippy::needless_range_loop)]

pub mod hw;
mod icon_aliases;
pub mod icons;
pub mod import;
pub mod layout;
pub mod mermaid;
pub mod model;
pub mod nn;
pub mod route;
pub mod scene;
pub mod sequence;
pub mod size;
pub mod svg;
pub mod text;

pub use model::*;

use crate::store::{Store, write_atomic};
use anyhow::{Result, anyhow};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    UmlUsecase,
    UmlClass,
    UmlSequence,
    UmlState,
    UmlActivity,
    UmlComponent,
    UmlPackage,
    UmlDeployment,
    C4Context,
    C4Container,
    C4Component,
    HighLevel,
    Microservice,
    Erd,
    Dataflow,
    UxFlow,
    NnArchitecture,
    HwSchematic,
    FpgaBlock,
    /// A blank canvas the user designs by hand: plain shapes and arrows.
    Freeform,
}

/// Groups of the New diagram view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Group {
    Architecture,
    UmlStructure,
    UmlBehaviour,
    Data,
    Ml,
    Hardware,
    Ux,
}

impl Group {
    pub const ALL: [Group; 7] = [Group::Architecture, Group::UmlStructure, Group::UmlBehaviour, Group::Data, Group::Ml, Group::Hardware, Group::Ux];
    pub fn key(self) -> &'static str {
        match self {
            Group::Architecture => "dgroup.architecture",
            Group::UmlStructure => "dgroup.uml_structure",
            Group::UmlBehaviour => "dgroup.uml_behaviour",
            Group::Data => "dgroup.data",
            Group::Ml => "dgroup.ml",
            Group::Hardware => "dgroup.hardware",
            Group::Ux => "dgroup.ux",
        }
    }
}

impl Kind {
    pub const ALL: [Kind; 20] = [
        Kind::HighLevel,
        Kind::C4Context,
        Kind::C4Container,
        Kind::C4Component,
        Kind::Microservice,
        Kind::Dataflow,
        Kind::UmlClass,
        Kind::UmlPackage,
        Kind::UmlComponent,
        Kind::UmlDeployment,
        Kind::UmlUsecase,
        Kind::UmlSequence,
        Kind::UmlActivity,
        Kind::UmlState,
        Kind::Erd,
        Kind::NnArchitecture,
        Kind::HwSchematic,
        Kind::FpgaBlock,
        Kind::UxFlow,
        Kind::Freeform,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Kind::UmlUsecase => "uml-usecase",
            Kind::UmlClass => "uml-class",
            Kind::UmlSequence => "uml-sequence",
            Kind::UmlState => "uml-state",
            Kind::UmlActivity => "uml-activity",
            Kind::UmlComponent => "uml-component",
            Kind::UmlPackage => "uml-package",
            Kind::UmlDeployment => "uml-deployment",
            Kind::C4Context => "c4-context",
            Kind::C4Container => "c4-container",
            Kind::C4Component => "c4-component",
            Kind::HighLevel => "high-level",
            Kind::Microservice => "microservice",
            Kind::Erd => "erd",
            Kind::Dataflow => "dataflow",
            Kind::UxFlow => "ux-flow",
            Kind::NnArchitecture => "nn-architecture",
            Kind::HwSchematic => "hw-schematic",
            Kind::FpgaBlock => "fpga-block",
            Kind::Freeform => "freeform",
        }
    }

    pub fn from_id(id: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.id() == id)
    }

    /// i18n key of the display name; `<key>.desc` is a one-line description.
    pub fn key(self) -> String {
        format!("dkind.{}", self.id())
    }

    /// A short tag for the header ("C4", "UML", "ER" …).
    pub fn tag(self) -> &'static str {
        match self {
            Kind::C4Context | Kind::C4Container | Kind::C4Component => "C4",
            Kind::Erd => "ER",
            Kind::Dataflow => "DFD",
            Kind::HighLevel => "Cloud",
            Kind::Microservice => "Services",
            Kind::UxFlow => "UX",
            Kind::NnArchitecture => "Model",
            Kind::HwSchematic => "Board",
            Kind::FpgaBlock => "FPGA",
            Kind::Freeform => "Free",
            _ => "UML",
        }
    }

    pub fn group(self) -> Group {
        match self {
            Kind::HighLevel | Kind::C4Context | Kind::C4Container | Kind::C4Component | Kind::Microservice | Kind::Dataflow | Kind::Freeform => Group::Architecture,
            Kind::UmlClass | Kind::UmlPackage | Kind::UmlComponent | Kind::UmlDeployment => Group::UmlStructure,
            Kind::UmlUsecase | Kind::UmlSequence | Kind::UmlActivity | Kind::UmlState => Group::UmlBehaviour,
            Kind::Erd => Group::Data,
            Kind::NnArchitecture => Group::Ml,
            Kind::HwSchematic | Kind::FpgaBlock => Group::Hardware,
            Kind::UxFlow => Group::Ux,
        }
    }

    /// Node and edge types this kind allows (first = default).
    pub fn rules(self) -> (&'static [&'static str], &'static [&'static str]) {
        match self {
            Kind::C4Context => (&["person", "system", "external-system", "note"], &["uses"]),
            Kind::C4Container => (&["container", "person", "database", "queue", "external-system", "note"], &["uses"]),
            Kind::C4Component => (&["component", "database", "queue", "external-system", "container", "note"], &["uses"]),
            Kind::UmlClass => (&["class", "interface", "enum", "package", "note"], &["association", "inheritance", "implementation", "dependency", "aggregation", "composition"]),
            Kind::UmlComponent => (&["component", "interface", "package", "database", "queue", "actor", "note"], &["dependency", "uses", "association"]),
            Kind::UmlState => (&["state", "initial", "choice", "final", "note"], &["transition"]),
            Kind::Erd => (&["entity", "note"], &["relationship"]),
            Kind::UxFlow => (&["screen", "start", "action", "decision", "end", "note"], &["navigate"]),
            Kind::UmlDeployment => (&["node", "artifact", "database", "queue", "external-system", "note"], &["uses", "dependency"]),
            Kind::UmlSequence => (&["participant", "actor", "database", "queue", "external-system", "note"], &["message"]),
            Kind::UmlUsecase => (&["usecase", "actor", "system", "note"], &["association", "include", "extend", "inheritance"]),
            Kind::UmlActivity => (&["action", "initial", "decision", "merge", "fork", "join", "final", "note"], &["flow"]),
            Kind::UmlPackage => (&["package", "class", "interface", "note"], &["import", "merge", "dependency"]),
            Kind::Microservice => (&["service", "client", "api-gateway", "database", "broker", "queue", "external-system", "zone", "note"], &["request", "publish", "subscribe", "uses"]),
            Kind::Dataflow => (&["process", "external-entity", "datastore", "trust-boundary", "note"], &["dataflow"]),
            Kind::HighLevel => (&["service", "zone", "person", "client", "api-gateway", "system", "database", "queue", "external-system", "note"], &["uses", "request", "publish", "dataflow"]),
            Kind::NnArchitecture => (&["layer", "block", "note"], &["forward", "skip", "attention"]),
            Kind::HwSchematic => (&["part", "zone", "note"], &["net"]),
            Kind::FpgaBlock => (&["ip", "zone", "note"], &["signal", "clock", "reset"]),
            Kind::Freeform => (&["box", "rounded", "ellipse", "diamond", "database", "queue", "person", "actor", "client", "zone", "note", "text"], &["arrow", "line", "dashed"]),
        }
    }

    /// Main direction of the layered layout (left to right for wide structures).
    pub fn horizontal(self) -> bool {
        matches!(
            self,
            Kind::Erd | Kind::UmlClass | Kind::UmlComponent | Kind::Microservice | Kind::Dataflow | Kind::UmlPackage | Kind::HwSchematic | Kind::FpgaBlock
        )
    }

    pub fn is_hardware(self) -> bool {
        matches!(self, Kind::HwSchematic | Kind::FpgaBlock)
    }
}

/// Edge types drawn dashed (asynchronous or "weak" relations).
pub const DASHED_EDGES: &[&str] = &["dashed", "dependency", "implementation", "include", "extend", "import", "merge", "publish", "subscribe", "skip", "attention", "clock", "reset"];

/// Keyword shown on an edge of this type.
pub fn stereo(edge_type: &str) -> Option<&'static str> {
    match edge_type {
        "include" => Some("«include»"),
        "extend" => Some("«extend»"),
        "import" => Some("«import»"),
        "merge" => Some("«merge»"),
        "publish" => Some("«publish»"),
        "subscribe" => Some("«subscribe»"),
        _ => None,
    }
}

/// Frames: zones and trust boundaries always; packages, a use case
/// diagram's `system` and a model's `block` when they list members.
pub fn is_container(n: &Node) -> bool {
    match n.node_type.as_str() {
        "zone" | "trust-boundary" => true,
        "package" | "system" | "block" => n.data.contains.as_ref().is_some_and(|c| !c.is_empty()),
        _ => false,
    }
}

impl Diagram {
    pub fn kind(&self) -> Kind {
        Kind::from_id(&self.kind).unwrap_or(Kind::HighLevel)
    }

    pub fn node(&self, id: &str) -> Option<&Node> {
        self.nodes.iter().find(|n| n.id == id)
    }

    pub fn node_mut(&mut self, id: &str) -> Option<&mut Node> {
        self.nodes.iter_mut().find(|n| n.id == id)
    }

    pub fn edge(&self, id: &str) -> Option<&Edge> {
        self.edges.iter().find(|e| e.id == id)
    }

    /// Every node and edge id (new ids must not collide with either).
    pub fn taken_ids(&self) -> HashSet<String> {
        self.nodes.iter().map(|n| n.id.clone()).chain(self.edges.iter().map(|e| e.id.clone())).collect()
    }

    /// Older files: frame membership from `parent`, missing edge ids.
    pub fn migrate(&mut self) {
        let moves: Vec<(String, String)> = self.nodes.iter_mut().filter_map(|n| n.legacy_parent.take().map(|p| (p, n.id.clone()))).collect();
        for (parent, child) in moves {
            if let Some(f) = self.node_mut(&parent) {
                let c = f.data.contains.get_or_insert_with(Vec::new);
                if !c.contains(&child) {
                    c.push(child);
                }
            }
        }
        let mut taken = self.taken_ids();
        for i in 0..self.edges.len() {
            if self.edges[i].id.trim().is_empty() {
                let id = unique_id(&format!("{}-{}", self.edges[i].source, self.edges[i].target), &taken);
                taken.insert(id.clone());
                self.edges[i].id = id;
            }
        }
        self.version = 1;
    }

    /// What is wrong with a file (kept usable in the editor, reported in the inspector).
    pub fn problems(&self) -> Vec<String> {
        let (nodes, edges) = self.kind().rules();
        let ids: HashSet<&str> = self.nodes.iter().map(|n| n.id.as_str()).collect();
        let mut out = vec![];
        if Kind::from_id(&self.kind).is_none() {
            out.push(format!("unknown kind \"{}\"", self.kind));
        }
        for n in &self.nodes {
            if !nodes.contains(&n.node_type.as_str()) {
                out.push(format!("{}: node type \"{}\" is not part of this kind", n.id, n.node_type));
            }
        }
        for e in &self.edges {
            if !ids.contains(e.source.as_str()) || !ids.contains(e.target.as_str()) {
                out.push(format!("{}: an end is missing", e.id));
            } else if !edges.contains(&e.edge_type.as_str()) {
                out.push(format!("{}: edge type \"{}\" is not part of this kind", e.id, e.edge_type));
            }
        }
        if self.kind() == Kind::Dataflow {
            let ty: HashMap<&str, &str> = self.nodes.iter().map(|n| (n.id.as_str(), n.node_type.as_str())).collect();
            for e in &self.edges {
                if ty.get(e.source.as_str()) != Some(&"process") && ty.get(e.target.as_str()) != Some(&"process") {
                    out.push(format!("{}: a data flow must start or end at a process", e.id));
                }
            }
        }
        out
    }

    /// Force an agent's reply into the kind's rules: known types, unique
    /// ids, labels, edges only between existing nodes.
    pub fn normalize(&mut self) {
        let kind = self.kind();
        self.kind = kind.id().into();
        self.version = 1;
        let (node_types, edge_types) = kind.rules();
        let mut seen = HashSet::new();
        for (i, n) in self.nodes.iter_mut().enumerate() {
            if n.id.trim().is_empty() || !seen.insert(n.id.clone()) {
                // `n<i>`, or the next free one: another node may be called that.
                let mut k = i + 1;
                while seen.contains(&format!("n{k}")) {
                    k += 1;
                }
                n.id = format!("n{k}");
                seen.insert(n.id.clone());
            }
            if !node_types.contains(&n.node_type.as_str()) {
                n.node_type = node_types[0].into();
            }
            if n.label.trim().is_empty() && !matches!(n.node_type.as_str(), "initial" | "final" | "fork" | "join" | "merge") {
                n.label = n.id.clone();
            }
        }
        self.migrate();
        let ids: HashSet<String> = self.nodes.iter().map(|n| n.id.clone()).collect();
        for n in self.nodes.iter_mut() {
            let me = n.id.clone();
            if let Some(c) = n.data.contains.as_mut() {
                c.retain(|x| ids.contains(x) && *x != me);
            }
        }
        self.edges.retain(|e| ids.contains(&e.source) && ids.contains(&e.target));
        for e in self.edges.iter_mut() {
            if !edge_types.contains(&e.edge_type.as_str()) {
                e.edge_type = edge_types[0].into();
            }
        }
    }
}

/// A stable id from a name: letters, digits, `_`, `-`; starts with a letter.
pub fn unique_id(base: &str, taken: &HashSet<String>) -> String {
    let mut slug = String::new();
    for ch in base.chars() {
        let ch = match ch {
            'ı' => 'i',
            'ş' => 's',
            'ğ' => 'g',
            'ü' => 'u',
            'ö' => 'o',
            'ç' => 'c',
            'İ' => 'I',
            'Ş' => 'S',
            'Ğ' => 'G',
            'Ü' => 'U',
            'Ö' => 'O',
            'Ç' => 'C',
            c => c,
        };
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            slug.push(ch);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_start_matches(|c: char| !c.is_ascii_alphabetic()).trim_end_matches('-').to_string();
    let slug = if slug.is_empty() { "n".to_string() } else { slug };
    let mut id = slug.clone();
    let mut i = 2;
    while taken.contains(&id) {
        id = format!("{slug}-{i}");
        i += 1;
    }
    id
}

/// child id → the frame that lists it in `data.contains` (first frame wins, no cycles).
pub fn parent_map(d: &Diagram) -> HashMap<String, String> {
    let ids: HashSet<&str> = d.nodes.iter().map(|n| n.id.as_str()).collect();
    let mut out: HashMap<String, String> = HashMap::new();
    for n in d.nodes.iter().filter(|n| is_container(n)) {
        for c in n.data.contains.iter().flatten() {
            if ids.contains(c.as_str()) && *c != n.id && !out.contains_key(c) && !is_ancestor(&out, &n.id, c) {
                out.insert(c.clone(), n.id.clone());
            }
        }
    }
    out
}

fn is_ancestor(parent: &HashMap<String, String>, node: &str, candidate: &str) -> bool {
    let mut p = parent.get(node);
    let mut guard = 0;
    while let Some(x) = p {
        if x == candidate || guard > 64 {
            return true;
        }
        guard += 1;
        p = parent.get(x);
    }
    false
}

/// Nesting depth of a node (0 = top level).
pub fn depth(parent: &HashMap<String, String>, id: &str) -> usize {
    let mut k = 0;
    let mut p = parent.get(id);
    while let Some(x) = p {
        k += 1;
        if k > 64 {
            break;
        }
        p = parent.get(x);
    }
    k
}

/// Ids of every node inside a frame, recursively.
pub fn members_of(d: &Diagram, frame: &str) -> Vec<String> {
    let parent = parent_map(d);
    d.nodes
        .iter()
        .filter(|n| {
            let mut p = parent.get(&n.id);
            while let Some(x) = p {
                if x == frame {
                    return true;
                }
                p = parent.get(x);
            }
            false
        })
        .map(|n| n.id.clone())
        .collect()
}

/// Messages of a sequence diagram in display order (missing orders last, file order kept).
pub fn sorted_messages(d: &Diagram) -> Vec<usize> {
    let mut ix: Vec<usize> = (0..d.edges.len()).collect();
    ix.sort_by(|&a, &b| {
        let oa = d.edges[a].data.order.map(|n| n.0).unwrap_or(1e9);
        let ob = d.edges[b].data.order.map(|n| n.0).unwrap_or(1e9);
        oa.partial_cmp(&ob).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(&b))
    });
    ix
}

/// Renumbers messages 1..n in their current display order.
pub fn renumber(d: &mut Diagram) {
    for (k, i) in sorted_messages(d).into_iter().enumerate() {
        d.edges[i].data.order = Some(Num(k as f64 + 1.));
    }
}

// ---- storage ---------------------------------------------------------------

/// A diagram file, by its path relative to the workspace root
/// (`.cosmo/diagrams/x.json`, `diagrams/x.cosmo.json`).
pub type Key = String;

fn workspace_root(store: &Store) -> PathBuf {
    store.root().parent().map(Path::to_path_buf).unwrap_or_else(|| store.root().to_path_buf())
}

/// Largest diagram file read (a pasted import of a big board stays far below).
const MAX_FILE: u64 = 16 * 1024 * 1024;

/// Read one diagram file (older formats migrated).
pub fn read(path: &Path) -> Result<Diagram> {
    if fs::metadata(path)?.len() > MAX_FILE {
        return Err(anyhow!("{} is too large", path.display()));
    }
    let text = fs::read_to_string(path)?;
    let mut d = from_value_lenient(serde_json::from_str(text.trim_start_matches('\u{feff}'))?)?;
    d.migrate();
    if d.title.trim().is_empty() {
        d.title = path.file_name().map(|f| title_from_file(&f.to_string_lossy())).unwrap_or_default();
    }
    Ok(d)
}

fn title_from_file(name: &str) -> String {
    let stem = name.trim_end_matches(".json").trim_end_matches(".cosmo").trim_end_matches(".orqen");
    let mut s: String = stem.replace(['-', '_'], " ");
    if let Some(f) = s.get(0..1) {
        s = f.to_uppercase() + &s[1..];
    }
    s
}

/// Every diagram of the workspace: Cosmo's own, then the skills' files.
/// Screens and clients without a platform show the Manifest's (saved with
/// the next edit).
pub fn list(store: &Store) -> Vec<(Key, Diagram)> {
    let root = workspace_root(store);
    let platforms = crate::manifest::platform::platforms(store);
    let mut out = vec![];
    let mut push_dir = |dir: PathBuf, rel: &str, accept: &dyn Fn(&str) -> bool| {
        let mut files: Vec<(Key, PathBuf)> = fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                (e.path().is_file() && accept(&name)).then(|| (format!("{rel}/{name}"), e.path()))
            })
            .take(500)
            .collect();
        files.sort();
        for (key, path) in files {
            if let Ok(mut d) = read(&path)
                && Kind::from_id(&d.kind).is_some()
            {
                crate::manifest::platform::fill_missing(&mut d, &platforms, crate::manifest::platform::from_key(&key));
                out.push((key, d));
            }
        }
    };
    push_dir(store.diagrams_dir(), ".cosmo/diagrams", &|n| n.ends_with(".json"));
    let skill_file = |n: &str| n.ends_with(".cosmo.json") || n.ends_with(".orqen.json");
    push_dir(root.join("diagrams"), "diagrams", &skill_file);
    push_dir(root.join("ux"), "ux", &skill_file);
    out
}

/// Absolute path of a key, refusing anything that leaves the workspace.
pub fn path_of(store: &Store, key: &str) -> Result<PathBuf> {
    let rel = Path::new(key);
    if rel.is_absolute() || rel.components().any(|c| !matches!(c, std::path::Component::Normal(_))) {
        return Err(anyhow!("bad diagram path {key}"));
    }
    Ok(workspace_root(store).join(rel))
}

/// The key a new diagram gets (`.cosmo/diagrams/<slug>.json`, unique).
pub fn new_key(store: &Store, name: &str) -> Key {
    let base = crate::model::slug(name);
    let mut key = format!(".cosmo/diagrams/{base}.json");
    let mut i = 2;
    while path_of(store, &key).is_ok_and(|p| p.exists()) {
        key = format!(".cosmo/diagrams/{base}-{i}.json");
        i += 1;
    }
    key
}

/// Write a diagram. A file under the pre-rename extension (`*.orqen.json`)
/// moves to `*.cosmo.json`; the returned key is where it now lives.
pub fn save(store: &Store, key: &str, diagram: &Diagram) -> Result<Key> {
    let mut d = diagram.clone();
    d.version = 1;
    let text = serde_json::to_string_pretty(&d)? + "\n";
    let target = key.strip_suffix(".orqen.json").map(|s| format!("{s}.cosmo.json")).unwrap_or_else(|| key.to_string());
    let path = path_of(store, &target)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    write_atomic(&path, text.as_bytes())?;
    if target != key {
        let _ = fs::remove_file(path_of(store, key)?);
    }
    Ok(target)
}

pub fn delete(store: &Store, key: &str) -> Result<()> {
    fs::remove_file(path_of(store, key)?)?;
    Ok(())
}

// ---- generation ------------------------------------------------------------

/// Prompt that asks an agent to draw (or revise) a diagram as JSON.
pub fn prompt(kind: Kind, request: &str, context: &str, existing: Option<&Diagram>) -> String {
    let (nodes, edges) = kind.rules();
    let task = match existing {
        Some(d) => format!(
            "Revise this diagram as requested. Keep ids, positions and everything the request does not affect.\n\nRequest: {request}\n\nCurrent diagram:\n{}",
            serde_json::to_string_pretty(d).unwrap_or_default()
        ),
        None => format!("Draw a {} diagram (kind {}). Subject: {}", crate::i18n::t(&kind.key()), kind.id(), if request.trim().is_empty() { "the whole system" } else { request }),
    };
    format!(
        "{task}\n\nReturn ONLY one JSON object in the Cosmo diagram format v1, no prose, no code fences:\n\
{{\"version\":1,\"kind\":\"{kind_id}\",\"title\":\"...\",\
\"nodes\":[{{\"id\":\"OrderService\",\"type\":\"...\",\"label\":\"...\",\"description\":\"...\",\"data\":{{}}}}],\
\"edges\":[{{\"id\":\"e1\",\"source\":\"OrderService\",\"target\":\"...\",\"type\":\"...\",\"label\":\"...\"}}]}}\n\n\
Rules:\n- node types: {nodes}\n- edge types: {edges}\n\
- ids are stable names (letters, digits, - or _), never renamed when revising\n\
- omit `position` for new nodes; keep existing positions exactly\n\
- data by type: class/interface `attributes` [{{name,type,visibility}}] and `methods` [{{name,params,returns,visibility}}]; enum `values`; \
entity `columns` [{{name,type,pk,fk,nullable}}] (`pk` / `nullable` true or false, `fk` the referenced \"table.column\" or null); containers and services `technology`; frames (zone, trust-boundary, package, block, a use case `system`) list members in `contains`; \
optional `tech` names a technology logo (e.g. PostgreSQL, Redis, Kubernetes, PyTorch); cloud nodes `provider` + `service`; \
`screen` nodes `platform` (web, mobile or desktop), `route` and `elements`; `client` nodes `platform`\n\
- the platform is the target platform of the project context: never assume mobile or web on your own\n\
- edges: `data.sourceCardinality` / `targetCardinality` for class and ER relations; sequence messages `data.order` (1..n) and `data.messageType` (sync, async, reply, create), \
`data.fragment` (\"alt [ok]\", \"else\", \"loop [each]\"); hardware nets `data.net`, `data.bus`, `data.sourcePin` / `targetPin`; FPGA `data.iface`, `data.width`, `data.clockDomain`, `data.cdc`\n\
- never guess numbers, part numbers, shapes or frequencies: write null\n\
- use the domain language of the project; 4–25 nodes\n\n## Project context\n{context}\n",
        kind_id = kind.id(),
        nodes = nodes.join(", "),
        edges = edges.join(", "),
    )
}

/// A diagram from JSON written by an agent or a skill. A field in a shape
/// the format does not have (a list where text belongs, a number for a
/// flag) is turned into the format's shape when it can be, else left out:
/// one odd field never loses the whole drawing.
pub fn from_value_lenient(v: serde_json::Value) -> Result<Diagram> {
    use serde_json::Value;
    let strict = match serde_json::from_value::<Diagram>(v.clone()) {
        Ok(d) => return Ok(d),
        Err(e) => e,
    };
    let mut v = v;
    // Each `data` key on its own: kept when it reads, else in the other
    // shape (text ↔ list of text), else dropped.
    fn repair_data<T: serde::de::DeserializeOwned>(data: &mut serde_json::Map<String, Value>) {
        let fits = |k: &str, val: &Value| serde_json::from_value::<T>(Value::Object([(k.to_string(), val.clone())].into_iter().collect())).is_ok();
        let keys: Vec<String> = data.keys().cloned().collect();
        for k in keys {
            let val = data[&k].clone();
            if fits(&k, &val) {
                continue;
            }
            let text = model::loose_text(&val);
            let tries = [text.clone().map(Value::String), text.map(|t| Value::Array(vec![Value::String(t)])), Some(Value::Null)];
            match tries.into_iter().flatten().find(|t| fits(&k, t)) {
                Some(t) => {
                    data.insert(k, t);
                }
                None => {
                    data.remove(&k);
                }
            }
        }
    }
    let text_keys = ["label", "description"];
    if let Some(nodes) = v.get_mut("nodes").and_then(Value::as_array_mut) {
        nodes.retain(Value::is_object);
        for n in nodes.iter_mut() {
            if let Some(data) = n.get_mut("data").and_then(Value::as_object_mut) {
                repair_data::<NodeData>(data);
            }
            let o = n.as_object_mut().expect("kept objects only");
            for k in text_keys {
                if let Some(val) = o.get(k).filter(|v| !v.is_string() && !v.is_null()) {
                    let t = model::loose_text(val).unwrap_or_default();
                    o.insert(k.into(), Value::String(t));
                }
            }
            for k in ["position", "data"] {
                if serde_json::from_value::<Node>(n.clone()).is_ok() {
                    break;
                }
                n.as_object_mut().expect("kept objects only").remove(k);
            }
        }
    }
    if let Some(edges) = v.get_mut("edges").and_then(Value::as_array_mut) {
        edges.retain(Value::is_object);
        for e in edges.iter_mut() {
            if let Some(data) = e.get_mut("data").and_then(Value::as_object_mut) {
                repair_data::<EdgeData>(data);
            }
            let o = e.as_object_mut().expect("kept objects only");
            if let Some(val) = o.get("label").filter(|v| !v.is_string() && !v.is_null()) {
                let t = model::loose_text(val).unwrap_or_default();
                o.insert("label".into(), Value::String(t));
            }
        }
    }
    serde_json::from_value::<Diagram>(v).map_err(|_| anyhow!("not a Cosmo diagram: {strict}"))
}

/// Parse an agent's reply into a valid diagram of `kind`.
pub fn parse_reply(reply: &str, kind: Kind) -> Result<Diagram> {
    let start = reply.find('{').ok_or_else(|| anyhow!("no JSON object in the reply"))?;
    // The last `}` after the first `{` (prose before the object may hold one).
    let end = reply[start..].rfind('}').map(|i| start + i).ok_or_else(|| anyhow!("no JSON object in the reply"))?;
    let v: serde_json::Value = serde_json::from_str(&reply[start..=end]).map_err(|e| anyhow!("the reply is not valid JSON: {e}"))?;
    let mut d = from_value_lenient(v)?;
    d.kind = kind.id().into();
    d.normalize();
    if d.nodes.is_empty() && kind != Kind::UmlSequence {
        return Err(anyhow!("the diagram has no nodes"));
    }
    Ok(d)
}

/// A starting point for a blank diagram (two connected boxes of the kind).
pub fn blank(kind: Kind, title: &str) -> Diagram {
    let (nodes, edges) = kind.rules();
    let first = match kind {
        Kind::UmlState | Kind::UmlActivity => "state",
        _ => nodes[0],
    };
    let first = if nodes.contains(&first) { first } else { nodes[0] };
    let mk = |id: &str, label: &str| {
        let mut n = Node { id: id.into(), node_type: first.into(), label: label.into(), ..Default::default() };
        size::seed_data(&mut n);
        n
    };
    let mut d = Diagram { kind: kind.id().into(), title: title.into(), nodes: vec![mk("a", "A"), mk("b", "B")], ..Default::default() };
    let mut e = Edge { id: "a-b".into(), source: "a".into(), target: "b".into(), edge_type: edges[0].into(), ..Default::default() };
    if kind == Kind::UmlSequence {
        e.data.order = Some(Num(1.));
        e.label = Some("request()".into());
    }
    d.edges.push(e);
    d
}

/// A free canvas with nothing on it yet: the user adds shapes, logos and arrows.
pub fn empty_canvas(title: &str) -> Diagram {
    Diagram { kind: Kind::Freeform.id().into(), title: title.into(), ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_free_canvas_starts_empty_and_takes_every_shape() {
        let mut d = empty_canvas("Sketch");
        assert!(d.nodes.is_empty() && d.edges.is_empty());
        for (i, t) in Kind::Freeform.rules().0.iter().enumerate() {
            let mut n = Node { id: format!("n{i}"), node_type: t.to_string(), label: format!("Shape {i}"), position: Some(Pos { x: i as f32 * 300., y: 0. }), ..Default::default() };
            n.data.tech = Some("MongoDB".into());
            d.nodes.push(n);
        }
        d.edges.push(Edge { id: "e".into(), source: "n0".into(), target: "n1".into(), edge_type: "line".into(), ..Default::default() });
        assert!(d.problems().is_empty(), "{:?}", d.problems());
        let s = scene::build(&d, &scene::Opts { fast: false, pack_icon: &|_| None });
        assert_eq!(s.boxes.len(), d.nodes.len(), "every shape is drawn");
        assert!(s.items.iter().any(|it| matches!(it, scene::Prim::Icon { icon: scene::Icon::Tech("mongodb", _), .. })), "the logo shows on the box");
    }

    #[test]
    fn reply_is_normalised() {
        let reply = r#"Sure! {"kind":"x","nodes":[{"id":"z","type":"zone","label":"VPC","data":{"contains":["a"]}},{"id":"a","type":"bogus"},{"id":"a","type":"service"}],"edges":[{"source":"a","target":"missing"}]}"#;
        let d = parse_reply(reply, Kind::Microservice).unwrap();
        assert_eq!(d.kind, "microservice");
        assert_eq!(d.nodes[1].node_type, "service", "unknown type replaced");
        assert_ne!(d.nodes[1].id, d.nodes[2].id, "duplicate id fixed");
        assert!(d.edges.is_empty(), "edge to a missing node dropped");
        assert_eq!(parent_map(&d).get("a").map(String::as_str), Some("z"));
    }

    /// The reply Claude Code gave to the pipeline's "database" step for a
    /// real project (cut down): every column carries `"fk": true|false`.
    /// The strict reader refused it ("invalid type: boolean, expected a
    /// string"), so no ERD was ever saved.
    const ERD_REPLY: &str = r#"{"version": 1, "kind": "erd", "title": "Bulut ERP – Sistem Geneli Veri Modeli (çok kiracılı)", "nodes": [{"id": "tenants", "type": "entity", "label": "tenants", "description": "Kiracı şirket (R-001).", "data": {"tech": "PostgreSQL", "columns": [{"name": "id", "type": "uuid", "pk": true, "fk": false, "nullable": false}, {"name": "code", "type": "varchar(50) unique", "pk": false, "fk": false, "nullable": false}, {"name": "tax_office", "type": "varchar(100)", "pk": false, "fk": false, "nullable": true}]}}, {"id": "iam_users", "type": "entity", "label": "iam_users", "description": "Kiracıya bağlı kullanıcı.", "data": {"columns": [{"name": "id", "type": "uuid", "pk": true, "fk": false, "nullable": false}, {"name": "tenant_id", "type": "uuid", "pk": false, "fk": true, "nullable": false}, {"name": "username", "type": "varchar(100)", "pk": false, "fk": false, "nullable": false}]}}, {"id": "iam_roles", "type": "entity", "label": "iam_roles", "description": "Kiracı yöneticisinin tanımladığı rol (R-004).", "data": {"columns": [{"name": "id", "type": "uuid", "pk": true, "fk": false, "nullable": false}, {"name": "tenant_id", "type": "uuid", "pk": false, "fk": {"table": "tenants", "column": "id"}, "nullable": false}, {"name": "version", "type": "integer", "default": 0, "unique": null}]}}], "edges": [{"id": "e1", "source": "tenants", "target": "iam_users", "type": "relationship", "label": "kullanıcıları", "data": {"sourceCardinality": "1", "targetCardinality": "0..*"}}, {"id": "e2", "source": "tenants", "target": "iam_roles", "type": "relationship", "label": "rolleri", "data": {"sourceCardinality": "1", "targetCardinality": "0..*"}}]}"#;

    #[test]
    fn an_agents_erd_reply_is_read_and_saved() {
        let d = parse_reply(ERD_REPLY, Kind::Erd).expect("the ERD reply reads");
        assert_eq!(d.nodes.len(), 3);
        assert_eq!(d.edges.len(), 2);
        let cols = |id: &str| d.node(id).unwrap().data.columns.clone().unwrap();
        assert!(cols("tenants")[0].pk && cols("tenants")[0].fk.is_none());
        assert!(cols("tenants")[2].nullable);
        assert_eq!(cols("iam_users")[1].fk.as_deref(), Some(""), "a flag without a target is still a foreign key");
        assert_eq!(cols("iam_roles")[1].fk.as_deref(), Some("tenants.id"));
        assert_eq!(cols("iam_roles")[2].default.as_deref(), Some("0"));
        assert_eq!(model::columns_to_text(&cols("iam_users")[1..2]), "tenant_id uuid FK");
        assert!(d.problems().is_empty(), "{:?}", d.problems());
        // saved, listed and read back like any other diagram
        let dir = std::env::temp_dir().join(format!("cosmo-erd-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let store = Store::new(&dir);
        let key = crate::pipeline::diagram_key("data-model");
        save(&store, &key, &layout::arrange_all(&d)).unwrap();
        let listed = list(&store);
        assert!(listed.iter().any(|(k, x)| *k == key && x.nodes.len() == 3), "the ERD is listed");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn odd_fields_are_reshaped_or_dropped() {
        let reply = r#"{"kind":"high-level","nodes":[
            {"id":"api","type":"service","label":42,"data":{"technology":["Python","FastAPI"],"responsibilities":"Serve the API","contains":7}},
            {"id":"db","type":"database","label":"DB","position":"top"}],
            "edges":[{"source":"api","target":"db","type":"uses","label":1,"data":{"order":"first"}}]}"#;
        let d = parse_reply(reply, Kind::HighLevel).unwrap();
        let api = d.node("api").unwrap();
        assert_eq!(api.label, "42");
        assert_eq!(api.data.technology.as_deref(), Some("Python, FastAPI"));
        assert_eq!(api.data.responsibilities.as_deref(), Some(&["Serve the API".to_string()][..]));
        assert!(d.node("db").unwrap().position.is_none());
        assert_eq!(d.edges.len(), 1);
        assert_eq!(d.edges[0].label.as_deref(), Some("1"));
    }

    /// A web workspace's flow whose screens name no platform reads as web
    /// (it used to be drawn "mobile"); a platform someone set stays.
    #[test]
    fn listed_screens_take_the_manifest_platform() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-diagram-platform"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        crate::manifest::save(&store, &crate::manifest::Manifest::from_preset(crate::manifest::Preset::Web)).unwrap();
        let screen = |id: &str, platform: Option<&str>| {
            let mut n = Node { id: id.into(), node_type: "screen".into(), label: id.into(), ..Default::default() };
            n.data.platform = platform.map(str::to_string);
            n
        };
        let d = Diagram { kind: "ux-flow".into(), title: "Flow".into(), nodes: vec![screen("a", None), screen("b", Some("mobile"))], ..Default::default() };
        save(&store, ".cosmo/diagrams/ux-flow.json", &d).unwrap();
        let (_, got) = list(&store).remove(0);
        assert_eq!(got.nodes[0].data.platform.as_deref(), Some("web"));
        assert_eq!(got.nodes[1].data.platform.as_deref(), Some("mobile"));
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn keys_cannot_leave_the_workspace() {
        let store = Store::new(Path::new("/ws"));
        assert!(path_of(&store, "../x.json").is_err());
        assert!(path_of(&store, "/etc/x.json").is_err());
        assert!(path_of(&store, "diagrams/a.cosmo.json").is_ok());
    }
}
