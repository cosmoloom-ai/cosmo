//! Model architecture diagrams (`nn-architecture`): layer families for the
//! drawing, short parameter texts, parameter totals.

use super::scene::Ink;
use super::{Diagram, ModelInfo, Node, Num, Tri};
use regex::Regex;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Io,
    Conv,
    Dense,
    Norm,
    Act,
    Pool,
    Reg,
    Embed,
    Rnn,
    Attn,
    Merge,
    Reshape,
    Prep,
    Estimator,
    Block,
    Custom,
}

fn rules() -> &'static [(Family, Regex)] {
    static R: OnceLock<Vec<(Family, Regex)>> = OnceLock::new();
    R.get_or_init(|| {
        let r = |s: &str| Regex::new(&format!("(?i){s}")).expect("family regex");
        vec![
            (Family::Io, r(r"^(input(layer)?|output|placeholder)$")),
            (Family::Attn, r(r"attention|^transformer(encoder|decoder)?(layer)?$|^mha$|^sdpa$")),
            (Family::Rnn, r(r"^(bi)?(lstm|gru|rnn|simplernn|convlstm\d?d?)(cell)?$|^bidirectional$")),
            (Family::Embed, r(r"embed|positional|^patch")),
            (Family::Norm, r(r"norm")),
            (Family::Conv, r(r"conv|^depthwise|^separable")),
            (Family::Pool, r(r"pool")),
            (Family::Reg, r(r"^(dropout\d?d?|alphadropout|spatialdropout\d?d?|droppath|stochasticdepth|gaussiannoise|gaussiandropout|activityregularization)$")),
            (
                Family::Act,
                r(r"^(relu\d?|leakyrelu|prelu|elu|selu|celu|gelu|silu|swish|mish|sigmoid|hardsigmoid|tanh|hardtanh|softmax|logsoftmax|softplus|softsign|activation|hardswish|glu|threshold)$"),
            ),
            (Family::Merge, r(r"^(add|concat(enate)?|cat|multiply|mul|subtract|average|maximum|minimum|dot|stack|residual)$")),
            (
                Family::Reshape,
                r(r"^(flatten|unflatten|reshape|permute|view|squeeze|unsqueeze|transpose|repeatvector|cropping\d?d?|zeropadding\d?d?|identity|lambda|upsampl\w*|resizing|rescaling|normalization_?layer)$"),
            ),
            (Family::Dense, r(r"^(linear|dense|bilinear|lazylinear|einsumdense|fc)$")),
            (
                Family::Prep,
                r(r"^(columntransformer|featureunion|pipeline|standardscaler|minmaxscaler|maxabsscaler|robustscaler|normalizer|binarizer|onehotencoder|ordinalencoder|labelencoder|targetencoder|simpleimputer|knnimputer|iterativeimputer|polynomialfeatures|splinetransformer|functiontransformer|kbinsdiscretizer|powertransformer|quantiletransformer|pca|truncatedsvd|kernelpca|nmf|tfidfvectorizer|countvectorizer|hashingvectorizer|tfidftransformer|selectkbest|selectfrommodel|variancethreshold|rfe|rfecv|smote)$"),
            ),
            (
                Family::Estimator,
                r(r"(regression|regressor|classifier|^svc$|^svr$|^linearsvc$|^nusvc$|^kmeans$|^dbscan$|^lasso$|^ridge$|^elasticnet$|^gaussiannb$|^multinomialnb$|^bernoullinb$|^xgb|^lgbm|^catboost|^isolationforest$|^gaussianmixture$|^agglomerativeclustering$)"),
            ),
        ]
    })
}

/// The family a layer type belongs to (colour and icon).
pub fn family(n: &Node) -> Family {
    let name = n.data.layer.as_deref().unwrap_or("").trim();
    if n.node_type == "block" && name.is_empty() {
        return Family::Block;
    }
    let last = name.rsplit('.').next().unwrap_or("");
    for (fam, re) in rules() {
        if re.is_match(last) {
            return *fam;
        }
    }
    if n.node_type == "block" { Family::Block } else { Family::Custom }
}

pub fn family_ink(f: Family) -> Ink {
    match f {
        Family::Io | Family::Merge => Ink::Fg2,
        Family::Conv | Family::Estimator | Family::Block => Ink::Accent,
        Family::Dense => Ink::Blue,
        Family::Norm | Family::Reg | Family::Reshape => Ink::Violet,
        Family::Act | Family::Pool => Ink::Ok,
        Family::Embed | Family::Prep => Ink::Warn,
        Family::Rnn | Family::Attn => Ink::Orange,
        Family::Custom => Ink::Fg3,
    }
}

pub fn family_icon(f: Family) -> &'static str {
    match f {
        Family::Io => "arrow-down-to-line",
        Family::Conv => "grid-3x3",
        Family::Dense => "network",
        Family::Norm => "sliders-horizontal",
        Family::Act => "zap",
        Family::Pool => "shrink",
        Family::Reg => "dices",
        Family::Embed => "binary",
        Family::Rnn => "repeat",
        Family::Attn => "scan-eye",
        Family::Merge => "combine",
        Family::Reshape => "rows-3",
        Family::Prep => "funnel",
        Family::Estimator => "target",
        Family::Block => "layers",
        Family::Custom => "box",
    }
}

fn short(k: &str) -> &str {
    match k {
        "in_channels" | "in_features" | "input_dim" | "input_size" => "in",
        "out_channels" | "out_features" | "output_dim" => "out",
        "kernel_size" => "k",
        "stride" | "strides" => "s",
        "padding" => "p",
        "dilation" => "d",
        "num_features" => "n",
        "normalized_shape" => "shape",
        "num_embeddings" => "vocab",
        "embedding_dim" | "embed_dim" => "dim",
        "hidden_size" => "hidden",
        "num_layers" => "layers",
        "num_heads" => "heads",
        "key_dim" => "key",
        "activation" => "act",
        "pool_size" => "pool",
        "rate" => "p",
        k => k,
    }
}

fn fmt_value(v: &Value) -> String {
    match v {
        Value::Null => "?".into(),
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Array(a) => format!("({})", a.iter().map(fmt_value).collect::<Vec<_>>().join(", ")),
        Value::Object(_) => v.to_string(),
    }
}

/// "out=64 · k=3 · s=2" — the layer's hyper-parameters as one short text.
pub fn params_text(p: Option<&Map<String, Value>>, max: usize) -> String {
    let Some(p) = p else { return String::new() };
    let mut shown: Vec<String> = p.iter().take(max).map(|(k, v)| format!("{}={}", short(k), fmt_value(v))).collect();
    if p.len() > max {
        shown.push(format!("+{}", p.len() - max));
    }
    shown.join(" · ")
}

/// 9408 → "9.4K", 11689512 → "11.7M".
pub fn format_count(n: Option<f64>) -> Option<String> {
    let n = n.filter(|v| v.is_finite())?;
    let a = n.abs();
    let fix = |v: f64| -> String {
        if v >= 100. {
            format!("{v:.0}")
        } else if v >= 10. {
            let s = format!("{v:.1}");
            s.trim_end_matches(".0").to_string()
        } else {
            let s = format!("{v:.2}");
            s.trim_end_matches('0').trim_end_matches('.').to_string()
        }
    };
    Some(if a >= 1e9 {
        format!("{}B", fix(n / 1e9))
    } else if a >= 1e6 {
        format!("{}M", fix(n / 1e6))
    } else if a >= 1e3 {
        format!("{}K", fix(n / 1e3))
    } else {
        super::fmt_num(n)
    })
}

/// "×3", "×N"; None when the block is not repeated.
pub fn repeat_text(r: Option<&Value>) -> Option<String> {
    match r? {
        Value::Null => None,
        Value::Number(n) if n.as_f64() == Some(1.) => None,
        Value::String(s) if s.is_empty() => None,
        Value::Number(n) => Some(format!("×{n}")),
        Value::String(s) => Some(format!("×{s}")),
        v => Some(format!("×{v}")),
    }
}

/// "key = value" per line.
pub fn params_to_lines(p: Option<&Map<String, Value>>) -> String {
    p.map(|p| {
        p.iter()
            .map(|(k, v)| {
                let v = match v {
                    Value::Null => "null".to_string(),
                    Value::String(s) => s.clone(),
                    v => v.to_string(),
                };
                format!("{k} = {v}")
            })
            .collect::<Vec<_>>()
            .join("\n")
    })
    .unwrap_or_default()
}

pub fn lines_to_params(text: &str) -> Option<Map<String, Value>> {
    let mut out = Map::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let Some(at) = line.find(['=', ':']) else { continue };
        let k = line[..at].trim();
        if k.is_empty() {
            continue;
        }
        out.insert(k.to_string(), scalar(&line[at + 1..]));
    }
    (!out.is_empty()).then_some(out)
}

/// A written value as JSON: 64 → 64, "true" → true, "null" → null, "'same'" → "same".
pub fn scalar(v: &str) -> Value {
    let s = v.trim().trim_end_matches(',');
    if let Ok(i) = s.parse::<i64>() {
        return Value::from(i);
    }
    if s.chars().any(|c| c.is_ascii_digit()) && !s.contains(' ') && let Ok(f) = s.parse::<f64>() {
        return Value::from(f);
    }
    match s.to_ascii_lowercase().as_str() {
        "true" => return Value::Bool(true),
        "false" => return Value::Bool(false),
        "null" | "none" => return Value::Null,
        _ => {}
    }
    let unq = if s.len() >= 2 && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\''))) { &s[1..s.len() - 1] } else { s };
    Value::String(unq.to_string())
}

/// "1,234,567" / "1.2M" / "" → a whole number or None.
pub fn parse_count(text: &str) -> Option<f64> {
    let s: String = text.trim().chars().filter(|c| !matches!(c, ',' | '_' | ' ')).collect();
    if s.is_empty() {
        return None;
    }
    let (num, mult) = match s.chars().last()?.to_ascii_lowercase() {
        'k' => (&s[..s.len() - 1], 1e3),
        'm' => (&s[..s.len() - 1], 1e6),
        'b' => (&s[..s.len() - 1], 1e9),
        _ => (&s[..], 1.),
    };
    num.parse::<f64>().ok().map(|v| (v * mult).round())
}

#[derive(Clone, Debug, Default)]
pub struct ParamSum {
    pub total: f64,
    pub unknown: usize,
    pub layers: usize,
    pub written: usize,
}

/// Parameters of the drawn layers (× the repeats of the blocks around them).
pub fn sum_params(d: &Diagram) -> ParamSum {
    let by_id: HashMap<&str, &Node> = d.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut parent: HashMap<&str, &str> = HashMap::new();
    for n in d.nodes.iter().filter(|n| n.node_type == "block") {
        for c in n.data.contains.iter().flatten() {
            if by_id.contains_key(c.as_str()) && *c != n.id && !parent.contains_key(c.as_str()) {
                parent.insert(c.as_str(), n.id.as_str());
            }
        }
    }
    let mut out = ParamSum::default();
    for n in &d.nodes {
        let frame = n.node_type == "block" && n.data.contains.iter().flatten().any(|c| by_id.contains_key(c.as_str()));
        if (n.node_type != "layer" && n.node_type != "block") || frame {
            continue;
        }
        out.layers += 1;
        let mut mult = 1.;
        let mut symbolic = false;
        let mut reps: Vec<Option<&Value>> = vec![if n.node_type == "block" { n.data.repeat.as_ref() } else { None }];
        let mut seen = HashSet::new();
        let mut p = parent.get(n.id.as_str()).copied();
        while let Some(x) = p {
            if !seen.insert(x) {
                break;
            }
            reps.push(by_id.get(x).and_then(|b| b.data.repeat.as_ref()));
            p = parent.get(x).copied();
        }
        for r in reps.into_iter().flatten().filter(|r| !r.is_null()) {
            match r.as_f64() {
                Some(v) if v >= 1. && v.fract() == 0. => mult *= v,
                _ => symbolic = true,
            }
        }
        match &n.data.param_count {
            Tri::Absent => out.unknown += 1,
            Tri::Null => {
                out.written += 1;
                out.unknown += 1;
            }
            Tri::Val(Num(c)) => {
                out.written += 1;
                if symbolic {
                    out.unknown += 1;
                } else {
                    out.total += c * mult;
                }
            }
        }
    }
    out
}

pub struct ModelView {
    pub model: ModelInfo,
    pub sum: ParamSum,
    pub mismatch: bool,
    pub counted: bool,
}

/// The model summary to show: the file's `model` with the drawn layers' sum.
pub fn model_view(d: &Diagram) -> ModelView {
    let model = d.model.clone().unwrap_or_default();
    let sum = sum_params(d);
    let total = model.total_params.get().map(|n| n.0);
    let mismatch = total.is_some_and(|t| sum.layers > 0 && sum.unknown == 0 && sum.total != t);
    let counted = !model.total_params.is_absent() || sum.written > 0;
    ModelView { model, sum, mismatch, counted }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn families_and_counts() {
        let layer = |t: &str| Node { node_type: "layer".into(), data: super::super::NodeData { layer: Some(t.into()), ..Default::default() }, ..Default::default() };
        assert_eq!(family(&layer("nn.Conv2d")), Family::Conv);
        assert_eq!(family(&layer("MultiheadAttention")), Family::Attn);
        assert_eq!(family(&layer("StandardScaler")), Family::Prep);
        assert_eq!(format_count(Some(11689512.)).as_deref(), Some("11.7M"));
        assert_eq!(format_count(Some(9408.)).as_deref(), Some("9.41K"));
        assert_eq!(parse_count("1.2M"), Some(1_200_000.));
    }
}
