//! A model summary pasted from torchinfo.summary(), torchsummary.summary()
//! or Keras model.summary() → `nn-architecture` with the layers, their
//! output shapes and parameter counts. Nothing is executed; what the text
//! does not say stays unknown (null). torchinfo's nested modules become
//! `block` frames; Keras' "Connected to" column gives the edges (an `Add`
//! fed from further up is a skip link), else the layers in order.

use crate::diagrams::{Diagram, Edge, ModelInfo, Node, NodeData, Num, Tri, unique_id};
use regex::Regex;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SummaryFormat {
    Torchinfo,
    Torchsummary,
    Keras,
}

impl SummaryFormat {
    pub fn name(self) -> &'static str {
        match self {
            SummaryFormat::Torchinfo => "torchinfo",
            SummaryFormat::Torchsummary => "torchsummary",
            SummaryFormat::Keras => "Keras model.summary()",
        }
    }
}

pub struct ParsedSummary {
    pub format: SummaryFormat,
    pub diagram: Diagram,
    pub layers: usize,
}

#[derive(Clone, Debug)]
struct Row {
    name: String,
    ty: String,
    label: String,
    depth: usize,
    shape: Option<String>,
    /// Some(Some(n)) count; Some(None) unknown; None = "--" (none)
    params: Option<Option<f64>>,
    inputs: Vec<String>,
}

fn re(s: &str) -> Regex {
    Regex::new(s).expect("summary regex")
}

fn connection() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r"([A-Za-z_][\w./-]*)\[\d+\]\[\d+\]"))
}

fn index_re() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| re(r":\s*(\d+)-(\d+)\s*$"))
}

fn close_at(s: &[char], i: usize) -> Option<usize> {
    let mut stack: Vec<char> = vec![];
    for (k, &c) in s.iter().enumerate().skip(i) {
        if c == '[' || c == '(' {
            stack.push(if c == '[' { ']' } else { ')' });
        } else if c == ']' || c == ')' {
            if stack.pop() != Some(c) {
                return None;
            }
            if stack.is_empty() {
                return Some(k);
            }
        }
    }
    None
}

/// Shape groups in a line: "[1, 64, 112, 112]", "(None, 26, 26, 32)", "[-1, 10]" (char indices).
fn shapes_in(s: &[char]) -> Vec<(usize, usize, String)> {
    let mut out = vec![];
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        if c != '[' && c != '(' {
            i += 1;
            continue;
        }
        if i > 0 && (s[i - 1].is_alphanumeric() || matches!(s[i - 1], '_' | ']' | '\'' | '"')) {
            i += 1;
            continue;
        }
        let rest: String = s[i..(i + 8).min(s.len())].iter().collect();
        let after = rest[1..].trim_start();
        let looks = match c {
            '[' => after.starts_with('(') || after.starts_with("None") || after.starts_with('-') || after.starts_with('?') || after.starts_with(']') || after.chars().next().is_some_and(|x| x.is_ascii_digit()),
            '(' => after.starts_with("None") || after.starts_with('-') || after.starts_with('?') || after.starts_with(')') || after.chars().next().is_some_and(|x| x.is_ascii_digit()),
            _ => false,
        };
        if looks && let Some(end) = close_at(s, i) {
            out.push((i, end, s[i..=end].iter().collect()));
            i = end + 1;
            continue;
        }
        i += 1;
    }
    out
}

fn unwrap_shape(shape: &str) -> String {
    let t = shape.trim();
    let inner = t.strip_prefix('[').and_then(|x| x.strip_suffix(']')).map(str::trim);
    let s = match inner {
        Some(i) if i.starts_with('(') && i.ends_with(')') && !i[1..].contains('(') => i,
        _ => t,
    };
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn count(tok: Option<&str>) -> Option<Option<f64>> {
    let Some(t) = tok else { return Some(None) };
    if !t.is_empty() && t.chars().all(|c| c == '-') {
        return None;
    }
    if !t.is_empty() && t.chars().all(|c| c.is_ascii_digit() || c == ',') {
        return Some(t.replace(',', "").parse().ok());
    }
    Some(None)
}

fn name_parts(raw: &str, format: SummaryFormat) -> (String, String) {
    let name = index_re().replace(raw, "").trim().to_string();
    static R: OnceLock<Regex> = OnceLock::new();
    if let Some(m) = R.get_or_init(|| re(r"^(.*?)\s*\(([A-Za-z_][\w.]*)\)?\s*$")).captures(&name)
        && !m[1].is_empty()
    {
        return (m[2].to_string(), m[1].to_string());
    }
    if format == SummaryFormat::Torchsummary {
        static D: OnceLock<Regex> = OnceLock::new();
        let t = D.get_or_init(|| re(r"-\d+$")).replace(&name, "").to_string();
        return (t.clone(), t);
    }
    (name.clone(), name)
}

fn detect(text: &str) -> Option<SummaryFormat> {
    static R: OnceLock<[Regex; 6]> = OnceLock::new();
    let [boxed, none, model, depth, tree, torchsum] = R.get_or_init(|| {
        [re(r"┃\s*Layer \(type"), re(r"\(None\b"), re(r#"(?m)^\s*Model: ""#), re(r"Layer \(type:depth-idx\)"), re(r"[├└]─"), re(r"\[-1,")]
    });
    if boxed.is_match(text) || none.is_match(text) || model.is_match(text) {
        return Some(SummaryFormat::Keras);
    }
    if depth.is_match(text) || tree.is_match(text) {
        return Some(SummaryFormat::Torchinfo);
    }
    if text.contains("Layer (type)") && torchsum.is_match(text) {
        return Some(SummaryFormat::Torchsummary);
    }
    if text.contains("Layer (type)") {
        return Some(SummaryFormat::Keras);
    }
    None
}

fn boxed_rows(lines: &[&str]) -> Vec<Row> {
    let mut rows: Vec<Row> = vec![];
    for line in lines {
        let t = line.trim();
        if !t.starts_with('│') {
            continue;
        }
        let cells: Vec<String> = t.split('│').map(|c| c.trim().to_string()).collect();
        if cells.len() < 5 {
            continue;
        }
        let cells = &cells[1..cells.len() - 1];
        let (name, shape, params) = (cells[0].clone(), cells[1].clone(), cells[2].clone());
        let conn = cells.get(3).cloned().unwrap_or_default();
        let inputs: Vec<String> = connection().captures_iter(&conn).map(|m| m[1].to_string()).collect();
        if name.is_empty() || (shape.is_empty() && params.is_empty() && !rows.is_empty()) {
            let Some(last) = rows.last_mut() else { continue };
            last.inputs.extend(inputs);
            if !name.is_empty() {
                last.name = format!("{} {name}", last.name);
                let (ty, label) = name_parts(&last.name, SummaryFormat::Keras);
                last.ty = ty;
                last.label = label;
            }
            continue;
        }
        let (ty, label) = name_parts(&name, SummaryFormat::Keras);
        rows.push(Row { name, ty, label, depth: 0, shape: (!shape.is_empty()).then(|| unwrap_shape(&shape)), params: count(params.split_whitespace().next()), inputs });
    }
    rows
}

fn aligned_rows(lines: &[&str], format: SummaryFormat) -> (Vec<Row>, Option<String>) {
    static R: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (sep, skip, tree_prefix, dashes) = R.get_or_init(|| {
        (
            re(r"^[\s=_\-━─┏┓┗┛┡┩┣┫╇┳┻┼┬┴╋├┤└┘┌┐+]*$"),
            re(r"(?i)^\s*(Total|Trainable|Non-trainable|Input size|Forward/backward|Params size|Estimated Total|Model:)"),
            re(r"^[\s│|├└─+`\\-]*"),
            re(r"\s--(\s|$)"),
        )
    });
    let mut rows: Vec<Row> = vec![];
    let mut root_shape: Option<String> = None;
    let header = lines.iter().find(|l| l.contains("Output Shape")).copied().unwrap_or("");
    let out_col = if header.is_empty() {
        0
    } else {
        let before = &header[..header.find("Output Shape").unwrap_or(0)];
        before.matches("Input Shape").count() + before.matches("Kernel Shape").count()
    };
    let mut seen_header = header.is_empty();
    let mut prefix_width = 0usize;
    for raw in lines {
        let line = raw.replace('\t', "    ");
        if !seen_header {
            if line == header {
                seen_header = true;
            }
            continue;
        }
        if line.trim().is_empty() || sep.is_match(&line) || skip.is_match(&line) {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        let shapes = shapes_in(&chars);
        let name_end = shapes.first().map(|s| s.0).unwrap_or_else(|| dashes.find(&line).map(|m| line[..m.start()].chars().count()).unwrap_or(chars.len()));
        let head: String = chars[..name_end].iter().collect();
        let index = index_re().captures(head.trim_end());
        let tree = format == SummaryFormat::Torchinfo && (line.contains("├─") || line.contains("└─"));
        if shapes.is_empty() && index.is_none() && !tree {
            let more: Vec<String> = connection().captures_iter(&line).map(|m| m[1].to_string()).collect();
            if let (false, Some(last)) = (more.is_empty(), rows.last_mut()) {
                last.inputs.extend(more);
            }
            continue;
        }
        let shape = shapes.get(out_col.min(shapes.len().saturating_sub(1)));
        let prefix = tree_prefix.find(&line).map(|m| m.as_str().chars().count()).unwrap_or(0);
        let name: String = chars[prefix.min(name_end)..name_end].iter().collect::<String>().trim().to_string();
        if name.is_empty() {
            continue;
        }
        let after: String = match shape {
            Some(s) => chars[(s.1 + 1).min(chars.len())..].iter().collect(),
            None => chars[name_end..].iter().collect(),
        };
        let params = count(after.split_whitespace().next());
        let conn: Vec<String> = connection().captures_iter(&after).map(|m| m[1].to_string()).collect();
        let mut depth = 0;
        if let Some(ix) = &index {
            depth = ix[1].parse().unwrap_or(0);
        } else if format == SummaryFormat::Torchinfo && prefix > 0 {
            if prefix_width == 0 {
                prefix_width = prefix;
            }
            depth = ((prefix as f32 / prefix_width as f32).round() as usize).max(1);
        }
        if format == SummaryFormat::Torchinfo && index.is_none() && !tree && rows.is_empty() && root_shape.is_none() {
            root_shape = Some(shape.map(|s| s.2.clone()).unwrap_or_default()).filter(|s| !s.is_empty());
            continue;
        }
        let (ty, label) = name_parts(&name, format);
        rows.push(Row { name, ty, label, depth, shape: shape.map(|s| unwrap_shape(&s.2)), params, inputs: conn });
    }
    (rows, root_shape)
}

/// Reads a pasted model summary; None when no layer row is found.
pub fn parse_model_summary(text: &str) -> Option<ParsedSummary> {
    let format = detect(text)?;
    let clean = text.replace('\r', "");
    let lines: Vec<&str> = clean.split('\n').collect();
    let (rows, root_shape) = if text.contains('┃') { (boxed_rows(&lines), None) } else { aligned_rows(&lines, format) };
    if rows.is_empty() {
        return None;
    }
    let mut taken: HashSet<String> = HashSet::new();
    let ids: Vec<String> = rows
        .iter()
        .map(|r| {
            let id = unique_id(&r.label, &taken);
            taken.insert(id.clone());
            id
        })
        .collect();
    let is_frame: Vec<bool> = (0..rows.len()).map(|i| format == SummaryFormat::Torchinfo && i + 1 < rows.len() && rows[i + 1].depth > rows[i].depth).collect();
    let mut children: HashMap<usize, Vec<String>> = HashMap::new();
    let mut stack: Vec<usize> = vec![];
    for (i, r) in rows.iter().enumerate() {
        while stack.last().is_some_and(|&p| rows[p].depth >= r.depth) {
            stack.pop();
        }
        if let Some(&p) = stack.last() {
            children.entry(p).or_default().push(ids[i].clone());
        }
        if is_frame[i] {
            stack.push(i);
        }
    }
    let nodes: Vec<Node> = rows
        .iter()
        .enumerate()
        .map(|(i, r)| {
            if is_frame[i] {
                Node {
                    id: ids[i].clone(),
                    node_type: "block".into(),
                    label: r.label.clone(),
                    data: NodeData { layer: Some(r.ty.clone()), contains: Some(children.get(&i).cloned().unwrap_or_default()), ..Default::default() },
                    ..Default::default()
                }
            } else {
                Node {
                    id: ids[i].clone(),
                    node_type: "layer".into(),
                    label: r.label.clone(),
                    data: NodeData {
                        layer: Some(r.ty.clone()),
                        out_shape: Tri::from_opt(r.shape.clone()),
                        param_count: match r.params {
                            None => Tri::Val(Num(0.)),
                            Some(Some(n)) => Tri::Val(Num(n)),
                            Some(None) => Tri::Null,
                        },
                        ..Default::default()
                    },
                    ..Default::default()
                }
            }
        })
        .collect();
    let leaves: Vec<usize> = (0..rows.len()).filter(|&i| !is_frame[i]).collect();
    let mut edges: Vec<Edge> = vec![];
    let mut edge_ids: HashSet<String> = taken.clone();
    let mut add = |s: &str, t: &str, ty: &str, edges: &mut Vec<Edge>| {
        let id = unique_id(&format!("e-{s}-{t}"), &edge_ids);
        edge_ids.insert(id.clone());
        edges.push(Edge { id, source: s.into(), target: t.into(), edge_type: ty.into(), ..Default::default() });
    };
    let by_name: HashMap<&str, &str> = rows.iter().enumerate().map(|(i, r)| (r.label.as_str(), ids[i].as_str())).collect();
    if leaves.iter().any(|&i| !rows[i].inputs.is_empty()) {
        for (k, &i) in leaves.iter().enumerate() {
            let prev = if k > 0 { Some(ids[leaves[k - 1]].as_str()) } else { None };
            let mut seen = HashSet::new();
            for name in &rows[i].inputs {
                if !seen.insert(name.clone()) {
                    continue;
                }
                let Some(&src) = by_name.get(name.as_str()) else { continue };
                if src == ids[i] {
                    continue;
                }
                let residual = Some(src) != prev && rows[i].ty.eq_ignore_ascii_case("add");
                add(src, &ids[i], if residual { "skip" } else { "forward" }, &mut edges);
            }
        }
    } else {
        for k in 1..leaves.len() {
            add(&ids[leaves[k - 1]], &ids[leaves[k]], "forward", &mut edges);
        }
    }
    static T: OnceLock<(Regex, Regex, Regex)> = OnceLock::new();
    let (total, trainable, macs) = T.get_or_init(|| (re(r"(?i)Total params:\s*([\d,]+)"), re(r"(?i)Trainable params:\s*([\d,]+)"), re(r"(?i)Total mult-adds \((\w+)\):\s*([\d.,]+)")));
    let grab = |r: &Regex| r.captures(text).and_then(|c| c[1].replace(',', "").parse::<f64>().ok()).map(Num);
    let input = leaves.iter().find(|&&i| {
        let t = rows[i].ty.to_ascii_lowercase();
        t == "input" || t == "inputlayer"
    });
    let mut model = ModelInfo {
        tech: Some(if format == SummaryFormat::Keras { "Keras".into() } else { "PyTorch".into() }),
        input_shape: Tri::from_opt(input.and_then(|&i| rows[i].shape.clone())),
        output_shape: Tri::from_opt(root_shape.map(|s| unwrap_shape(&s)).or_else(|| leaves.last().and_then(|&i| rows[i].shape.clone()))),
        total_params: Tri::from_opt(grab(total)),
        trainable_params: Tri::from_opt(grab(trainable)),
        source: Some("summary".into()),
        ..Default::default()
    };
    if let Some(m) = macs.captures(text) {
        model.flops = Tri::Val(Value::String(format!("{} {}MACs", &m[2], &m[1])));
    }
    let layers = leaves.len();
    Some(ParsedSummary {
        format,
        layers,
        diagram: Diagram { kind: "nn-architecture".into(), nodes, edges, model: Some(model), meta: Some(serde_json::json!({ "generatedBy": "cosmo-editor" })), ..Default::default() },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn torchinfo_blocks_and_counts() {
        let s = "==========================================================================================
Layer (type:depth-idx)                   Output Shape              Param #
==========================================================================================
ResNet                                   [1, 1000]                 --
├─Conv2d: 1-1                            [1, 64, 112, 112]         9,408
├─Sequential: 1-2                        [1, 64, 56, 56]           --
│    └─BasicBlock: 2-1                   [1, 64, 56, 56]           73,984
├─Linear: 1-3                            [1, 1000]                 513,000
==========================================================================================
Total params: 596,392
Trainable params: 596,392
Total mult-adds (G): 1.81
";
        let p = parse_model_summary(s).unwrap();
        assert_eq!(p.format, SummaryFormat::Torchinfo);
        let seq = p.diagram.nodes.iter().find(|n| n.node_type == "block").expect("block");
        assert_eq!(seq.data.contains.as_ref().map(|c| c.len()), Some(1));
        let conv = p.diagram.nodes.iter().find(|n| n.data.layer.as_deref() == Some("Conv2d")).unwrap();
        assert_eq!(conv.data.param_count, Tri::Val(Num(9408.)));
        let m = p.diagram.model.unwrap();
        assert_eq!(m.output_shape, Tri::Val("[1, 1000]".into()));
        assert_eq!(m.total_params, Tri::Val(Num(596392.)));
    }

    #[test]
    fn keras_connected_to_gives_skip_links() {
        let s = r#"Model: "res"
__________________________________________________________________________________________________
 Layer (type)                   Output Shape         Param #     Connected to
==================================================================================================
 input_1 (InputLayer)           [(None, 32)]         0           []
 dense (Dense)                  (None, 32)           1056        ['input_1[0][0]']
 add (Add)                      (None, 32)           0           ['dense[0][0]', 'input_1[0][0]']
==================================================================================================
Total params: 1,056
"#;
        let p = parse_model_summary(s).unwrap();
        assert_eq!(p.format, SummaryFormat::Keras);
        assert!(p.diagram.edges.iter().any(|e| e.edge_type == "skip" && e.source == "input_1"));
        assert_eq!(p.diagram.model.unwrap().input_shape, Tri::Val("(None, 32)".into()));
    }
}
