//! Extra agent options of an automation, added to the agent's command line
//! for each fresh session it starts.
//!
//! Only options that choose a model or a reasoning effort are taken (and
//! Claude Code's `--add-dir` and Copilot's `--context`), so an automation
//! can never widen an agent's permissions or touch the prompt, resume and
//! session options Cosmo sets itself. Each agent's options are the ones its
//! own CLI documents. The text is split the way a shell would split it, but
//! nothing is expanded and no shell ever sees it: single quotes keep
//! everything, double quotes allow `\"` and `\\`, and shell syntax outside
//! quotes is refused so nobody expects it to work.

use crate::providers::AgentKind;

/// The longest text taken.
pub const MAX_BYTES: usize = 2048;

/// What an option sets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Sets {
    Model,
    Effort,
    /// May be given any number of times (folders, context sizes).
    More,
}

/// The values an option takes.
#[derive(Clone, Copy, Debug)]
enum Takes {
    Any,
    OneOf(&'static [&'static str]),
    /// `<prefix><something>`, e.g. Codex's `model_reasoning_effort=high`.
    Prefixed(&'static str),
}

#[derive(Clone, Copy, Debug)]
struct Flag {
    /// The spellings, the one shown first.
    names: &'static [&'static str],
    sets: Sets,
    takes: Takes,
    /// The example value in the placeholder.
    example: &'static str,
}

const fn flag(names: &'static [&'static str], sets: Sets, takes: Takes, example: &'static str) -> Flag {
    Flag { names, sets, takes, example }
}

const LEVELS: &[&str] = &["low", "medium", "high", "xhigh"];
const PI_LEVELS: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh"];

const CLAUDE: &[Flag] = &[flag(&["--model"], Sets::Model, Takes::Any, "opus"), flag(&["--effort"], Sets::Effort, Takes::Any, "high"), flag(&["--add-dir"], Sets::More, Takes::Any, "docs")];
const CODEX: &[Flag] = &[flag(&["-m", "--model"], Sets::Model, Takes::Any, "model-id"), flag(&["-c", "--config"], Sets::Effort, Takes::Prefixed("model_reasoning_effort="), "high")];
const COPILOT: &[Flag] = &[
    flag(&["--model"], Sets::Model, Takes::Any, "model-id"),
    flag(&["--reasoning-effort"], Sets::Effort, Takes::OneOf(LEVELS), "high"),
    flag(&["--context"], Sets::More, Takes::OneOf(&["default", "long_context"]), "default"),
];
const MODEL_AND_EFFORT: &[Flag] = &[flag(&["--model"], Sets::Model, Takes::Any, "model-id"), flag(&["--effort"], Sets::Effort, Takes::Any, "high")];
const CURSOR: &[Flag] = &[flag(&["-m", "--model"], Sets::Model, Takes::Any, "model-id")];
const GROK: &[Flag] = &[flag(&["-m", "--model"], Sets::Model, Takes::Any, "model-id"), flag(&["--effort", "--reasoning-effort"], Sets::Effort, Takes::Any, "high")];
const OMP: &[Flag] = &[flag(&["--model"], Sets::Model, Takes::Any, "model-id")];
const PI: &[Flag] = &[flag(&["--model"], Sets::Model, Takes::Any, "model-id"), flag(&["--thinking"], Sets::Effort, Takes::OneOf(PI_LEVELS), "high")];

/// The options `agent` takes, by its catalogue id; `None`: no extra options.
fn flags_of(agent: AgentKind) -> Option<&'static [Flag]> {
    let table: &[(&str, &[Flag])] = &[
        ("claude", CLAUDE),
        ("codex", CODEX),
        ("copilot", COPILOT),
        ("antigravity", MODEL_AND_EFFORT),
        ("codebuddy", MODEL_AND_EFFORT),
        ("cursor", CURSOR),
        ("grok", GROK),
        ("omp", OMP),
        ("pi", PI),
    ];
    let id = agent.spec().catalog_id;
    table.iter().find(|(k, _)| *k == id).map(|(_, f)| *f)
}

/// Whether `agent` takes extra options at all.
pub fn supported(agent: AgentKind) -> bool {
    flags_of(agent).is_some()
}

/// An example line of what `agent` takes, for the input's placeholder.
pub fn placeholder(agent: AgentKind) -> String {
    let Some(flags) = flags_of(agent) else { return String::new() };
    let mut words = vec![];
    for f in flags {
        let value = match f.takes {
            Takes::Prefixed(p) => format!("{p}{}", f.example),
            _ => f.example.to_string(),
        };
        words.push(format!("{} {value}", f.names[0]));
    }
    words.join(" ")
}

/// Characters that mean something to a shell, refused outside quotes.
const SHELL_SYNTAX: &[char] = &['|', '&', ';', '<', '>', '`', '$', '(', ')'];

/// Split `text` into words as a POSIX shell would, expanding nothing.
pub fn tokenize(text: &str) -> Result<Vec<String>, String> {
    #[derive(PartialEq)]
    enum In {
        Gap,
        Word,
        Single,
        Double,
    }
    let mut words = vec![];
    let mut word = String::new();
    let mut state = In::Gap;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        state = match (state, c) {
            (In::Single, '\'') | (In::Double, '"') => In::Word,
            (In::Single, c) => {
                word.push(c);
                In::Single
            }
            (In::Double, '\\') if matches!(chars.peek(), Some('"' | '\\')) => {
                word.extend(chars.next());
                In::Double
            }
            (In::Double, c) => {
                word.push(c);
                In::Double
            }
            (_, '\'') => In::Single,
            (_, '"') => In::Double,
            (In::Word, c) if c.is_whitespace() => {
                words.push(std::mem::take(&mut word));
                In::Gap
            }
            (In::Gap, c) if c.is_whitespace() => In::Gap,
            (_, c) if SHELL_SYNTAX.contains(&c) => return Err(format!("\"{c}\" belongs to a shell, and extra options are not run by one")),
            (_, c) => {
                word.push(c);
                In::Word
            }
        };
    }
    match state {
        In::Single => Err("a single quote is left open".into()),
        In::Double => Err("a double quote is left open".into()),
        In::Word => {
            words.push(word);
            Ok(words)
        }
        In::Gap => Ok(words),
    }
}

/// Extra options checked for an agent: the arguments to add, in order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Parsed {
    pub args: Vec<String>,
    /// The model they choose, if any.
    pub model: Option<String>,
    /// The effort they choose, if any.
    pub effort: Option<String>,
}

/// Check `text` for `agent`. Blank text is no extra options.
pub fn parse(agent: AgentKind, text: &str) -> Result<Parsed, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(Parsed::default());
    }
    if text.len() > MAX_BYTES {
        return Err(format!("Extra agent options can be at most {} KB long.", MAX_BYTES / 1024));
    }
    if text.chars().any(char::is_control) {
        return Err("Extra agent options must fit on one line, without control characters.".into());
    }
    let Some(flags) = flags_of(agent) else {
        return Err(format!("{} takes no extra options from automations.", agent.label()));
    };
    let menu = || flags.iter().map(|f| f.names.join(" / ")).collect::<Vec<_>>().join(", ");
    let words = tokenize(text).map_err(|e| format!("Extra agent options can't be read: {e}."))?;
    let mut out = Parsed::default();
    let mut rest = words.into_iter();
    while let Some(word) = rest.next() {
        if word == "--" {
            return Err("Extra agent options can't end the option list with \"--\".".into());
        }
        if !word.starts_with('-') {
            return Err(format!("\"{word}\" is not an option. For {} you can use: {}.", agent.label(), menu()));
        }
        let (name, attached) = match word.split_once('=') {
            Some((n, v)) if n.starts_with("--") => (n.to_string(), Some(v.to_string())),
            _ => (word, None),
        };
        let Some(f) = flags.iter().find(|f| f.names.contains(&name.as_str())) else {
            return Err(format!("{name} can't be set by an automation for {}. You can use: {}.", agent.label(), menu()));
        };
        let value = match attached {
            Some(v) => v,
            None => {
                let next = rest.next().filter(|v| matches!(f.takes, Takes::Prefixed(_)) || !v.starts_with('-'));
                next.ok_or_else(|| format!("{name} needs a value."))?
            }
        };
        if value.is_empty() {
            return Err(format!("{name} needs a value."));
        }
        match f.takes {
            Takes::Any => {}
            Takes::OneOf(allowed) if allowed.contains(&value.as_str()) => {}
            Takes::OneOf(allowed) => return Err(format!("{name} takes one of: {}.", allowed.join(", "))),
            Takes::Prefixed(p) if value.len() > p.len() && value.starts_with(p) => {}
            Takes::Prefixed(p) => return Err(format!("For {}, {name} may only set {p}<level>.", agent.label())),
        }
        let slot = match f.sets {
            Sets::Model => Some(&mut out.model),
            Sets::Effort => Some(&mut out.effort),
            Sets::More => None,
        };
        if let Some(slot) = slot {
            if slot.is_some() {
                return Err(format!("Extra agent options choose the {} twice.", if f.sets == Sets::Model { "model" } else { "effort" }));
            }
            *slot = Some(value.clone());
        }
        out.args.push(name);
        out.args.push(value);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn by_catalog(id: &str) -> AgentKind {
        AgentKind::all().find(|k| k.spec().catalog_id == id).unwrap()
    }

    #[test]
    fn words_split_like_a_shell_without_expansion() {
        assert_eq!(tokenize(r#"a 'b c' "d \"e\" \\ f" g'h'i"#).unwrap(), ["a", "b c", r#"d "e" \ f"#, "ghi"]);
        assert_eq!(tokenize(r"'C:\dir\x'").unwrap(), [r"C:\dir\x"]);
        assert_eq!(tokenize("''").unwrap(), [""]);
        assert_eq!(tokenize("  ").unwrap(), Vec::<String>::new());
        assert!(tokenize("'open").is_err() && tokenize("\"open").is_err());
        assert!(tokenize("a; b").is_err() && tokenize("$(x)").is_err());
        assert_eq!(tokenize("'$(x)'").unwrap(), ["$(x)"], "quoted, it is only text");
    }

    #[test]
    fn claude_code_takes_model_effort_and_folders() {
        let p = parse(AgentKind::CLAUDE_CODE, "--model opus --effort=high --add-dir 'C:\\my docs' --add-dir src").unwrap();
        assert_eq!(p.args, ["--model", "opus", "--effort", "high", "--add-dir", "C:\\my docs", "--add-dir", "src"]);
        assert_eq!((p.model.as_deref(), p.effort.as_deref()), (Some("opus"), Some("high")));
        assert_eq!(parse(AgentKind::CLAUDE_CODE, "   ").unwrap(), Parsed::default());
    }

    #[test]
    fn anything_else_is_refused() {
        let no = |t: &str| parse(AgentKind::CLAUDE_CODE, t).unwrap_err();
        assert!(no("--dangerously-skip-permissions").contains("can't be set"));
        assert!(no("--resume abc").contains("can't be set"));
        assert!(no("--permission-mode plan").contains("can't be set"));
        assert!(no("opus").contains("not an option"));
        assert!(no("--model").contains("needs a value"));
        assert!(no("--model --effort high").contains("needs a value"));
        assert!(no("--model=").contains("needs a value"));
        assert!(no("--model a --model b").contains("twice"));
        assert!(no("--model x -- --resume").contains("--"));
        assert!(no("--model x | sh").contains("shell"));
        assert!(no(&format!("--model {}", "x".repeat(MAX_BYTES))).contains("KB"));
        assert!(no("--model a\nb").contains("one line"));
    }

    #[test]
    fn codex_and_copilot_values_are_checked() {
        let p = parse(AgentKind::CODEX, "-m gpt-5 -c model_reasoning_effort=high").unwrap();
        assert_eq!(p.args, ["-m", "gpt-5", "-c", "model_reasoning_effort=high"]);
        assert!(parse(AgentKind::CODEX, "-c sandbox_mode=danger-full-access").is_err());
        assert!(parse(AgentKind::CODEX, "-c model_reasoning_effort=").is_err());
        let copilot = by_catalog("copilot");
        assert!(parse(copilot, "--reasoning-effort xhigh --context long_context").is_ok());
        assert!(parse(copilot, "--reasoning-effort extreme").unwrap_err().contains("one of"));
        assert!(parse(by_catalog("pi"), "--thinking off").is_ok());
    }

    #[test]
    fn agents_without_a_list_take_nothing() {
        let aider = by_catalog("aider");
        assert!(!supported(aider) && supported(AgentKind::CLAUDE_CODE));
        assert!(parse(aider, "--model x").unwrap_err().contains("takes no extra options"));
        assert!(parse(aider, "").is_ok());
        assert_eq!(placeholder(aider), "");
        assert_eq!(placeholder(AgentKind::CLAUDE_CODE), "--model opus --effort high --add-dir docs");
        assert_eq!(placeholder(AgentKind::CODEX), "-m model-id -c model_reasoning_effort=high");
    }
}
