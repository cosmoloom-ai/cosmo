//! Mermaid text of a diagram: classDiagram, erDiagram, stateDiagram-v2 and
//! sequenceDiagram where Mermaid has the notation; a flowchart with
//! subgraphs for frames otherwise.

use super::hw::hw_edge_text;
use super::nn::repeat_text;
use super::{DASHED_EDGES, Diagram, Kind, Node, parent_map, sorted_messages, stereo};

fn q(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "'"))
}

/// Flowchart ids: "end" is a Mermaid keyword.
fn mid(id: &str) -> String {
    let safe: String = id.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect();
    if safe.eq_ignore_ascii_case("end") { format!("{safe}_") } else { safe }
}

/// Whether Mermaid has a notation closer than a flowchart for this kind.
pub fn native(kind: Kind) -> bool {
    matches!(kind, Kind::UmlClass | Kind::Erd | Kind::UmlState | Kind::UmlSequence)
}

pub fn to_mermaid(d: &Diagram) -> String {
    match d.kind() {
        Kind::UmlClass => class(d),
        Kind::Erd => erd(d),
        Kind::UmlState => state(d),
        Kind::UmlSequence => sequence(d),
        _ => flowchart(d),
    }
}

fn class(d: &Diagram) -> String {
    let mut lines = vec!["classDiagram".to_string()];
    for n in d.nodes.iter().filter(|n| n.node_type != "note") {
        lines.push(format!("  class {} {{", mid(&n.id)));
        if n.node_type == "interface" {
            lines.push("    <<interface>>".into());
        }
        if n.node_type == "enum" {
            lines.push("    <<enumeration>>".into());
            for v in n.data.values.iter().flatten() {
                lines.push(format!("    {v}"));
            }
        }
        for a in n.data.attributes.iter().flatten() {
            lines.push(format!("    {}{}{}", a.visibility.as_deref().unwrap_or(""), a.name, a.ty.as_ref().map(|t| format!(" : {t}")).unwrap_or_default()));
        }
        for m in n.data.methods.iter().flatten() {
            lines.push(format!("    {}{}({}){}", m.visibility.as_deref().unwrap_or(""), m.name, m.params.as_deref().unwrap_or(""), m.returns.as_ref().map(|r| format!(" {r}")).unwrap_or_default()));
        }
        lines.push("  }".into());
    }
    for e in &d.edges {
        let arrow = match e.edge_type.as_str() {
            "inheritance" => "--|>",
            "implementation" => "..|>",
            "composition" => "*--",
            "aggregation" => "o--",
            "dependency" => "..>",
            _ => "-->",
        };
        let card = |c: &Option<String>| c.as_ref().map(|c| format!(" \"{c}\"")).unwrap_or_default();
        let l = e.label.as_ref().map(|l| format!(" : {l}")).unwrap_or_default();
        lines.push(format!("  {}{} {}{} {}{}", mid(&e.source), card(&e.data.source_cardinality), arrow, card(&e.data.target_cardinality), mid(&e.target), l));
    }
    lines.join("\n")
}

fn erd(d: &Diagram) -> String {
    let mut lines = vec!["erDiagram".to_string()];
    for n in d.nodes.iter().filter(|n| n.node_type == "entity") {
        lines.push(format!("  {} {{", mid(&n.id)));
        for c in n.data.columns.iter().flatten() {
            let key: Vec<&str> = [c.pk.then_some("PK"), c.fk.as_ref().map(|_| "FK"), c.unique.then_some("UK")].into_iter().flatten().collect();
            let ty: String = c.ty.chars().map(|ch| if ch.is_ascii_alphanumeric() || ch == '_' { ch } else { '_' }).collect();
            lines.push(format!("    {} {}{}", if ty.is_empty() { "text".into() } else { ty }, c.name, if key.is_empty() { String::new() } else { format!(" {}", key.join(",")) }));
        }
        lines.push("  }".into());
    }
    let card = |c: Option<&str>, left: bool| -> &'static str {
        let v = c.unwrap_or("1").to_ascii_uppercase();
        let many = v.contains('*') || v.contains('N');
        let opt = v.starts_with('0');
        match (left, many, opt) {
            (true, true, true) => "}o",
            (true, true, false) => "}|",
            (true, false, true) => "|o",
            (true, false, false) => "||",
            (false, true, true) => "o{",
            (false, true, false) => "|{",
            (false, false, true) => "o|",
            (false, false, false) => "||",
        }
    };
    for e in &d.edges {
        lines.push(format!(
            "  {} {}--{} {} : {}",
            mid(&e.source),
            card(e.data.source_cardinality.as_deref(), true),
            card(e.data.target_cardinality.as_deref(), false),
            mid(&e.target),
            q(e.label.as_deref().unwrap_or("ref"))
        ));
    }
    lines.join("\n")
}

fn state(d: &Diagram) -> String {
    let mut lines = vec!["stateDiagram-v2".to_string()];
    let r = |id: &str| -> String {
        match d.node(id).map(|n| n.node_type.as_str()) {
            Some("initial") | Some("final") => "[*]".into(),
            _ => mid(id),
        }
    };
    for n in d.nodes.iter().filter(|n| n.node_type == "state") {
        lines.push(format!("  {} : {}", mid(&n.id), n.label));
    }
    for n in d.nodes.iter().filter(|n| n.node_type == "choice") {
        lines.push(format!("  state {} <<choice>>", mid(&n.id)));
    }
    for e in &d.edges {
        let txt: Vec<String> = [e.data.trigger.clone().or(e.label.clone()), e.data.guard.as_ref().map(|g| format!("[{}]", g.trim_matches(['[', ']'])))].into_iter().flatten().collect();
        lines.push(format!("  {} --> {}{}", r(&e.source), r(&e.target), if txt.is_empty() { String::new() } else { format!(" : {}", txt.join(" ")) }));
    }
    lines.join("\n")
}

fn sequence(d: &Diagram) -> String {
    let mut lines = vec!["sequenceDiagram".to_string()];
    for n in d.nodes.iter().filter(|n| n.node_type != "note") {
        lines.push(format!("  {} {} as {}", if n.node_type == "actor" { "actor" } else { "participant" }, mid(&n.id), n.label));
    }
    let mut open: Option<String> = None;
    for i in sorted_messages(d) {
        let e = &d.edges[i];
        let f = e.data.fragment.clone();
        if f != open {
            let is_else = f.as_deref().is_some_and(|x| x.to_ascii_lowercase().starts_with("else"));
            if open.is_some() && !is_else {
                lines.push("  end".into());
            }
            if let Some(f) = &f {
                let (kw, rest) = f.split_once(' ').unwrap_or((f, ""));
                lines.push(format!("  {} {}", kw, rest.trim().trim_start_matches('[').trim_end_matches(']')));
            }
            open = f;
        }
        let arrow = match e.data.message_type.as_deref() {
            Some("async") => "-)",
            Some("reply") => "-->>",
            _ => "->>",
        };
        lines.push(format!("  {}{}{}: {}", mid(&e.source), arrow, mid(&e.target), e.label()));
    }
    if open.is_some() {
        lines.push("  end".into());
    }
    lines.join("\n")
}

fn shape(d: &Diagram, n: &Node) -> String {
    let hw = d.kind().is_hardware();
    let text = match n.node_type.as_str() {
        "layer" | "block" => [
            Some(n.label.clone()),
            n.data.layer.clone().filter(|l| *l != n.label),
            repeat_text(n.data.repeat.as_ref()),
            n.data.out_shape.get().cloned(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("<br/>"),
        "part" | "ip" if hw => [Some(n.label.clone()), if n.node_type == "part" { n.data.part_number.get().cloned() } else { n.data.vendor_ip.get().cloned() }].into_iter().flatten().collect::<Vec<_>>().join("<br/>"),
        "process" if n.data.number.is_some() => format!("{}<br/>{}", n.data.number.clone().unwrap_or_default(), n.label),
        "datastore" if n.data.number.is_some() => format!("{} | {}", n.data.number.clone().unwrap_or_default(), n.label),
        "package" => format!("«package» {}", n.label),
        _ => match &n.data.technology {
            Some(t) => format!("{}<br/>[{t}]", n.label),
            None => n.label.clone(),
        },
    };
    let l = q(&text);
    match n.node_type.as_str() {
        "database" | "datastore" => format!("[({l})]"),
        "decision" | "choice" => format!("{{{l}}}"),
        "start" | "end" | "person" | "usecase" => format!("([{l}])"),
        "process" => format!("(({l}))"),
        "api-gateway" => format!("{{{{{l}}}}}"),
        "broker" | "queue" => format!("[[{l}]]"),
        "client" => format!("[/{l}/]"),
        _ => format!("[{l}]"),
    }
}

fn flowchart(d: &Diagram) -> String {
    let dir = if matches!(d.kind(), Kind::UxFlow | Kind::HighLevel | Kind::NnArchitecture) { "TD" } else { "LR" };
    let mut lines = vec![format!("flowchart {dir}")];
    let parent = parent_map(d);
    let frames: std::collections::HashSet<&String> = parent.values().collect();
    fn emit(d: &Diagram, n: &Node, indent: &str, parent: &std::collections::HashMap<String, String>, frames: &std::collections::HashSet<&String>, lines: &mut Vec<String>, depth: usize) {
        if frames.contains(&n.id) && depth < 32 {
            let rep = repeat_text(n.data.repeat.as_ref());
            lines.push(format!("{indent}subgraph {} [{}]", mid(&n.id), q(&match rep {
                Some(r) => format!("{} {r}", n.label),
                None => n.label.clone(),
            })));
            for c in d.nodes.iter().filter(|c| parent.get(&c.id) == Some(&n.id)) {
                emit(d, c, &format!("{indent}  "), parent, frames, lines, depth + 1);
            }
            lines.push(format!("{indent}end"));
        } else {
            lines.push(format!("{indent}{}{}", mid(&n.id), shape(d, n)));
        }
    }
    for n in d.nodes.iter().filter(|n| !parent.contains_key(&n.id)) {
        emit(d, n, "  ", &parent, &frames, &mut lines, 0);
    }
    for e in &d.edges {
        let text = if d.kind().is_hardware() {
            hw_edge_text(e).unwrap_or_default()
        } else {
            [stereo(&e.edge_type).map(str::to_string), e.label.clone().or(e.data.trigger.clone()), e.data.technology.as_ref().map(|t| format!("[{t}]"))].into_iter().flatten().collect::<Vec<_>>().join(" ")
        };
        let arrow = if DASHED_EDGES.contains(&e.edge_type.as_str()) {
            "-.->"
        } else if e.data.bus.as_deref() == Some("power") {
            "==>"
        } else {
            "-->"
        };
        lines.push(format!("  {} {}{} {}", mid(&e.source), arrow, if text.is_empty() { String::new() } else { format!("|{}|", q(&text)) }, mid(&e.target)));
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagrams::{Edge, EdgeData};

    #[test]
    fn erd_and_flowchart() {
        let d = Diagram {
            kind: "erd".into(),
            nodes: vec![Node { id: "users".into(), node_type: "entity".into(), label: "users".into(), ..Default::default() }, Node { id: "orders".into(), node_type: "entity".into(), label: "orders".into(), ..Default::default() }],
            edges: vec![Edge {
                id: "e".into(),
                source: "users".into(),
                target: "orders".into(),
                edge_type: "relationship".into(),
                data: EdgeData { source_cardinality: Some("1".into()), target_cardinality: Some("0..*".into()), ..Default::default() },
                ..Default::default()
            }],
            ..Default::default()
        };
        assert!(to_mermaid(&d).contains("users ||--o{ orders"));
        let mut f = d.clone();
        f.kind = "ux-flow".into();
        f.nodes[0].id = "end".into();
        f.edges[0].source = "end".into();
        assert!(to_mermaid(&f).contains("end_"));
    }
}
