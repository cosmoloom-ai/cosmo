//! Local coding sessions. The bundled CLI owns the conversation and the
//! desktop follows its per-run journal, including across a window restart.
//!
//! Answers stream: the journal gets the reply (and the model's thinking) as
//! it grows, so the chat fills in while the model writes. Before each
//! request the conversation is fitted to the model's context window
//! ([`Session::fit`]): older exchanges go first, then long tool outputs of
//! the current turn are cut, instead of Ollama silently cutting the start
//! (the instructions and the tools). What needs approval follows the
//! session's permission mode ([`Access`]).
use super::{ChatItem, ChatOp, ReaderContext, Signal, SourceReader, transcripts::Emit};
use crate::{bus, store::Store};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

fn server(port: u16) -> String {
    format!("http://127.0.0.1:{port}/api")
}

fn client(seconds: u64) -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(3)).timeout(Duration::from_secs(seconds)).build()
}

/// For a streamed answer: no limit on the whole answer, only on the wait
/// for its next piece (the first can take a while: the model loads).
fn stream_client() -> ureq::Agent {
    ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(3)).timeout_read(Duration::from_secs(300)).build()
}

pub fn local_tag(name: &str) -> bool {
    !name.is_empty() && !name.ends_with(":cloud") && !name.ends_with("-cloud")
}

pub fn tags(port: u16) -> Result<Vec<String>> {
    let data: Value = client(10).get(&format!("{}/tags", server(port))).call()?.into_json()?;
    Ok(data["models"]
        .as_array()
        .context("Missing Ollama model list")?
        .iter()
        .filter(|m| m["remote_host"].as_str().is_none_or(str::is_empty))
        .filter_map(|m| m["name"].as_str())
        .filter(|s| local_tag(s))
        .map(str::to_owned)
        .collect())
}

/// Context window used when the model sets none of its own (Ollama's own
/// default is smaller than a coding session needs).
const DEFAULT_CONTEXT: u64 = 8192;

/// How much of a conversation the model sees, in tokens, and the `num_ctx`
/// to ask for (`None`: the model's own setting stands).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Window {
    tokens: usize,
    num_ctx: Option<usize>,
}

impl Window {
    /// From `/api/show`: the context the server runs the model with, else a
    /// `num_ctx` its Modelfile sets, else [`DEFAULT_CONTEXT`] (at most what
    /// the model was trained for), which is then asked for.
    fn of(show: &Value) -> Window {
        let own = show["serving_context_length"].as_u64().or_else(|| {
            show["parameters"].as_str()?.lines().find_map(|l| {
                let mut words = l.split_whitespace();
                (words.next() == Some("num_ctx")).then(|| words.next()?.parse().ok()).flatten()
            })
        });
        if let Some(n) = own.filter(|&n| n > 0) {
            return Window { tokens: n as usize, num_ctx: None };
        }
        let trained = show["model_info"].as_object().and_then(|m| m.iter().find(|(k, _)| k.ends_with(".context_length")).and_then(|(_, v)| v.as_u64()));
        let n = trained.map_or(DEFAULT_CONTEXT, |t| t.min(DEFAULT_CONTEXT)).max(1024) as usize;
        Window { tokens: n, num_ctx: Some(n) }
    }

    fn fetch(port: u16, model: &str) -> Window {
        let show = client(10).post(&format!("{}/show", server(port))).send_json(json!({ "model": model })).ok().and_then(|r| r.into_json::<Value>().ok());
        Window::of(&show.unwrap_or_default())
    }

    /// Tokens left for the conversation: the rest is kept for the answer.
    fn budget(self) -> usize {
        self.tokens - (self.tokens / 4).clamp(512, 4096).min(self.tokens / 2)
    }
}

/// One streamed answer, put together.
struct Answer {
    /// The assistant message to keep (content and tool calls).
    message: Value,
    thinking: String,
    /// Tokens Ollama evaluated for the prompt (0: not reported).
    prompt_tokens: u64,
}

/// Ask the model and read its answer as it streams; `on` gets each piece
/// of text and of thinking as it comes.
fn chat(port: u16, model: &str, messages: &[Value], tools: &[Value], window: Window, mut on: impl FnMut(&str, &str)) -> Result<Answer> {
    ensure!(local_tag(model), "Choose a downloaded local Ollama model");
    let mut body = json!({"model":model,"messages":messages,"stream":true,"tools":tools});
    if let Some(n) = window.num_ctx {
        body["options"] = json!({ "num_ctx": n });
    }
    let response = match stream_client().post(&format!("{}/chat", server(port))).send_json(body) {
        Err(ureq::Error::Status(code, response)) => {
            let data: Value = response.into_json().unwrap_or_default();
            bail!("{}", data["error"].as_str().map_or_else(|| format!("Ollama answered {code}"), str::to_owned))
        }
        other => other?,
    };
    let (mut content, mut thinking, mut calls) = (String::new(), String::new(), Vec::new());
    for line in io::BufReader::new(response.into_reader()).lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let chunk: Value = serde_json::from_str(&line).context("Invalid Ollama response")?;
        if let Some(error) = chunk["error"].as_str() {
            bail!("{error}");
        }
        let m = &chunk["message"];
        let (text, thought) = (m["content"].as_str().unwrap_or_default(), m["thinking"].as_str().unwrap_or_default());
        content.push_str(text);
        thinking.push_str(thought);
        calls.extend(m["tool_calls"].as_array().into_iter().flatten().cloned());
        if !text.is_empty() || !thought.is_empty() {
            on(text, thought);
        }
        if chunk["done"] == true {
            let mut message = json!({"role":"assistant","content":content});
            if !calls.is_empty() {
                message["tool_calls"] = Value::Array(calls);
            }
            return Ok(Answer { message, thinking, prompt_tokens: chunk["prompt_eval_count"].as_u64().unwrap_or(0) });
        }
    }
    bail!("Ollama stopped before the answer was complete")
}

fn check_installed(port: u16, model: &str) -> Result<()> {
    ensure!(local_tag(model) && tags(port)?.iter().any(|tag| tag == model), "Choose a downloaded local Ollama model. Refresh the list in Settings.");
    Ok(())
}

pub fn complete(port: u16, model: &str, prompt: &str) -> Result<String> {
    check_installed(port, model)?;
    let answer = chat(port, model, &[json!({"role":"user","content":prompt})], &[], Window::fetch(port, model), |_, _| {})?;
    Ok(answer.message["content"].as_str().filter(|s| !s.trim().is_empty()).context("Empty Ollama reply")?.into())
}

/// What a session may do without asking: chosen at launch from Cosmo's
/// permission mode (Plan: `--read-only`, Auto: `--auto-edit`, Full:
/// `--allow-all`; otherwise every write and command asks).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Access {
    /// Only reading: no write or command tools at all.
    ReadOnly,
    /// Writes and commands ask first.
    Ask,
    /// Writes in the project go ahead; commands ask first.
    Edits,
    /// Writes and commands go ahead.
    All,
}

impl Access {
    fn from_args(options: &[String]) -> Access {
        let has = |flag: &str| options.iter().any(|a| a == flag);
        if has("--read-only") {
            Access::ReadOnly
        } else if has("--allow-all") {
            Access::All
        } else if has("--auto-edit") {
            Access::Edits
        } else {
            Access::Ask
        }
    }
}

fn tools(read_only: bool) -> Vec<Value> {
    let function = |name: &str, description: &str, fields: &[&str]| {
        let properties: serde_json::Map<_, _> = fields.iter().map(|k| (k.to_string(), json!({"type":"string"}))).collect();
        json!({"type":"function","function":{"name":name,"description":description,
            "parameters":{"type":"object","properties":properties,"required":fields}}})
    };
    let mut out =
        vec![function("list_files", "List a directory relative to the project root. Use . for the root.", &["path"]), function("read_file", "Read a project text file by relative path.", &["path"])];
    if !read_only {
        out.push(function("write_file", "Create or replace a project file after user approval.", &["path", "content"]));
        out.push(function("run_command", "Run a shell command in this project after user approval.", &["command"]));
    }
    out
}

fn project_path(root: &Path, path: &str) -> Result<PathBuf> {
    let given = Path::new(path);
    ensure!(!given.is_absolute(), "Use a relative path");
    let candidate = root.join(given);
    let resolved = if candidate.symlink_metadata().is_ok() {
        candidate.canonicalize()?
    } else {
        candidate.parent().context("Missing parent")?.canonicalize()?.join(candidate.file_name().context("Missing name")?)
    };
    ensure!(resolved.starts_with(root) && !resolved.starts_with(root.join(".cosmo")) && !resolved.starts_with(root.join(".git")), "Outside project files");
    Ok(resolved)
}

struct Session {
    store: Store,
    id: String,
    root: PathBuf,
    journal: fs::File,
    messages: Vec<Value>,
    access: Access,
    window: Window,
    /// Characters per token for estimates: starts low (more tokens than
    /// likely), lowered further when Ollama counts more than estimated.
    chars_per_token: f64,
}

/// What a cut tool output ends with.
const CUT: &str = "\n[output cut to fit the model's context]";

impl Session {
    fn record(&mut self, event: Value) -> Result<()> {
        writeln!(self.journal, "{event}")?;
        Ok(())
    }

    /// Wait for the person's answer in Cosmo (as long as it takes, like the
    /// other agents' permission prompts).
    fn approve(&mut self, id: &str, name: &str, detail: &str) -> Result<()> {
        self.record(json!({"event":"approval","id":id,"name":name,"detail":detail}))?;
        println!("Waiting for approval in Cosmo");
        loop {
            if let Some(allow) = bus::take_decision(&self.store, &self.id, id) {
                ensure!(allow, "User declined");
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    /// Estimated tokens of the conversation and `tools`, and their size in characters.
    fn estimate(&self, tools: &[Value]) -> (usize, usize) {
        let chars: usize = self.messages.iter().chain(tools).map(|m| m.to_string().len()).sum();
        ((chars as f64 / self.chars_per_token).ceil() as usize, chars)
    }

    /// Make the conversation fit the window's budget before a request:
    /// whole earlier exchanges go first, oldest first (never the
    /// instructions or the turn under way, which starts at `turn`), then
    /// long tool outputs of this turn are cut. Returns how many messages
    /// were left out.
    fn fit(&mut self, turn: &mut usize, tools: &[Value]) -> Result<usize> {
        let budget = self.window.budget();
        let first = usize::from(self.messages.first().is_some_and(|m| m["role"] == "system"));
        let mut dropped = 0;
        while self.estimate(tools).0 > budget && *turn > first {
            // From the oldest user message to the next one (its answers and tool results with it).
            let end = self.messages[first + 1..*turn].iter().position(|m| m["role"] == "user").map_or(*turn, |i| first + 1 + i);
            self.messages.drain(first..end);
            *turn -= end - first;
            dropped += end - first;
        }
        for i in *turn..self.messages.len() {
            let (tokens, _) = self.estimate(tools);
            if tokens <= budget {
                break;
            }
            let Some(text) = self.messages[i]["content"].as_str().filter(|_| self.messages[i]["role"] == "tool") else { continue };
            let over = ((tokens - budget) as f64 * self.chars_per_token).ceil() as usize + CUT.len();
            let keep = text.chars().count().saturating_sub(over).max(200);
            if keep < text.chars().count() {
                let cut: String = text.chars().take(keep).collect();
                self.messages[i]["content"] = Value::String(cut + CUT);
            }
        }
        let (tokens, _) = self.estimate(tools);
        ensure!(tokens <= budget, "This turn needs about {tokens} tokens but the model's context leaves {budget}. Use a model with a larger context (num_ctx in a Modelfile).");
        Ok(dropped)
    }

    /// The most characters one tool result may bring: a third of the
    /// conversation's budget, between 2 000 and 16 000.
    fn result_cap(&self) -> usize {
        ((self.window.budget() as f64 * self.chars_per_token / 3.0) as usize).clamp(2000, 16000)
    }

    fn tool(&mut self, id: &str, name: &str, args: &Value) -> Result<String> {
        let field = |key: &str| args[key].as_str().with_context(|| format!("Missing {key}"));
        let path = || project_path(&self.root, field("path")?);
        match name {
            "list_files" => {
                Ok(fs::read_dir(path()?)?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n != ".git" && n != ".cosmo").take(300).collect::<Vec<_>>().join("\n"))
            }
            "read_file" => {
                let file = path()?;
                let meta = file.metadata()?;
                ensure!(meta.is_file() && meta.len() <= 256 * 1024, "Expected a text file up to 256 KiB");
                Ok(fs::read_to_string(file)?)
            }
            "write_file" if self.access > Access::ReadOnly => {
                let file = path()?;
                let text = field("content")?;
                if self.access < Access::Edits {
                    self.approve(id, name, &format!("{}\n{text}", file.display()))?;
                    ensure!(project_path(&self.root, field("path")?)? == file, "File path changed");
                }
                crate::store::write_atomic(&file, text.as_bytes())?;
                Ok("Saved".into())
            }
            "run_command" if self.access > Access::ReadOnly => {
                let command = field("command")?;
                if self.access < Access::All {
                    self.approve(id, name, command)?;
                }
                let (shell, flag) = if cfg!(windows) { ("cmd.exe", "/C") } else { ("/bin/sh", "-c") };
                Ok(crate::process::run_limited(shell, &[flag, command], &self.root, &[], Duration::from_secs(90))?)
            }
            _ => bail!("Tool not available: {name}"),
        }
    }

    fn expand(&self, prompt: &str) -> Result<String> {
        // Only expand the app's generated single-line references for this run.
        for (prefix, suffix) in [("Read the Cosmo task brief at ", " and follow it."), ("Read the message from the user at ", " and follow it.")] {
            if let Some(raw) = prompt.strip_prefix(prefix).and_then(|s| s.strip_suffix(suffix)) {
                let file = Path::new(raw);
                let name = file.file_name().and_then(|s| s.to_str()).unwrap_or("");
                if file.parent() == Some(self.store.runs_dir().as_path())
                    && !file.is_symlink()
                    && (name == format!("{}.prompt.md", self.id) || (name.starts_with(&format!("{}.message-", self.id)) && name.ends_with(".md")))
                {
                    return Ok(fs::read_to_string(file)?);
                }
            }
        }
        Ok(prompt.into())
    }

    fn turn(&mut self, port: u16, model: &str, prompt: &str) -> Result<()> {
        self.record(json!({"event":"user","text":prompt}))?;
        let mut turn = self.messages.len();
        self.messages.push(json!({"role":"user","content":self.expand(prompt)?}));
        let tools = tools(self.access == Access::ReadOnly);
        for _ in 0..16 {
            let dropped = self.fit(&mut turn, &tools)?;
            if dropped > 0 {
                self.record(json!({"event":"trimmed","count":dropped}))?;
            }
            let (_, sent) = self.estimate(&tools);
            let key = super::new_uuid();
            // The chat follows the journal: what came since the last write, a
            // few times a second (the whole text is written once at the end).
            let (mut text, mut thought, mut shown) = (String::new(), String::new(), Instant::now());
            let journal = &mut self.journal;
            let answer = chat(port, model, &self.messages, &tools, self.window, |piece, thinking| {
                text.push_str(piece);
                thought.push_str(thinking);
                print!("{}", piece.replace('\x1b', ""));
                let _ = io::stdout().flush();
                if shown.elapsed() >= Duration::from_millis(150) {
                    shown = Instant::now();
                    if !thought.is_empty() {
                        let _ = writeln!(journal, "{}", json!({"event":"thinking_delta","id":key,"text":std::mem::take(&mut thought)}));
                    }
                    if !text.is_empty() {
                        let _ = writeln!(journal, "{}", json!({"event":"delta","id":key,"text":std::mem::take(&mut text)}));
                    }
                }
            })?;
            if answer.prompt_tokens > 0 {
                // Ollama counted more tokens than estimated: estimate more from now on.
                self.chars_per_token = self.chars_per_token.min(sent as f64 / answer.prompt_tokens as f64).max(1.5);
            }
            let text = answer.message["content"].as_str().unwrap_or("").trim().to_string();
            if !text.is_empty() {
                println!();
            }
            if !answer.thinking.trim().is_empty() {
                self.record(json!({"event":"thinking","id":key,"text":answer.thinking}))?;
            }
            if !text.is_empty() {
                self.record(json!({"event":"reply","id":key,"text":text}))?;
            }
            self.messages.push(answer.message.clone());
            let calls = answer.message["tool_calls"].as_array().filter(|calls| !calls.is_empty());
            let Some(calls) = calls else {
                ensure!(!text.is_empty(), "Empty Ollama response");
                return Ok(());
            };
            let cap = self.result_cap();
            for call in calls.iter().take(16) {
                let name = call["function"]["name"].as_str().context("Unnamed tool")?;
                let args = &call["function"]["arguments"];
                let id = super::new_uuid();
                self.record(json!({"event":"call","id":id,"name":name,"args":args}))?;
                let result = self.tool(&id, name, args);
                let ok = result.is_ok();
                let mut output: String = result.unwrap_or_else(|e| e.to_string());
                if output.chars().count() > cap {
                    output = output.chars().take(cap).collect::<String>() + CUT;
                }
                self.record(json!({"event":"result","id":id,"name":name,"text":output,"ok":ok}))?;
                self.messages.push(json!({"role":"tool","tool_name":name,"content":output}));
            }
        }
        bail!("Tool limit reached for this turn")
    }
}

pub fn run(args: &[String]) -> Result<()> {
    let id = std::env::var("COSMO_RUN_ID")?;
    ensure!(!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'), "Invalid session id");
    let store = Store::new(Path::new(&std::env::var_os("COSMO_WORKSPACE").context("Missing Cosmo workspace")?));
    let dir = store.runs_dir();
    let history = dir.join(format!("{id}.ollama.json"));
    let (options, prompt) = match args.iter().position(|s| s == "--") {
        Some(i) => (&args[..i], args.get(i + 1).cloned()),
        None => (args, None),
    };
    let arg = |key: &str| options.windows(2).find(|a| a[0] == key).map(|a| a[1].as_str());
    let model = arg("--model").context("Choose a local model")?;
    let port = arg("--port").unwrap_or("11434").parse()?;
    check_installed(port, model)?;
    let messages = if arg("--resume") == Some(&id) && history.is_file() {
        serde_json::from_slice(&fs::read(&history)?)?
    } else {
        vec![json!({"role":"system","content":"You are a coding assistant in the current project. Use the provided tools for project tasks. Report actual results."})]
    };
    let journal = fs::OpenOptions::new().append(true).create(true).open(dir.join(format!("{id}.ollama.jsonl")))?;
    let mut session = Session {
        store,
        root: std::env::current_dir()?.canonicalize()?,
        id: id.clone(),
        journal,
        messages,
        access: Access::from_args(options),
        window: Window::fetch(port, model),
        chars_per_token: 3.0,
    };
    session.record(json!({"event":"ready","id":id}))?;
    println!("Ollama · {model}");
    let mut initial = prompt;
    loop {
        let line = match initial.take() {
            Some(prompt) => prompt,
            None => {
                print!("› ");
                io::stdout().flush()?;
                let mut line = String::new();
                if io::stdin().lock().read_line(&mut line)? == 0 {
                    break;
                }
                line
            }
        };
        let line = line.trim();
        if line == "/exit" {
            break;
        }
        if line.is_empty() {
            continue;
        }
        // A failed turn leaves the conversation as it was (also what fitting it dropped).
        let before = session.messages.clone();
        match session.turn(port, model, line) {
            Ok(()) => {
                crate::store::write_atomic(&history, &serde_json::to_vec(&session.messages)?)?;
                session.record(json!({"event":"done"}))?;
            }
            Err(e) => {
                session.messages = before;
                eprintln!("{e:#}");
                session.record(json!({"event":"error","text":format!("{e:#}")}))?;
            }
        }
    }
    Ok(())
}

pub struct Reader {
    file: PathBuf,
    offset: u64,
    /// Answers still streaming: their text and thinking so far, by id.
    growing: std::collections::HashMap<String, (String, String)>,
}

impl Reader {
    pub fn new(ctx: ReaderContext) -> Option<Self> {
        let hooks = ctx.hooks?;
        let file = hooks.with_file_name(format!("{}.ollama.jsonl", hooks.file_name()?.to_str()?.strip_suffix(".hooks.jsonl")?));
        let offset = if ctx.source.as_ref() == Some(&file) { ctx.offset } else { 0 };
        Some(Self { file, offset, growing: Default::default() })
    }
}

impl SourceReader for Reader {
    fn poll(&mut self) -> (Vec<ChatOp>, Vec<Signal>) {
        let (lines, next) = super::read_new_lines(&self.file, self.offset);
        self.offset = next;
        let (mut ops, mut signals) = (vec![], vec![]);
        let mut out = Emit { ops: &mut ops, signals: &mut signals };
        for line in lines {
            let Ok(e) = serde_json::from_str::<Value>(&line) else { continue };
            let field = |key: &str| e[key].as_str().unwrap_or_default();
            let (id, text, name) = (field("id"), field("text"), field("name"));
            match field("event") {
                "ready" => {
                    out.signal(Signal::SessionId(id.into()));
                    out.signal(Signal::SourcePath(self.file.clone()));
                    out.signal(Signal::Ready);
                }
                "user" => out.prompt(None, text),
                // The answer as it grows, then whole (older journals: no id).
                "delta" => {
                    let so_far = &mut self.growing.entry(id.into()).or_default().0;
                    so_far.push_str(text);
                    out.reply(Some(format!("ollama:{id}")), so_far);
                }
                "thinking_delta" => {
                    let so_far = &mut self.growing.entry(id.into()).or_default().1;
                    so_far.push_str(text);
                    out.thought(Some(format!("ollama:think:{id}")), so_far);
                }
                "reply" => {
                    self.growing.remove(id);
                    out.reply((!id.is_empty()).then(|| format!("ollama:{id}")), text);
                }
                "thinking" => out.thought(Some(format!("ollama:think:{id}")), text),
                "trimmed" => {
                    let count = e["count"].as_u64().unwrap_or_default().to_string();
                    out.ops.push(ChatOp::Upsert(None, ChatItem::Status { text: crate::i18n::tf("chat.ollama_trimmed", &[("n", &count)]) }));
                }
                "call" => out.call(id, name, &e["args"]),
                "approval" => out.signal(Signal::PermissionAsked { request: id.into(), tool: name.into(), detail: field("detail").into(), held: true }),
                "result" => {
                    out.result(id, text.into(), e["ok"] == true);
                    out.signal(Signal::ToolFinished(name.into()));
                }
                "done" => out.signal(Signal::TurnEnded),
                "error" => out.signal(Signal::TurnFailed(text.into())),
                _ => {}
            }
        }
        (ops, signals)
    }
    fn position(&self) -> (Option<PathBuf>, u64) {
        (Some(self.file.clone()), self.offset)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_access_and_approval() -> Result<()> {
        let home = super::super::transcripts::test_home("local").canonicalize()?;
        let root = home.join("project");
        fs::create_dir(&root)?;
        let store = Store::new(&root);
        fs::create_dir_all(store.runs_dir())?;
        let mut s = Session {
            journal: fs::File::create(store.runs_dir().join("events"))?,
            id: "run".into(),
            store,
            root: root.clone(),
            messages: vec![],
            access: Access::ReadOnly,
            window: Window { tokens: 8192, num_ctx: None },
            chars_per_token: 3.0,
        };
        let args = json!({"path":"sample.txt","content":"test"});
        for path in ["../outside", ".cosmo/runs/events", "/"] {
            assert!(project_path(&root, path).is_err());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&home, root.join("linked"))?;
            assert!(project_path(&root, "linked/outside").is_err());
        }
        assert!(s.tool("one", "write_file", &args).is_err());
        assert!(s.tool("two", "run_command", &json!({"command":"echo test"})).is_err());
        s.access = Access::Ask;
        bus::write_decision(&s.store, &s.id, "three", false)?;
        assert!(s.tool("three", "write_file", &args).is_err());
        assert!(!root.join("sample.txt").exists());
        bus::write_decision(&s.store, &s.id, "four", true)?;
        s.tool("four", "write_file", &args)?;
        assert_eq!(s.tool("five", "read_file", &args)?, "test");
        drop(s);
        fs::remove_dir_all(home)?;
        Ok(())
    }

    fn session(root: &Path, access: Access, window: Window) -> Result<Session> {
        let store = Store::new(root);
        fs::create_dir_all(store.runs_dir())?;
        Ok(Session { journal: fs::File::create(store.runs_dir().join("events"))?, id: "run".into(), store, root: root.to_path_buf(), messages: vec![], access, window, chars_per_token: 3.0 })
    }

    #[test]
    fn permission_modes_decide_what_asks() -> Result<()> {
        let home = super::super::transcripts::test_home("local-modes").canonicalize()?;
        let root = home.join("project");
        fs::create_dir(&root)?;
        assert_eq!(Access::from_args(&["--read-only".into()]), Access::ReadOnly);
        assert_eq!(Access::from_args(&["--auto-edit".into()]), Access::Edits);
        assert_eq!(Access::from_args(&["--allow-all".into()]), Access::All);
        assert_eq!(Access::from_args(&[]), Access::Ask);
        // Auto: a write goes ahead; a command still asks (declined here).
        let mut s = session(&root, Access::Edits, Window { tokens: 8192, num_ctx: None })?;
        s.tool("w", "write_file", &json!({"path":"a.txt","content":"auto"}))?;
        assert_eq!(fs::read_to_string(root.join("a.txt"))?, "auto");
        bus::write_decision(&s.store, &s.id, "c", false)?;
        assert!(s.tool("c", "run_command", &json!({"command":"echo hi"})).is_err());
        // Full: the command runs without a question.
        s.access = Access::All;
        assert!(s.tool("d", "run_command", &json!({"command":"echo hi"}))?.contains("hi"));
        drop(s);
        fs::remove_dir_all(home)?;
        Ok(())
    }

    #[test]
    fn the_window_comes_from_the_model() {
        let w = Window::of(&json!({"serving_context_length": 16384, "model_info": {"qwen3.context_length": 40960}}));
        assert_eq!(w, Window { tokens: 16384, num_ctx: None });
        let w = Window::of(&json!({"parameters": "temperature 0.6\nnum_ctx                        12000\nstop \"<|im_end|>\""}));
        assert_eq!(w, Window { tokens: 12000, num_ctx: None });
        // Nothing set: Cosmo asks for its default, at most what the model knows.
        assert_eq!(Window::of(&json!({"model_info": {"qwen3.context_length": 40960}})), Window { tokens: 8192, num_ctx: Some(8192) });
        assert_eq!(Window::of(&json!({"model_info": {"llama.context_length": 4096}})), Window { tokens: 4096, num_ctx: Some(4096) });
        assert_eq!(Window::of(&Value::Null), Window { tokens: 8192, num_ctx: Some(8192) });
        assert_eq!(Window { tokens: 8192, num_ctx: None }.budget(), 6144);
        assert_eq!(Window { tokens: 1024, num_ctx: None }.budget(), 512);
    }

    #[test]
    fn old_exchanges_and_long_outputs_make_room() -> Result<()> {
        let home = super::super::transcripts::test_home("local-fit").canonicalize()?;
        let mut s = session(&home, Access::Ask, Window { tokens: 1024, num_ctx: None })?;
        let long = "x".repeat(600);
        s.messages = vec![
            json!({"role":"system","content":"rules"}),
            json!({"role":"user","content":long}),
            json!({"role":"assistant","content":long}),
            json!({"role":"user","content":long}),
            json!({"role":"assistant","content":"","tool_calls":[{"function":{"name":"read_file","arguments":{"path":"a"}}}]}),
            json!({"role":"tool","tool_name":"read_file","content":long}),
            json!({"role":"assistant","content":"ok"}),
            json!({"role":"user","content":"now this"}),
        ];
        let mut turn = 7;
        let dropped = s.fit(&mut turn, &[])?;
        // Whole exchanges left, oldest first; the instructions and this turn stay.
        assert_eq!(dropped, 2);
        assert_eq!(turn, 5);
        assert_eq!(s.messages[0]["role"], "system");
        assert_eq!(s.messages[1]["role"], "user");
        assert_eq!(s.messages[turn]["content"], "now this");
        assert!(s.estimate(&[]).0 <= s.window.budget());

        // This turn alone too big: its tool output is cut, not the request.
        s.messages = vec![json!({"role":"system","content":"rules"}), json!({"role":"user","content":"read it"}), json!({"role":"tool","tool_name":"read_file","content":"y".repeat(5000)})];
        let mut turn = 1;
        assert_eq!(s.fit(&mut turn, &[])?, 0);
        assert!(s.messages[2]["content"].as_str().unwrap().ends_with(CUT));
        assert!(s.estimate(&[]).0 <= s.window.budget());

        // A message that cannot fit says so.
        s.messages = vec![json!({"role":"user","content":"z".repeat(5000)})];
        let mut turn = 0;
        assert!(s.fit(&mut turn, &[]).is_err());
        drop(s);
        fs::remove_dir_all(home)?;
        Ok(())
    }

    #[test]
    fn a_streamed_answer_grows_in_the_chat() -> Result<()> {
        let home = super::super::transcripts::test_home("local-stream");
        let file = home.join("run.ollama.jsonl");
        let lines = [
            json!({"event":"user","text":"hi"}),
            json!({"event":"thinking_delta","id":"k","text":"Let me"}),
            json!({"event":"delta","id":"k","text":"Hel"}),
            json!({"event":"delta","id":"k","text":"l"}),
            json!({"event":"thinking_delta","id":"k","text":" greet"}),
            json!({"event":"thinking","id":"k","text":"Let me greet"}),
            json!({"event":"reply","id":"k","text":"Hello"}),
            json!({"event":"trimmed","count":3}),
            json!({"event":"done"}),
        ];
        super::super::transcripts::write_lines(&file, &lines.iter().map(Value::to_string).collect::<Vec<_>>());
        let mut reader = Reader { file, offset: 0, growing: Default::default() };
        let (ops, signals) = reader.poll();
        let mut chat = crate::session::Chat::new();
        chat.apply(ops);
        let items: Vec<&ChatItem> = chat.entries().iter().map(|e| &e.item).collect();
        assert_eq!(items.len(), 4, "{items:?}");
        assert!(matches!(items[1], ChatItem::Thinking { text } if text == "Let me greet"));
        assert!(matches!(items[2], ChatItem::AgentText { text } if text == "Hello"));
        assert!(matches!(items[3], ChatItem::Status { .. }));
        assert_eq!(signals, [Signal::TurnStarted, Signal::TurnEnded]);
        fs::remove_dir_all(home)?;
        Ok(())
    }
}
