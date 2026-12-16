//! Reading Mermaid text into a Cosmo diagram, so a standalone `.mmd` file
//! (Mermaid viewer) is drawn by Cosmo's own diagram renderer.
//! Covers the two notations Cosmo writes (`diagrams::mermaid`) and that
//! most files use: flowcharts (`flowchart` / `graph` with a direction,
//! node shapes `[ ]`, `( )`, `([ ])`, `(( ))`, `{ }`, `>…]`, edges `-->`,
//! `---`, `-.->`, `==>`, labels `-->|x|` or `-- x -->`, chains and `&`,
//! subgraphs as frames) and sequence diagrams (participants, actors,
//! `->>`, `-->>`, `-)`, `->`). Anything else returns `None` and the file
//! shows as code.

use crate::diagrams::model::Num;
use crate::diagrams::{Diagram, Edge, Node};
use std::collections::HashMap;

fn strip_comment(line: &str) -> &str {
    match line.find("%%") {
        Some(i) => &line[..i],
        None => line,
    }
}

fn unquote(s: &str) -> String {
    let s = s.trim();
    let s = s.strip_prefix('"').and_then(|x| x.strip_suffix('"')).unwrap_or(s);
    s.replace("<br>", " ").replace("<br/>", " ").replace("<br />", " ")
}

/// Parse Mermaid text; `None` when the notation is not supported.
pub fn parse(text: &str) -> Option<Diagram> {
    let mut lines = text.lines().map(|l| strip_comment(l).trim()).filter(|l| !l.is_empty());
    // Skip a front-matter block (`---` … `---`).
    let mut first = lines.next()?;
    if first == "---" {
        for l in lines.by_ref() {
            if l == "---" {
                break;
            }
        }
        first = lines.next()?;
    }
    let head = first.split_whitespace().next()?.to_ascii_lowercase();
    let rest: Vec<&str> = lines.collect();
    match head.as_str() {
        "flowchart" | "graph" => Some(flowchart(first, &rest)),
        "sequencediagram" => Some(sequence(&rest)),
        _ => None,
    }
}

// ---- flowchart -------------------------------------------------------------------------

struct Flow {
    d: Diagram,
    ix: HashMap<String, usize>,
    frames: Vec<String>,
}

impl Flow {
    fn node(&mut self, id: &str, label: Option<String>, ty: Option<&str>) {
        let i = match self.ix.get(id) {
            Some(i) => *i,
            None => {
                self.d.nodes.push(Node { id: id.to_string(), node_type: "action".into(), label: id.to_string(), ..Default::default() });
                let i = self.d.nodes.len() - 1;
                self.ix.insert(id.to_string(), i);
                if let Some(f) = self.frames.last().cloned()
                    && let Some(fi) = self.ix.get(&f).copied()
                {
                    self.d.nodes[fi].data.contains.get_or_insert_with(Vec::new).push(id.to_string());
                }
                i
            }
        };
        if let Some(l) = label {
            self.d.nodes[i].label = l;
        }
        if let Some(t) = ty {
            self.d.nodes[i].node_type = t.to_string();
        }
    }
}

/// Split a node reference into its id and shaped label: `A[text]`.
fn node_ref(s: &str) -> Option<(String, Option<String>, Option<&'static str>)> {
    let s = s.trim();
    let s = s.split(":::").next().unwrap_or(s).trim();
    if s.is_empty() {
        return None;
    }
    let id_end = s.find(['[', '(', '{', '>']).unwrap_or(s.len());
    let id = s[..id_end].trim().to_string();
    if id.is_empty() || id.contains(char::is_whitespace) {
        return None;
    }
    let shape = &s[id_end..];
    if shape.is_empty() {
        return Some((id, None, None));
    }
    let pairs: [(&str, &str, &'static str); 9] = [
        ("([", "])", "start"),
        ("((", "))", "action"),
        ("[[", "]]", "action"),
        ("[(", ")]", "action"),
        ("{{", "}}", "decision"),
        ("[", "]", "action"),
        ("(", ")", "action"),
        ("{", "}", "decision"),
        (">", "]", "action"),
    ];
    for (open, close, ty) in pairs {
        if let Some(inner) = shape.strip_prefix(open).and_then(|x| x.strip_suffix(close)) {
            return Some((id, Some(unquote(inner)), Some(ty)));
        }
    }
    Some((id, Some(unquote(shape)), None))
}

/// Find the next edge operator in `s`: (start, end, label, dashed).
fn next_arrow(s: &str) -> Option<(usize, usize, Option<String>, bool)> {
    let b = s.as_bytes();
    let mut i = 0;
    let mut depth = 0i32;
    let mut quoted = false;
    while i < b.len() {
        let c = b[i];
        if c == b'"' {
            quoted = !quoted;
        } else if !quoted && matches!(c, b'[' | b'(' | b'{') {
            depth += 1;
        } else if !quoted && matches!(c, b']' | b')' | b'}') {
            depth -= 1;
        } else if !quoted && depth <= 0 && (b[i..].starts_with(b"--") || b[i..].starts_with(b"==") || b[i..].starts_with(b"-.")) {
            // Compared as bytes: `i` steps through every byte, and slicing the
            // `str` inside a multi-byte letter (`Başla`, `sınıf`) panics. An
            // operator is ASCII, so a match always starts on a char boundary.
            // Read the whole operator: -- text --> / -->|text| / -.-> / ==>
            let start = i;
            let dashed = b[i..].starts_with(b"-.");
            let mut j = i;
            while j < b.len() && matches!(b[j], b'-' | b'=' | b'.' | b'>') {
                j += 1;
            }
            // `A -- text --> B`: the label sits between two operators.
            if j < b.len() && b[j] == b' ' && !s[start..j].contains('>') {
                let after = &s[j..];
                if let Some(k) = after.find("-->").or_else(|| after.find("---")).or_else(|| after.find("==>")) {
                    let label = after[..k].trim().to_string();
                    let mut end = j + k + 3;
                    while end < b.len() && matches!(b[end], b'-' | b'>' | b'=') {
                        end += 1;
                    }
                    return Some((start, end, (!label.is_empty()).then(|| unquote(&label)), dashed));
                }
            }
            let mut end = j;
            let mut label = None;
            let tail = s[end..].trim_start();
            if let Some(t) = tail.strip_prefix('|')
                && let Some(k) = t.find('|')
            {
                label = Some(unquote(&t[..k]));
                end = s.len() - tail.len() + 1 + k + 1;
            }
            return Some((start, end, label, dashed));
        }
        i += 1;
    }
    None
}

fn flowchart(first: &str, rest: &[&str]) -> Diagram {
    let dir = first.split_whitespace().nth(1).unwrap_or("TD").to_ascii_uppercase();
    let mut f = Flow { d: Diagram { kind: "ux-flow".into(), title: String::new(), ..Default::default() }, ix: HashMap::new(), frames: vec![] };
    f.d.meta = Some(serde_json::json!({ "direction": dir }));
    let mut edge_n = 0;
    for line in rest {
        let l = line.trim_end_matches(';').trim();
        let lower = l.to_ascii_lowercase();
        if lower.starts_with("subgraph") {
            let body = l["subgraph".len()..].trim();
            let (id, label) = match node_ref(body) {
                Some((id, label, _)) => (id.clone(), label.unwrap_or(id)),
                None => (format!("frame{}", f.frames.len()), unquote(body)),
            };
            f.node(&id, Some(label), Some("frame"));
            f.frames.push(id);
            continue;
        }
        if lower == "end" {
            f.frames.pop();
            continue;
        }
        if ["classdef", "class ", "style", "click", "linkstyle", "direction"].iter().any(|k| lower.starts_with(k)) {
            continue;
        }
        // A chain: A --> B --> C, each side may be `A & B`.
        let mut groups: Vec<Vec<String>> = vec![];
        let mut ops: Vec<(Option<String>, bool)> = vec![];
        let mut s = l;
        loop {
            match next_arrow(s) {
                Some((a, b, label, dashed)) => {
                    groups.push(s[..a].split('&').filter_map(|x| node_ref(x).map(|(id, lab, ty)| {
                        f.node(&id, lab, ty);
                        id
                    })).collect());
                    ops.push((label, dashed));
                    s = &s[b..];
                }
                None => {
                    groups.push(s.split('&').filter_map(|x| node_ref(x).map(|(id, lab, ty)| {
                        f.node(&id, lab, ty);
                        id
                    })).collect());
                    break;
                }
            }
        }
        for (k, (label, dashed)) in ops.iter().enumerate() {
            for a in &groups[k] {
                for b in groups.get(k + 1).into_iter().flatten() {
                    edge_n += 1;
                    // Dotted links read as optional paths: the edge type
                    // keeps Cosmo's dashed style for them.
                    let edge_type = if *dashed { "dependency" } else { "navigate" };
                    f.d.edges.push(Edge { id: format!("e{edge_n}"), source: a.clone(), target: b.clone(), edge_type: edge_type.into(), label: label.clone(), ..Default::default() });
                }
            }
        }
    }
    // A stadium with arrows in is an end.
    let targets: std::collections::HashSet<String> = f.d.edges.iter().map(|e| e.target.clone()).collect();
    let sources: std::collections::HashSet<String> = f.d.edges.iter().map(|e| e.source.clone()).collect();
    for n in &mut f.d.nodes {
        if n.node_type == "start" && targets.contains(&n.id) && !sources.contains(&n.id) {
            n.node_type = "end".into();
        }
    }
    f.d
}

// ---- sequence ---------------------------------------------------------------------------

fn sequence(rest: &[&str]) -> Diagram {
    let mut d = Diagram { kind: "uml-sequence".into(), ..Default::default() };
    let mut ix: HashMap<String, usize> = HashMap::new();
    let mut add = |d: &mut Diagram, id: &str, label: Option<&str>, ty: &str| {
        if let Some(i) = ix.get(id) {
            if let Some(l) = label {
                d.nodes[*i].label = l.to_string();
            }
            return;
        }
        d.nodes.push(Node { id: id.to_string(), node_type: ty.to_string(), label: label.unwrap_or(id).to_string(), ..Default::default() });
        ix.insert(id.to_string(), d.nodes.len() - 1);
    };
    let mut order = 0.;
    let mut fragment: Option<String> = None;
    for line in rest {
        let l = line.trim();
        let lower = l.to_ascii_lowercase();
        for (kw, ty) in [("participant ", "participant"), ("actor ", "actor")] {
            if lower.starts_with(kw) {
                let body = l[kw.len()..].trim();
                let (id, label) = match body.split_once(" as ") {
                    Some((i, lab)) => (i.trim(), Some(lab.trim())),
                    None => (body, None),
                };
                add(&mut d, id, label, ty);
            }
        }
        if lower.starts_with("participant ") || lower.starts_with("actor ") || lower.starts_with("autonumber") || lower.starts_with("note ") || lower.starts_with("activate") || lower.starts_with("deactivate") {
            continue;
        }
        if ["loop", "alt", "opt", "par", "critical", "break", "rect"].iter().any(|k| lower == *k || lower.starts_with(&format!("{k} "))) || lower.starts_with("else") {
            fragment = Some(l.to_string());
            continue;
        }
        if lower == "end" {
            fragment = None;
            continue;
        }
        let Some((head, msg)) = l.split_once(':') else { continue };
        let arrows = ["-->>", "->>", "--x", "-x", "--)", "-)", "-->", "->"];
        let Some((a, arrow)) = arrows.iter().filter_map(|ar| head.find(ar).map(|i| (i, *ar))).min_by_key(|(i, ar)| (*i, std::cmp::Reverse(ar.len()))) else { continue };
        let from = head[..a].trim().trim_end_matches(['+', '-']);
        let to = head[a + arrow.len()..].trim().trim_start_matches(['+', '-']);
        if from.is_empty() || to.is_empty() {
            continue;
        }
        add(&mut d, from, None, "participant");
        add(&mut d, to, None, "participant");
        order += 1.;
        let mut e = Edge { id: format!("m{order}"), source: from.to_string(), target: to.to_string(), edge_type: "message".into(), label: Some(msg.trim().to_string()), ..Default::default() };
        e.data.order = Some(Num(order));
        e.data.message_type = Some(
            match arrow {
                "-->>" | "-->" => "reply",
                "-)" | "--)" => "async",
                _ => "sync",
            }
            .to_string(),
        );
        e.data.fragment = fragment.clone();
        d.edges.push(e);
    }
    d
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flowcharts() {
        let d = parse("flowchart LR\n  A([Start]) --> B{Ok?}\n  B -->|yes| C[Done]\n  B -- no --> D(Retry) --> B\n  C & D -.-> E((End))\n  %% comment\n  classDef x fill:#f00\n").unwrap();
        let types: Vec<(&str, &str, &str)> = d.nodes.iter().map(|n| (n.id.as_str(), n.node_type.as_str(), n.label.as_str())).collect();
        assert!(types.contains(&("A", "start", "Start")));
        assert!(types.contains(&("B", "decision", "Ok?")));
        assert!(types.contains(&("C", "action", "Done")));
        assert!(types.contains(&("E", "action", "End")));
        let edges: Vec<(&str, &str, Option<&str>)> = d.edges.iter().map(|e| (e.source.as_str(), e.target.as_str(), e.label.as_deref())).collect();
        assert!(edges.contains(&("B", "C", Some("yes"))));
        assert!(edges.contains(&("B", "D", Some("no"))));
        assert!(edges.contains(&("D", "B", None)));
        assert!(edges.contains(&("C", "E", None)) && edges.contains(&("D", "E", None)));
    }

    #[test]
    fn subgraphs_become_frames() {
        let d = parse("graph TD\nsubgraph api [API]\n  a --> b\nend\nb --> c\n").unwrap();
        let frame = d.nodes.iter().find(|n| n.id == "api").unwrap();
        assert_eq!(frame.node_type, "frame");
        assert_eq!(frame.data.contains.clone().unwrap_or_default(), vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn sequences() {
        let d = parse("sequenceDiagram\n  participant A as Alice\n  actor B\n  A->>B: hi\n  loop every day\n  B-->>A: hey\n  end\n").unwrap();
        assert_eq!(d.kind, "uml-sequence");
        assert_eq!(d.nodes.iter().map(|n| (n.label.as_str(), n.node_type.as_str())).collect::<Vec<_>>(), vec![("Alice", "participant"), ("B", "actor")]);
        assert_eq!(d.edges[1].data.message_type.as_deref(), Some("reply"));
        assert_eq!(d.edges[1].data.fragment.as_deref(), Some("loop every day"));
        assert_eq!(d.edges[0].label.as_deref(), Some("hi"));
    }

    #[test]
    fn non_ascii_text_does_not_break_edges() {
        let d = parse("flowchart TD\n  Başla --> Bitir\n  A:::sınıf --> B[Çıkış]\n  Ölç -- evet ü --> Şu\n  İ -->|ğ| Ö\n").unwrap();
        let edges: Vec<(&str, &str, Option<&str>)> = d.edges.iter().map(|e| (e.source.as_str(), e.target.as_str(), e.label.as_deref())).collect();
        assert!(edges.contains(&("Başla", "Bitir", None)));
        assert!(edges.contains(&("A", "B", None)));
        assert!(edges.contains(&("Ölç", "Şu", Some("evet ü"))));
        assert!(edges.contains(&("İ", "Ö", Some("ğ"))));
        assert_eq!(d.nodes.iter().find(|n| n.id == "B").map(|n| n.label.as_str()), Some("Çıkış"));
        let seq = parse("sequenceDiagram\n  participant Ş as Şule\n  Ş->>Ü: merhaba dünya\n").unwrap();
        assert_eq!(seq.edges[0].label.as_deref(), Some("merhaba dünya"));
    }

    #[test]
    fn other_notations_are_not_read() {
        assert!(parse("pie title x\n\"a\": 1").is_none());
        assert!(parse("").is_none());
    }
}
