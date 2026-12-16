//! Cosmo's own MCP server, `cosmo mcp serve`: agents use the app through
//! it as tools, without learning the `cosmo` command line.
//!
//! - Transport: stdio, one JSON-RPC 2.0 message per line each way
//!   (`initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`,
//!   `resources/read`; notifications are taken and not answered). Each
//!   request is answered on its own thread, so a long `agent_wait` does not
//!   hold up a `ping`. `notifications/cancelled` stops an `ask_user` that
//!   waits, and so does the client going away (stdin closing): it must not
//!   go on taking an answer that nobody will read. While it waits it takes
//!   only its answer from the session's mailbox, never the other messages.
//! - Access: a session in Plan mode starts the server with `--access plan`
//!   ([`Access`]); it then lists and accepts only the tools that read, plus
//!   `ask_user`, `send_message` and `notification_show`.
//! - Tools about what the window shows (workspaces, terminals, agents, files,
//!   notices) are calls of the control API ([`crate::control`]); without a
//!   running app they fail with a sentence that says so.
//! - Tools about the workspace's own files (tasks, memory, intent and
//!   requirements, manifest rules, diagrams, screens) read and write
//!   `.cosmo/` directly with the same locked functions the app and the CLI
//!   use, so they work whether the app runs or not.
//! - Questions and messages go over the message bus ([`crate::bus`]), as
//!   `cosmo ask` and `cosmo send` do.
//!
//! Cosmo hands this server to every agent it starts ([`super::launch`]),
//! with the workspace, run and role on the command line: some agents (Codex)
//! start MCP servers with only a few of their own variables.

use crate::bus::{self, Envelope, Kind};
use crate::control::{self, CallError};
use crate::store::Store;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The server's name in agents' configs (tools show as `mcp__cosmo__…`).
pub const NAME: &str = "cosmo";

/// MCP versions spoken, newest first; a client asking for another gets the newest.
const PROTOCOL_VERSIONS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];

/// JSON-RPC error codes.
const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;
/// MCP's code for a resource that is not there.
const RESOURCE_NOT_FOUND: i64 = -32002;

/// Longest wait a tool accepts. Agents' MCP clients give up on a tool call
/// on their own (Codex after a minute by default), so waits default lower.
const MAX_WAIT_MS: u64 = 600_000;
const DEFAULT_WAIT_MS: u64 = 50_000;
/// Calls that answer at once.
const QUICK: Duration = Duration::from_secs(30);

/// What the session may do through the server.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Access {
    /// Every tool.
    #[default]
    Full,
    /// Plan mode: tools that read, and asking or telling the user and other
    /// agents; nothing that types into a terminal, starts an agent, calls
    /// the app's API or changes the workspace's files.
    Plan,
}

impl Access {
    /// The value of `--access`.
    pub fn name(self) -> &'static str {
        match self {
            Access::Full => "full",
            Access::Plan => "plan",
        }
    }

    /// `--access <value>`; an unknown value is an error, never full access.
    pub fn parse(value: &str) -> Option<Access> {
        match value.trim().to_ascii_lowercase().as_str() {
            "full" => Some(Access::Full),
            "plan" | "read-only" | "readonly" => Some(Access::Plan),
            _ => None,
        }
    }

    /// The access of a session with this permission.
    pub fn of(permission: crate::providers::Permission) -> Access {
        if permission == crate::providers::Permission::Plan { Access::Plan } else { Access::Full }
    }

    /// Whether `tool` is offered.
    fn allows(self, tool: &Tool) -> bool {
        self == Access::Full || tool.read_only || PLAN_EXTRAS.contains(&tool.name)
    }
}

/// Tools that change something yet stay open in Plan mode: they only ask
/// or tell.
const PLAN_EXTRAS: &[&str] = &["ask_user", "send_message", "notification_show"];

/// Where the server works: the workspace, and who is asking.
#[derive(Clone, Debug)]
pub struct Serve {
    pub root: PathBuf,
    /// The session's run id (`COSMO_RUN_ID`): questions are answered to it.
    pub run: Option<String>,
    pub role: String,
    pub access: Access,
    /// Requests under way, by id (as JSON text): set when the client
    /// cancels one (`notifications/cancelled`).
    cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    /// The client closed stdin: nobody reads an answer any more.
    closed: Arc<AtomicBool>,
}

/// One parameter: name, type, required, description. Types: `string`,
/// `integer`, `boolean`, `object`, `string[]`, or `enum:a|b|c`.
type Param = (&'static str, &'static str, bool, &'static str);

/// One tool.
struct Tool {
    name: &'static str,
    description: &'static str,
    params: &'static [Param],
    /// Only reads (MCP's `readOnlyHint`).
    read_only: bool,
}

const WS: Param = ("workspace", "string", false, "workspace handle (ws1) or folder; default: this session's workspace");
const TERM: Param = ("terminal", "string", true, "terminal handle (ws1.term2), an agent's terminal (ws1.agent1) or a terminal id");
const AGENT: Param = ("agent", "string", true, "agent name, its terminal handle (ws1.agent1) or its session id");
const TIMEOUT: Param = ("timeout_ms", "integer", false, "give up after this many milliseconds (default 50000, at most 600000); call again to keep waiting");

const TOOLS: &[Tool] = &[
    // ---- the app (needs Cosmo running) ----
    Tool { name: "app_status", description: "What the Cosmo window shows now: version, the active workspace, terminal and agent, the agents and the inbox. Needs the Cosmo app running.", params: &[], read_only: true },
    Tool { name: "workspace_list", description: "The workspaces open in Cosmo, with their handles (ws1, ws2…) and folders. Needs the Cosmo app running.", params: &[], read_only: true },
    Tool { name: "terminal_list", description: "Shell terminals of a workspace (handles like ws1.term2, names, folders, whether running). Needs the Cosmo app running.", params: &[WS], read_only: true },
    Tool {
        name: "terminal_read",
        description: "A terminal's text: what it shows, or its recent output. Works on an agent's terminal too (ws1.agent1). Needs the Cosmo app running.",
        params: &[TERM, ("lines", "integer", false, "last N rows"), ("source", "enum:recent|visible|recent-unwrapped", false, "recent output (default) or the visible screen")],
        read_only: true,
    },
    Tool {
        name: "terminal_send",
        description: "Type text into a terminal (pasted as one block), then press keys. Use `enter: true` to run a command. Needs the Cosmo app running.",
        params: &[TERM, ("text", "string", false, "text to type"), ("keys", "string[]", false, "keys pressed after the text: enter, esc, tab, ctrl+c, up, down, shift+tab, f1…"), ("enter", "boolean", false, "press Enter after the text")],
        read_only: false,
    },
    Tool {
        name: "terminal_create",
        description: "Open a new terminal in a new tab of a workspace. Answers with its handle. It takes the focus only when asked. Needs the Cosmo app running.",
        params: &[WS, ("cwd", "string", false, "folder to start in; default: the workspace"), ("name", "string", false, "tab name"), ("focus", "boolean", false, "show it")],
        read_only: false,
    },
    Tool {
        name: "terminal_wait",
        description: "Wait until a line of a terminal contains `text` (or matches `regex`); output already shown counts. Needs the Cosmo app running.",
        params: &[TERM, ("text", "string", false, "a line containing this"), ("regex", "string", false, "or a line matching this"), TIMEOUT],
        read_only: true,
    },
    Tool { name: "agent_list", description: "Agent sessions in Cosmo (names, handles, kinds, states: idle, working, blocked, done). Needs the Cosmo app running.", params: &[WS], read_only: true },
    Tool {
        name: "agent_read",
        description: "What an agent session's terminal shows (its recent output). Needs the Cosmo app running.",
        params: &[AGENT, ("lines", "integer", false, "last N rows")],
        read_only: true,
    },
    Tool {
        name: "agent_start",
        description: "Start another coding agent in Cosmo, optionally with a first prompt; answers once it takes input. `kind` is the agent's id (claude, codex, gemini, opencode, copilot, amp, …). Needs the Cosmo app running.",
        params: &[
            ("name", "string", true, "a name to address it by: lowercase letters, digits, - and _, starting with a letter"),
            ("kind", "string", true, "agent id: claude, codex, gemini, opencode, …"),
            ("cwd", "string", false, "folder; default: the workspace"),
            ("prompt", "string", false, "first message"),
            ("timeout_ms", "integer", false, "how long it may take to start (default 30000)"),
        ],
        read_only: false,
    },
    Tool {
        name: "agent_prompt",
        description: "Send a prompt to an agent session (refused while it waits for an answer). With `wait`, answers when it is idle, done or blocked again. Needs the Cosmo app running.",
        params: &[AGENT, ("text", "string", true, "the prompt"), ("wait", "boolean", false, "wait for the agent to finish its turn"), TIMEOUT],
        read_only: false,
    },
    Tool {
        name: "agent_wait",
        description: "Wait until an agent session reaches a state (default: idle, done or blocked). Needs the Cosmo app running.",
        params: &[AGENT, ("until", "string[]", false, "states: idle, working, blocked, done, unknown"), TIMEOUT],
        read_only: true,
    },
    Tool {
        name: "file_open",
        description: "Open a file in Cosmo's code view, optionally at a line, so the user sees it. Needs the Cosmo app running.",
        params: &[("path", "string", true, "file; relative paths are from the workspace"), ("line", "integer", false, "line number"), ("focus", "boolean", false, "bring the window forward")],
        read_only: false,
    },
    Tool {
        name: "notification_show",
        description: "Show the user a notice in Cosmo. Needs the Cosmo app running.",
        params: &[("title", "string", true, "title"), ("body", "string", false, "text"), ("sound", "enum:none|done|request", false, "sound to play")],
        read_only: false,
    },
    Tool {
        name: "app_call",
        description: "Call any method of Cosmo's control API (`api_methods` lists them with their parameters), e.g. layout.get, pane.split, workspace.focus. Needs the Cosmo app running.",
        params: &[("method", "string", true, "method name, e.g. pane.split"), ("params", "object", false, "its parameters")],
        read_only: false,
    },
    Tool { name: "api_methods", description: "Every method of Cosmo's control API (for app_call): name, what it does, parameters and result. Works without the app.", params: &[], read_only: true },
    // ---- the workspace's files (work without the app) ----
    Tool {
        name: "task_list",
        description: "The workspace's tasks (.cosmo/tasks.json): id, title, status, detail, requirement ids.",
        params: &[("status", "enum:todo|doing|review|done", false, "only tasks with this status")],
        read_only: true,
    },
    Tool {
        name: "task_add",
        description: "Add a task to the workspace's board (.cosmo/tasks.json, under its lock). Answers with the stored task and its id.",
        params: &[
            ("title", "string", true, "short imperative title"),
            ("detail", "string", false, "what to do and what done means (Markdown)"),
            ("requirements", "string[]", false, "requirement ids it implements, e.g. R-001"),
            ("main", "boolean", false, "run it in the main checkout instead of its own git worktree"),
        ],
        read_only: false,
    },
    Tool {
        name: "task_update",
        description: "Change a task: title, detail, status, or add requirement ids.",
        params: &[
            ("id", "string", true, "task id"),
            ("title", "string", false, "new title"),
            ("detail", "string", false, "new detail"),
            ("status", "enum:todo|doing|review|done", false, "new status"),
            ("requirements", "string[]", false, "requirement ids to add"),
        ],
        read_only: false,
    },
    Tool { name: "requirements_read", description: "What the user wants: the intent (.cosmo/intent.md) and the requirements (.cosmo/requirements.json: id, kind, priority, text, acceptance).", params: &[], read_only: true },
    Tool { name: "memory_list", description: "The workspace's shared memory notes (.cosmo/memory/*.md): name and first line of each. Read them before working.", params: &[], read_only: true },
    Tool { name: "memory_read", description: "One shared memory note in full.", params: &[("name", "string", true, "note name, as memory_list gives it")], read_only: true },
    Tool {
        name: "memory_add",
        description: "Add a dated entry to a shared memory topic (made when missing): decisions, conventions, gotchas, progress. Never secrets.",
        params: &[("topic", "string", true, "topic, e.g. decisions"), ("text", "string", true, "what to remember")],
        read_only: false,
    },
    Tool {
        name: "manifest_rules",
        description: "The engineering rules this workspace's manifest asks agents to follow (.cosmo/manifest.md). With `task` or `paths`, only the rules of the projects they touch.",
        params: &[("task", "string", false, "what you are doing"), ("paths", "string[]", false, "files you change")],
        read_only: true,
    },
    Tool { name: "diagram_list", description: "The workspace's diagrams (.cosmo/diagrams, diagrams/, ux/): key, title, kind, node and edge counts.", params: &[], read_only: true },
    Tool {
        name: "diagram_read",
        description: "One diagram, as Mermaid text (default) or as Cosmo's JSON.",
        params: &[("key", "string", true, "the key diagram_list gives, e.g. .cosmo/diagrams/domain.json"), ("format", "enum:mermaid|json", false, "default mermaid")],
        read_only: true,
    },
    Tool { name: "screen_list", description: "The workspace's UI screens (.cosmo/ui): name, title, device, the prompt it was made from.", params: &[], read_only: true },
    Tool { name: "screen_read", description: "One UI screen's HTML.", params: &[("name", "string", true, "screen name, as screen_list gives it")], read_only: true },
    Tool {
        name: "ask_user",
        description: "Ask the user a question in Cosmo (a card in your chat and in the Inbox), and wait for the answer. When none comes in time, Cosmo delivers it to you as a new message later.",
        params: &[
            ("question", "string", true, "the question"),
            ("approval", "boolean", false, "an Approve / Deny request instead of a free answer"),
            ("wait_seconds", "integer", false, "how long to wait for the answer (default 45, 0: do not wait, at most 600)"),
        ],
        read_only: false,
    },
    Tool {
        name: "send_message",
        description: "Send a message to another agent or to the user through Cosmo: a role, a run id, `user`, or a group (@all, @idle, @claude, @codex, @worktree:<branch>).",
        params: &[("to", "string", true, "recipient"), ("text", "string", true, "message")],
        read_only: false,
    },
];

/// The JSON Schema of a parameter type.
fn schema_of(ty: &str, description: &str) -> Value {
    let mut s = match ty {
        "string[]" => json!({ "type": "array", "items": { "type": "string" } }),
        t if t.starts_with("enum:") => json!({ "type": "string", "enum": t["enum:".len()..].split('|').collect::<Vec<_>>() }),
        t => json!({ "type": t }),
    };
    if !description.is_empty() {
        s["description"] = description.into();
    }
    s
}

fn tool_json(t: &Tool) -> Value {
    let properties: Map<String, Value> = t.params.iter().map(|(n, ty, _, d)| (n.to_string(), schema_of(ty, d))).collect();
    let required: Vec<&str> = t.params.iter().filter(|p| p.2).map(|p| p.0).collect();
    let mut schema = json!({ "type": "object", "properties": properties, "additionalProperties": false });
    if !required.is_empty() {
        schema["required"] = json!(required);
    }
    json!({
        "name": t.name,
        "description": t.description,
        "inputSchema": schema,
        "annotations": { "readOnlyHint": t.read_only, "openWorldHint": false },
    })
}

/// A tool's failure, told to the agent as the call's result (`isError`).
#[derive(Debug)]
struct ToolError(String);

impl<E: std::fmt::Display> From<E> for ToolError {
    fn from(e: E) -> Self {
        ToolError(e.to_string())
    }
}

type Outcome = Result<Value, ToolError>;

fn fail<T>(msg: impl Into<String>) -> Result<T, ToolError> {
    Err(ToolError(msg.into()))
}

// ---- arguments ----------------------------------------------------------------

fn s<'a>(args: &'a Value, k: &str) -> Option<&'a str> {
    args.get(k).and_then(Value::as_str).filter(|v| !v.trim().is_empty())
}

fn need<'a>(args: &'a Value, k: &str) -> Result<&'a str, ToolError> {
    s(args, k).ok_or_else(|| ToolError(format!("`{k}` is required")))
}

fn int(args: &Value, k: &str) -> Option<u64> {
    args.get(k).and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.trim().parse().ok())))
}

fn flag(args: &Value, k: &str) -> bool {
    args.get(k).and_then(Value::as_bool).unwrap_or(false)
}

fn strings(args: &Value, k: &str) -> Vec<String> {
    match args.get(k) {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect(),
        Some(Value::String(s)) => s.split(',').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect(),
        _ => vec![],
    }
}

fn wait_ms(args: &Value) -> u64 {
    int(args, "timeout_ms").unwrap_or(DEFAULT_WAIT_MS).min(MAX_WAIT_MS)
}

/// Drop `null`s, so the app sees only what was given.
fn given(v: Value) -> Value {
    match v {
        Value::Object(m) => Value::Object(m.into_iter().filter(|(_, v)| !v.is_null()).collect()),
        v => v,
    }
}

fn status_of(s: &str) -> Result<crate::tasks::TaskStatus, ToolError> {
    serde_json::from_value(Value::String(s.trim().to_lowercase())).map_err(|_| ToolError(format!("unknown status `{s}`: todo, doing, review or done")))
}

impl Serve {
    pub fn new(root: PathBuf, run: Option<String>, role: Option<String>) -> Self {
        Serve {
            root,
            run: run.filter(|r| !r.trim().is_empty()),
            role: role.filter(|r| !r.trim().is_empty()).unwrap_or_else(|| "agent".into()),
            access: Access::Full,
            cancels: Arc::default(),
            closed: Arc::default(),
        }
    }

    /// The same server with `access` (`--access`).
    pub fn with_access(self, access: Access) -> Self {
        Serve { access, ..self }
    }

    fn store(&self) -> Store {
        Store::new(&self.root)
    }

    /// Writes need the workspace's `.cosmo` folder: without it they would
    /// make one wherever the server happened to start.
    fn writable(&self) -> Result<Store, ToolError> {
        let store = self.store();
        if !store.root().is_dir() {
            return fail(format!("{} is not a Cosmo workspace (no .cosmo folder); start the server with --workspace", self.root.display()));
        }
        Ok(store)
    }

    // ---- JSON-RPC -------------------------------------------------------------

    /// Answer one message (a request, a notification or a batch of them);
    /// `None` when nothing is sent back.
    pub fn handle(&self, msg: Value) -> Option<Value> {
        if let Value::Array(batch) = msg {
            if batch.is_empty() {
                return Some(error(Value::Null, INVALID_REQUEST, "empty batch"));
            }
            let answers: Vec<Value> = batch.into_iter().filter_map(|m| self.handle(m)).collect();
            return (!answers.is_empty()).then_some(Value::Array(answers));
        }
        let Some(method) = msg.get("method").and_then(Value::as_str) else {
            // A response to a request of ours (we send none), or junk.
            if msg.get("result").is_some() || msg.get("error").is_some() {
                return None;
            }
            return Some(error(msg.get("id").cloned().unwrap_or(Value::Null), INVALID_REQUEST, "not a JSON-RPC request"));
        };
        let params = msg.get("params").cloned().unwrap_or(Value::Null);
        // Notifications (no id) are never answered.
        let Some(id) = msg.get("id").cloned() else {
            if method == "notifications/cancelled"
                && let Some(request) = params.get("requestId")
                && let Ok(cancels) = self.cancels.lock()
                && let Some(flag) = cancels.get(&request.to_string())
            {
                flag.store(true, Ordering::Relaxed);
            }
            return None;
        };
        let key = id.to_string();
        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut cancels) = self.cancels.lock() {
            cancels.insert(key.clone(), cancel.clone());
        }
        let answer = self.request(method, &params, &cancel);
        if let Ok(mut cancels) = self.cancels.lock() {
            cancels.remove(&key);
        }
        Some(match answer {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message)) => error(id, code, &message),
        })
    }

    /// Answer one line of the stream.
    pub fn handle_line(&self, line: &str) -> Option<Value> {
        if line.trim().is_empty() {
            return None;
        }
        match serde_json::from_str::<Value>(line) {
            Ok(msg) => self.handle(msg),
            Err(e) => Some(error(Value::Null, PARSE_ERROR, &format!("parse error: {e}"))),
        }
    }

    fn request(&self, method: &str, params: &Value, cancel: &AtomicBool) -> Result<Value, (i64, String)> {
        match method {
            "initialize" => {
                let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or_default();
                let version = PROTOCOL_VERSIONS.iter().find(|v| **v == asked).unwrap_or(&PROTOCOL_VERSIONS[0]);
                Ok(json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false }, "resources": { "listChanged": false, "subscribe": false } },
                    "serverInfo": { "name": NAME, "title": "Cosmo", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": INSTRUCTIONS,
                }))
            }
            "ping" => Ok(json!({})),
            "tools/list" => Ok(json!({ "tools": TOOLS.iter().filter(|t| self.access.allows(t)).map(tool_json).collect::<Vec<_>>() })),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
                let Some(tool) = TOOLS.iter().find(|t| t.name == name) else {
                    return Err((INVALID_PARAMS, format!("unknown tool `{name}`")));
                };
                if !self.access.allows(tool) {
                    return Err((INVALID_PARAMS, format!("`{name}` is not available in Plan mode: this session may only read, ask and tell")));
                }
                let args = match params.get("arguments") {
                    None | Some(Value::Null) => json!({}),
                    Some(a @ Value::Object(_)) => a.clone(),
                    Some(_) => return Err((INVALID_PARAMS, "`arguments` is not an object".into())),
                };
                Ok(match self.call(name, &args, cancel) {
                    Ok(v) => json!({ "content": [{ "type": "text", "text": text_of(&v) }], "isError": false }),
                    Err(ToolError(msg)) => json!({ "content": [{ "type": "text", "text": msg }], "isError": true }),
                })
            }
            "resources/list" => Ok(json!({ "resources": self.resources() })),
            "resources/templates/list" => Ok(json!({ "resourceTemplates": [] })),
            "resources/read" => {
                let uri = params.get("uri").and_then(Value::as_str).unwrap_or_default();
                self.read_resource(uri).map(|c| json!({ "contents": [c] })).ok_or((RESOURCE_NOT_FOUND, format!("no resource {uri}")))
            }
            // Asked for although not offered: empty rather than an error.
            "prompts/list" => Ok(json!({ "prompts": [] })),
            "logging/setLevel" => Ok(json!({})),
            other => Err((METHOD_NOT_FOUND, format!("unknown method `{other}`"))),
        }
    }

    // ---- tools ----------------------------------------------------------------

    fn call(&self, name: &str, a: &Value, cancel: &AtomicBool) -> Outcome {
        match name {
            "app_status" => self.app("app.status", json!({}), QUICK),
            "workspace_list" => self.app("workspace.list", json!({}), QUICK),
            "terminal_list" => self.app("pane.list", given(json!({ "workspace": s(a, "workspace") })), QUICK),
            "terminal_read" => {
                let p = json!({ "terminal": need(a, "terminal")?, "source": s(a, "source").unwrap_or("recent"), "lines": int(a, "lines"), "format": "text" });
                self.app("pane.read", given(p), QUICK)
            }
            "terminal_send" => {
                let mut keys = strings(a, "keys");
                if flag(a, "enter") {
                    keys.push("enter".into());
                }
                let text = a.get("text").and_then(Value::as_str).unwrap_or_default();
                if text.is_empty() && keys.is_empty() {
                    return fail("give `text`, `keys` or `enter`");
                }
                self.app("pane.input", json!({ "terminal": need(a, "terminal")?, "text": text, "keys": keys }), QUICK)?;
                Ok(json!({ "ok": true }))
            }
            "terminal_create" => {
                let cwd = s(a, "cwd").map(|c| self.absolute(c));
                self.app("tab.create", given(json!({ "workspace": s(a, "workspace"), "cwd": cwd, "name": s(a, "name"), "focus": flag(a, "focus") })), QUICK)
            }
            "terminal_wait" => {
                if s(a, "text").is_none() && s(a, "regex").is_none() {
                    return fail("give `text` or `regex`");
                }
                let ms = wait_ms(a);
                self.app("pane.wait", given(json!({ "terminal": need(a, "terminal")?, "text": s(a, "text"), "regex": s(a, "regex"), "timeout_ms": ms })), patience(ms))
            }
            "agent_list" => self.app("agent.list", given(json!({ "workspace": s(a, "workspace") })), QUICK),
            "agent_read" => {
                let mut v = self.app("agent.read", given(json!({ "agent": need(a, "agent")?, "source": "recent", "lines": int(a, "lines"), "format": "text" })), QUICK)?;
                // The same text again, split for `cosmo agent read`.
                if let Some(o) = v.as_object_mut() {
                    o.remove("lines");
                }
                Ok(v)
            }
            "agent_start" => {
                let ms = int(a, "timeout_ms").unwrap_or(30_000).clamp(3_001, 300_000);
                let cwd = s(a, "cwd").map(|c| self.absolute(c));
                let p = json!({ "name": need(a, "name")?, "kind": need(a, "kind")?, "cwd": cwd, "prompt": s(a, "prompt"), "timeout_ms": ms });
                self.app("agent.start", given(p), patience(ms))
            }
            "agent_prompt" => {
                let mut p = json!({ "agent": need(a, "agent")?, "text": need(a, "text")? });
                if !flag(a, "wait") {
                    return self.app("agent.prompt", p, QUICK);
                }
                let ms = wait_ms(a);
                p["wait"] = json!({ "timeout_ms": ms });
                self.app("agent.prompt", p, patience(ms))
            }
            "agent_wait" => {
                let ms = wait_ms(a);
                self.app("agent.wait", json!({ "agent": need(a, "agent")?, "until": strings(a, "until"), "timeout_ms": ms }), patience(ms))
            }
            "file_open" => {
                let path = self.absolute(need(a, "path")?);
                self.app("file.open", given(json!({ "path": path, "line": int(a, "line"), "focus": flag(a, "focus") })), QUICK)?;
                Ok(json!({ "ok": true, "path": path }))
            }
            "notification_show" => {
                self.app("notification.show", given(json!({ "title": need(a, "title")?, "body": s(a, "body"), "sound": s(a, "sound") })), QUICK)?;
                Ok(json!({ "ok": true }))
            }
            "app_call" => {
                let method = need(a, "method")?;
                if method == "events.subscribe" {
                    return fail("events.subscribe streams events over the socket; use `cosmo events subscribe` in a terminal");
                }
                if !control::known(method) {
                    return fail(format!("unknown method `{method}`; api_methods lists them"));
                }
                let params = a.get("params").cloned().filter(|p| p.is_object()).unwrap_or_else(|| json!({}));
                // Waiting methods carry their own timeout; give them that long.
                let ms = params.get("timeout_ms").and_then(Value::as_u64).map(|ms| ms.min(MAX_WAIT_MS));
                self.app(method, params, ms.map_or(QUICK, patience))
            }
            "api_methods" => Ok(control::schema_json()["methods"].clone()),
            "task_list" => {
                let only = s(a, "status").map(status_of).transpose()?;
                let all = crate::tasks::load(&self.store());
                let list: Vec<Value> = all
                    .iter()
                    .filter(|t| only.is_none_or(|st| t.status == st))
                    .map(|t| json!({ "id": t.id, "title": t.title, "status": t.status, "detail": t.detail, "requirements": t.requirements, "placement": t.placement, "source": t.source }))
                    .collect();
                Ok(json!({ "tasks": list }))
            }
            "task_add" => {
                let store = self.writable()?;
                let mut t = crate::tasks::Task::new(need(a, "title")?.trim(), s(a, "detail").unwrap_or_default());
                t.requirements = strings(a, "requirements");
                if flag(a, "main") {
                    t.placement = crate::tasks::Placement::Main;
                }
                Ok(serde_json::to_value(crate::tasks::add(&store, t)?)?)
            }
            "task_update" => {
                let store = self.writable()?;
                let id = need(a, "id")?;
                let status = s(a, "status").map(status_of).transpose()?;
                let (title, detail, reqs) = (s(a, "title").map(str::trim), a.get("detail").and_then(Value::as_str), strings(a, "requirements"));
                if title.is_none() && detail.is_none() && status.is_none() && reqs.is_empty() {
                    return fail("nothing to change: give title, detail, status or requirements");
                }
                let t = crate::tasks::edit(&store, id, |t| {
                    if let Some(title) = title {
                        t.title = title.to_string();
                    }
                    if let Some(detail) = detail {
                        t.detail = detail.to_string();
                    }
                    if let Some(st) = status {
                        t.status = st;
                    }
                    for r in reqs {
                        if !t.requirements.contains(&r) {
                            t.requirements.push(r);
                        }
                    }
                })?;
                Ok(serde_json::to_value(t)?)
            }
            "requirements_read" => {
                let store = self.store();
                Ok(json!({ "intent": crate::pipeline::intent(&store), "requirements": crate::pipeline::requirements(&store) }))
            }
            "memory_list" => {
                let notes: Vec<Value> = crate::memory::list(&self.store()).iter().map(|n| json!({ "name": n.name, "summary": crate::memory::summary(&n.body), "modified": n.modified })).collect();
                Ok(json!({ "notes": notes }))
            }
            "memory_read" => {
                let name = need(a, "name")?.trim_end_matches(".md");
                // Only a note that is in the folder: the name never becomes a path.
                match crate::memory::list(&self.store()).into_iter().find(|n| n.name == name) {
                    Some(n) => Ok(Value::String(n.body)),
                    None => fail(format!("no memory note `{name}`; memory_list names them")),
                }
            }
            "memory_add" => {
                let store = self.writable()?;
                let name = crate::memory::append(&store, need(a, "topic")?, &self.role, need(a, "text")?)?;
                Ok(json!({ "note": name, "file": format!(".cosmo/memory/{name}.md") }))
            }
            "manifest_rules" => {
                let store = self.store();
                let m = crate::manifest::load(&store);
                if !m.in_use() {
                    return Ok(Value::String("This workspace has no manifest: no rules beyond the project's own conventions.".into()));
                }
                let (task, paths) = (s(a, "task").unwrap_or_default(), strings(a, "paths"));
                if task.is_empty() && paths.is_empty() {
                    return Ok(Value::String(m.to_markdown()));
                }
                Ok(Value::String(m.prompt_for(task, &paths).unwrap_or_else(|| "No manifest rules apply to this.".into())))
            }
            "diagram_list" => {
                let list: Vec<Value> = crate::diagrams::list(&self.store())
                    .iter()
                    .map(|(key, d)| json!({ "key": key, "title": d.title, "kind": d.kind, "nodes": d.nodes.len(), "edges": d.edges.len() }))
                    .collect();
                Ok(json!({ "diagrams": list }))
            }
            "diagram_read" => {
                let store = self.store();
                let key = need(a, "key")?;
                let d = crate::diagrams::read(&crate::diagrams::path_of(&store, key)?).map_err(|e| ToolError(format!("cannot read diagram {key}: {e}")))?;
                if s(a, "format") == Some("json") {
                    return Ok(serde_json::to_value(&d)?);
                }
                Ok(Value::String(format!("{} ({})\n\n{}", d.title, d.kind, crate::diagrams::mermaid::to_mermaid(&d))))
            }
            "screen_list" => {
                let list: Vec<Value> = crate::screens::list(&self.store()).iter().map(|sc| json!({ "name": sc.name, "title": sc.title, "device": sc.device, "prompt": sc.prompt, "updated": sc.updated })).collect();
                Ok(json!({ "screens": list }))
            }
            "screen_read" => {
                let name = need(a, "name")?;
                if !crate::screens::valid_name(name) {
                    return fail(format!("not a screen name: {name}"));
                }
                let path = crate::screens::html_path(&self.store(), name);
                std::fs::read_to_string(&path).map(Value::String).map_err(|e| ToolError(format!("no screen `{name}`: {e}")))
            }
            "ask_user" => self.ask(need(a, "question")?, flag(a, "approval"), int(a, "wait_seconds").unwrap_or(45).min(600), cancel),
            "send_message" => {
                let store = self.writable()?;
                let mut env = Envelope::new(Kind::Send, self.role.clone(), need(a, "text")?);
                env.from_run = self.run.clone();
                env.to = Some(need(a, "to")?.to_string());
                bus::post(&store, &env)?;
                Ok(json!({ "sent": env.id }))
            }
            other => fail(format!("unknown tool `{other}`")),
        }
    }

    /// A path for the app: relative ones are from the workspace.
    fn absolute(&self, p: &str) -> String {
        let p = Path::new(p);
        if p.is_absolute() { p.display().to_string() } else { self.root.join(p).display().to_string() }
    }

    /// One call to the app that holds this workspace.
    fn app(&self, method: &str, params: Value, wait: Duration) -> Outcome {
        let running = control::instances();
        let Some(inst) = control::pick(&running, Some(&self.root)) else {
            return fail(format!("{}. The workspace's files (tasks, memory, requirements, manifest, diagrams, screens) can still be read and changed with the other tools.", CallError::NotRunning));
        };
        control::call(&inst, method, params, Some(&self.root), wait).map_err(|e| match e {
            CallError::App(body) => ToolError(format!("{} ({})", body.message, body.code)),
            e => ToolError(e.to_string()),
        })
    }

    /// `cosmo ask [--approval] --wait`: post the question, then wait for its
    /// answer in this run's mailbox. Only the answer is taken from it
    /// ([`bus::take_reply`]): other messages that arrive meanwhile stay
    /// unread, for Cosmo to deliver to the session as new messages. Once the
    /// call is cancelled or the client is gone, the mailbox is no longer
    /// read: a late answer stays there too.
    fn ask(&self, question: &str, approval: bool, wait_secs: u64, cancel: &AtomicBool) -> Outcome {
        let store = self.writable()?;
        let mut env = Envelope::new(Kind::Ask, self.role.clone(), question);
        env.from_run = self.run.clone();
        env.to = Some("user".into());
        env.approval = approval;
        bus::post(&store, &env)?;
        let Some(run) = self.run.as_deref().filter(|_| wait_secs > 0) else {
            return Ok(Value::String("Asked the user. The answer arrives as a new message in this session.".into()));
        };
        let status = |body: String| {
            let mut s = Envelope::new(Kind::Status, self.role.clone(), body);
            s.from_run = Some(run.to_string());
            let _ = bus::post(&store, &s);
        };
        // As `cosmo wait`: Cosmo shows the session as waiting for the user.
        status(format!("waiting {wait_secs}"));
        let deadline = Instant::now() + Duration::from_secs(wait_secs);
        loop {
            if cancel.load(Ordering::Relaxed) || self.closed.load(Ordering::Relaxed) {
                status("working".into());
                return Ok(Value::String("Cancelled.".into()));
            }
            // Only the answer is taken: the rest of the mailbox stays unread.
            if bus::has_unread(&store, run)
                && let Some(reply) = bus::take_reply(&store, run, &env.id)
            {
                status("working".into());
                return Ok(Value::String(reply.render()));
            }
            if Instant::now() >= deadline {
                status("working".into());
                return Ok(Value::String("No answer yet. Continue with what you can, or end your turn: Cosmo delivers the answer to you as a new message.".into()));
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }

    // ---- resources ------------------------------------------------------------

    fn resources(&self) -> Vec<Value> {
        let store = self.store();
        let mut out = vec![];
        let mut add = |uri: String, name: String, description: &str, mime: &str| out.push(json!({ "uri": uri, "name": name, "description": description, "mimeType": mime }));
        if store.path("intent.md").is_file() {
            add("cosmo://intent".into(), "intent".into(), "What the user wants (.cosmo/intent.md)", "text/markdown");
        }
        if store.path("requirements.json").is_file() {
            add("cosmo://requirements".into(), "requirements".into(), "The requirements (.cosmo/requirements.json)", "application/json");
        }
        if store.path("tasks.json").is_file() {
            add("cosmo://tasks".into(), "tasks".into(), "The task board (.cosmo/tasks.json)", "application/json");
        }
        if store.path("manifest.md").is_file() {
            add("cosmo://manifest".into(), "manifest".into(), "The engineering rules (.cosmo/manifest.md)", "text/markdown");
        }
        for n in crate::memory::list(&store) {
            add(format!("cosmo://memory/{}", n.name), format!("memory: {}", n.name), "A shared memory note", "text/markdown");
        }
        for (key, d) in crate::diagrams::list(&store) {
            add(format!("cosmo://diagram/{key}"), format!("diagram: {}", d.title), "A diagram as Cosmo's JSON", "application/json");
        }
        for sc in crate::screens::list(&store) {
            add(format!("cosmo://screen/{}", sc.name), format!("screen: {}", sc.title), "A UI screen's HTML", "text/html");
        }
        out
    }

    fn read_resource(&self, uri: &str) -> Option<Value> {
        let store = self.store();
        let text = |mime: &str, text: String| json!({ "uri": uri, "mimeType": mime, "text": text });
        let rest = uri.strip_prefix("cosmo://")?;
        match rest {
            "intent" => Some(text("text/markdown", crate::pipeline::intent(&store))),
            "requirements" => Some(text("application/json", serde_json::to_string_pretty(&crate::pipeline::requirements(&store)).ok()?)),
            "tasks" => Some(text("application/json", serde_json::to_string_pretty(&crate::tasks::load(&store)).ok()?)),
            "manifest" => Some(text("text/markdown", std::fs::read_to_string(store.path("manifest.md")).ok()?)),
            _ => {
                if let Some(name) = rest.strip_prefix("memory/") {
                    let n = crate::memory::list(&store).into_iter().find(|n| n.name == name)?;
                    return Some(text("text/markdown", n.body));
                }
                if let Some(key) = rest.strip_prefix("diagram/") {
                    let d = crate::diagrams::read(&crate::diagrams::path_of(&store, key).ok()?).ok()?;
                    return Some(text("application/json", serde_json::to_string_pretty(&d).ok()?));
                }
                let name = rest.strip_prefix("screen/").filter(|n| crate::screens::valid_name(n))?;
                Some(text("text/html", std::fs::read_to_string(crate::screens::html_path(&store, name)).ok()?))
            }
        }
    }

    // ---- stdio ----------------------------------------------------------------

    /// Serve on stdin / stdout until stdin closes. Each request runs on its
    /// own thread; answers are written whole, one per line. When stdin
    /// closes, a waiting `ask_user` stops at once and calls under way get a
    /// moment to answer (a client that pipes requests in and reads the
    /// answers); then the server ends without waiting for long waits
    /// (`agent_wait` and the like), which nobody would read.
    pub fn run(self) -> anyhow::Result<()> {
        let me = Arc::new(self);
        let out = Arc::new(Mutex::new(std::io::stdout()));
        let mut pending: Vec<std::thread::JoinHandle<()>> = vec![];
        let lines = std::io::stdin().lock().lines();
        for line in lines {
            let Ok(line) = line else { break };
            let (me, out) = (me.clone(), out.clone());
            pending.retain(|h| !h.is_finished());
            pending.push(std::thread::spawn(move || {
                if let Some(answer) = me.handle_line(&line)
                    && let Ok(mut o) = out.lock()
                {
                    let _ = writeln!(o, "{answer}");
                    let _ = o.flush();
                }
            }));
        }
        me.closed.store(true, Ordering::Relaxed);
        let grace = Instant::now() + Duration::from_secs(2);
        while pending.iter().any(|h| !h.is_finished()) && Instant::now() < grace {
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(())
    }
}

const INSTRUCTIONS: &str = "Cosmo is the desktop app this session runs in. Its tools let you see and drive the app \
(workspaces, terminals, other agents, files the user should look at, notices) and read and change the workspace's own \
files: tasks, shared memory, intent and requirements, manifest rules, diagrams and UI screens. Read memory_list and \
manifest_rules before you start; record what you learn with memory_add; ask the user with ask_user. Tools that need the \
app say so when it is not running; the file tools always work.";

/// How long to wait for an answer that may take `ms`: that and a margin.
fn patience(ms: u64) -> Duration {
    Duration::from_millis(ms) + Duration::from_secs(10)
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// A result as the text an agent reads: strings as they are, the rest as JSON.
fn text_of(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        v => serde_json::to_string_pretty(v).unwrap_or_default(),
    }
}

/// The tools' names (tests, docs).
pub fn tool_names() -> impl Iterator<Item = &'static str> {
    TOOLS.iter().map(|t| t.name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> (Serve, PathBuf) {
        let dir = crate::mcp::test_dir("serve");
        Store::new(&dir).ensure().unwrap();
        (Serve::new(dir.clone(), Some("run-1".into()), Some("lead".into())), dir)
    }

    fn req(id: u64, method: &str, params: Value) -> Value {
        json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
    }

    fn call(s: &Serve, name: &str, args: Value) -> (bool, String) {
        let r = s.handle(req(9, "tools/call", json!({ "name": name, "arguments": args }))).unwrap();
        let res = &r["result"];
        (res["isError"].as_bool().unwrap(), res["content"][0]["text"].as_str().unwrap().to_string())
    }

    #[test]
    fn initialize_ping_and_notifications() {
        let (s, _) = workspace();
        let r = s.handle(req(1, "initialize", json!({ "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "t", "version": "1" } }))).unwrap();
        assert_eq!(r["jsonrpc"], "2.0");
        assert_eq!(r["id"], 1);
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26", "a version we speak is kept");
        assert_eq!(r["result"]["serverInfo"]["name"], "cosmo");
        assert!(r["result"]["capabilities"]["tools"].is_object());
        let newer = s.handle(req(2, "initialize", json!({ "protocolVersion": "2099-01-01" }))).unwrap();
        assert_eq!(newer["result"]["protocolVersion"], PROTOCOL_VERSIONS[0], "else the newest");
        assert!(s.handle(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none(), "notifications get no answer");
        assert_eq!(s.handle(req(3, "ping", Value::Null)).unwrap()["result"], json!({}));
        // A string id comes back as it was.
        assert_eq!(s.handle(json!({ "jsonrpc": "2.0", "id": "a", "method": "ping" })).unwrap()["id"], "a");
    }

    #[test]
    fn errors_follow_json_rpc() {
        let (s, _) = workspace();
        let r = s.handle(req(4, "nope/never", json!({}))).unwrap();
        assert_eq!(r["error"]["code"], METHOD_NOT_FOUND);
        assert_eq!(r["id"], 4);
        assert_eq!(s.handle_line("{not json").unwrap()["error"]["code"], PARSE_ERROR);
        assert!(s.handle_line("   ").is_none());
        assert_eq!(s.handle(json!({ "jsonrpc": "2.0", "id": 5 })).unwrap()["error"]["code"], INVALID_REQUEST);
        let unknown = s.handle(req(6, "tools/call", json!({ "name": "nope", "arguments": {} }))).unwrap();
        assert_eq!(unknown["error"]["code"], INVALID_PARAMS);
        let batch = s.handle(json!([req(7, "ping", json!({})), { "jsonrpc": "2.0", "method": "notifications/initialized" }])).unwrap();
        assert_eq!(batch.as_array().unwrap().len(), 1, "a batch answers its requests only");
    }

    #[test]
    fn every_tool_has_a_valid_schema() {
        let (s, _) = workspace();
        let r = s.handle(req(1, "tools/list", json!({}))).unwrap();
        let tools = r["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), TOOLS.len());
        let mut names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        for want in ["app_status", "terminal_read", "agent_start", "agent_wait", "file_open", "notification_show", "task_list", "task_add", "memory_add", "manifest_rules", "diagram_read", "ask_user"] {
            assert!(names.contains(&want), "{want} is offered");
        }
        for t in tools {
            let name = t["name"].as_str().unwrap();
            // Agents take tool names of letters, digits, _ and -, at most 64 long.
            assert!(!name.is_empty() && name.len() <= 64 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'), "{name}");
            assert!(t["description"].as_str().is_some_and(|d| d.len() > 20), "{name} says what it does");
            let schema = &t["inputSchema"];
            assert_eq!(schema["type"], "object", "{name}");
            let props = schema["properties"].as_object().unwrap();
            for (p, ps) in props {
                let ty = ps["type"].as_str().unwrap();
                assert!(["string", "integer", "boolean", "object", "array"].contains(&ty), "{name}.{p}: {ty}");
                if ty == "array" {
                    assert_eq!(ps["items"]["type"], "string", "{name}.{p}");
                }
            }
            for r in schema["required"].as_array().into_iter().flatten() {
                assert!(props.contains_key(r.as_str().unwrap()), "{name} requires a parameter it has");
            }
        }
        names.sort();
        let total = names.len();
        names.dedup();
        assert_eq!(names.len(), total, "no tool twice");
    }

    #[test]
    fn tasks_through_tools() {
        let (s, _) = workspace();
        let (err, text) = call(&s, "task_add", json!({ "title": "Write the parser", "detail": "done when tests pass", "requirements": ["R-001"] }));
        assert!(!err, "{text}");
        let added: Value = serde_json::from_str(&text).unwrap();
        let id = added["id"].as_str().unwrap().to_string();
        assert_eq!(added["status"], "todo");
        let (err, text) = call(&s, "task_update", json!({ "id": id, "status": "doing", "requirements": ["R-002"] }));
        assert!(!err, "{text}");
        let (_, list) = call(&s, "task_list", json!({ "status": "doing" }));
        let list: Value = serde_json::from_str(&list).unwrap();
        assert_eq!(list["tasks"].as_array().unwrap().len(), 1);
        assert_eq!(list["tasks"][0]["requirements"], json!(["R-001", "R-002"]));
        let (_, none) = call(&s, "task_list", json!({ "status": "done" }));
        assert_eq!(serde_json::from_str::<Value>(&none).unwrap()["tasks"], json!([]));
        assert!(call(&s, "task_update", json!({ "id": "t-missing", "status": "done" })).0, "an unknown id is the tool's error");
        assert!(call(&s, "task_list", json!({ "status": "later" })).0);
        assert!(call(&s, "task_add", json!({})).0, "a title is required");
    }

    #[test]
    fn memory_requirements_and_resources() {
        let (s, dir) = workspace();
        let (err, text) = call(&s, "memory_add", json!({ "topic": "decisions", "text": "Use SQLite" }));
        assert!(!err, "{text}");
        let (_, list) = call(&s, "memory_list", json!({}));
        assert!(list.contains("decisions"));
        let (err, body) = call(&s, "memory_read", json!({ "name": "decisions" }));
        assert!(!err && body.contains("Use SQLite") && body.contains("(lead,"), "{body}");
        assert!(call(&s, "memory_read", json!({ "name": "../../etc/passwd" })).0, "only notes in the folder");
        std::fs::write(dir.join(".cosmo/intent.md"), "# A todo app\n").unwrap();
        let (_, reqs) = call(&s, "requirements_read", json!({}));
        assert!(reqs.contains("A todo app"));
        let (_, rules) = call(&s, "manifest_rules", json!({}));
        assert!(rules.contains("no manifest"));
        let (_, diagrams) = call(&s, "diagram_list", json!({}));
        assert_eq!(serde_json::from_str::<Value>(&diagrams).unwrap()["diagrams"], json!([]));
        let res = s.handle(req(1, "resources/list", json!({}))).unwrap();
        let uris: Vec<&str> = res["result"]["resources"].as_array().unwrap().iter().filter_map(|r| r["uri"].as_str()).collect();
        assert!(uris.contains(&"cosmo://intent") && uris.contains(&"cosmo://memory/decisions"), "{uris:?}");
        let read = s.handle(req(2, "resources/read", json!({ "uri": "cosmo://intent" }))).unwrap();
        assert_eq!(read["result"]["contents"][0]["text"], "# A todo app\n");
        let missing = s.handle(req(3, "resources/read", json!({ "uri": "cosmo://memory/none" }))).unwrap();
        assert_eq!(missing["error"]["code"], RESOURCE_NOT_FOUND);
    }

    #[test]
    fn questions_and_messages_go_on_the_bus() {
        let (s, dir) = workspace();
        let (err, text) = call(&s, "ask_user", json!({ "question": "Which database?", "wait_seconds": 0 }));
        assert!(!err, "{text}");
        let (err, _) = call(&s, "send_message", json!({ "to": "reviewer", "text": "ready" }));
        assert!(!err);
        let (posted, _) = bus::read_outbox(&Store::new(&dir), 0);
        assert_eq!(posted.len(), 2);
        assert_eq!((posted[0].kind, posted[0].to.as_deref(), posted[0].from_run.as_deref()), (Kind::Ask, Some("user"), Some("run-1")));
        assert_eq!((posted[1].kind, posted[1].to.as_deref(), posted[1].from_role.as_str()), (Kind::Send, Some("reviewer"), "lead"));
        // Outside a workspace nothing is written.
        let bare = crate::mcp::test_dir("serve-bare");
        let outside = Serve::new(bare.clone(), None, None);
        assert!(call(&outside, "task_add", json!({ "title": "x" })).0);
        assert!(!bare.join(".cosmo").exists());
    }

    #[test]
    fn plan_access_offers_only_tools_that_read_ask_or_tell() {
        let (s, _) = workspace();
        let s = s.with_access(Access::Plan);
        let r = s.handle(req(1, "tools/list", json!({}))).unwrap();
        let names: Vec<&str> = r["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        for open in ["terminal_read", "agent_list", "task_list", "memory_read", "diagram_read", "ask_user", "send_message", "notification_show"] {
            assert!(names.contains(&open), "{open} stays");
        }
        for closed in ["terminal_send", "terminal_create", "agent_start", "agent_prompt", "app_call", "task_add", "task_update", "memory_add", "file_open"] {
            assert!(!names.contains(&closed), "{closed} is not offered");
            let r = s.handle(req(2, "tools/call", json!({ "name": closed, "arguments": {} }))).unwrap();
            assert_eq!(r["error"]["code"], INVALID_PARAMS, "{closed} is refused");
        }
        assert!(!call(&s, "task_list", json!({})).0);
        assert_eq!(Access::parse("plan"), Some(Access::Plan));
        assert_eq!(Access::parse("Full"), Some(Access::Full));
        assert_eq!(Access::parse("root"), None, "an unknown access is never full access");
        assert_eq!(Access::of(crate::providers::Permission::Plan), Access::Plan);
        assert_eq!(Access::of(crate::providers::Permission::Auto), Access::Full);
    }

    /// A waiting question takes its answer alone: messages that arrive
    /// meanwhile, before and after it, stay unread for Cosmo to deliver.
    #[test]
    fn a_waiting_question_takes_only_its_answer() {
        let (s, dir) = workspace();
        let store = Store::new(&dir);
        let s = Arc::new(s);
        let asking = s.clone();
        let waiter = std::thread::spawn(move || call(&asking, "ask_user", json!({ "question": "Which database?", "wait_seconds": 60 })));
        let started = Instant::now();
        let ask = loop {
            let (posted, _) = bus::read_outbox(&store, 0);
            if let Some(a) = posted.into_iter().find(|m| m.kind == Kind::Ask) {
                break a;
            }
            assert!(started.elapsed() < Duration::from_secs(10), "the question is posted");
            std::thread::sleep(Duration::from_millis(20));
        };
        bus::deliver(&store, "run-1", &Envelope::new(Kind::Send, "reviewer", "first")).unwrap();
        std::thread::sleep(Duration::from_millis(700));
        let mut reply = Envelope::new(Kind::Reply, "user", "Postgres");
        reply.reply_to = Some(ask.id.clone());
        bus::deliver(&store, "run-1", &reply).unwrap();
        bus::deliver(&store, "run-1", &Envelope::new(Kind::Send, "tester", "second")).unwrap();
        let (err, text) = waiter.join().unwrap();
        assert!(!err, "{text}");
        assert!(text.contains("Postgres") && !text.contains("first") && !text.contains("second"), "{text}");
        let rest: Vec<String> = bus::take_mailbox(&store, "run-1").into_iter().map(|m| m.body).collect();
        assert_eq!(rest, ["first", "second"], "the other messages stay for Cosmo");
    }

    #[test]
    fn a_cancelled_or_abandoned_question_stops_reading_the_mailbox() {
        let (s, dir) = workspace();
        let store = Store::new(&dir);
        let s = Arc::new(s);
        let asking = s.clone();
        let started = Instant::now();
        let waiter = std::thread::spawn(move || asking.handle(req(42, "tools/call", json!({ "name": "ask_user", "arguments": { "question": "Which?", "wait_seconds": 60 } }))).unwrap());
        std::thread::sleep(Duration::from_millis(300));
        assert!(s.handle(json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 42, "reason": "user" } })).is_none());
        let answer = waiter.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(10), "it stopped waiting");
        assert_eq!(answer["result"]["content"][0]["text"], "Cancelled.");
        // A reply arriving now stays for Cosmo to deliver.
        bus::deliver(&store, "run-1", &Envelope::new(Kind::Send, "user", "Postgres")).unwrap();
        std::thread::sleep(Duration::from_millis(600));
        assert!(bus::has_unread(&store, "run-1"));

        // The client gone (stdin closed): the same.
        s.closed.store(true, Ordering::Relaxed);
        let (err, text) = call(&s, "ask_user", json!({ "question": "Still there?", "wait_seconds": 60 }));
        assert!(!err && text == "Cancelled.", "{text}");
        assert!(bus::has_unread(&store, "run-1"));
    }

    #[test]
    fn app_tools_say_when_the_app_is_not_running() {
        // Not while the control test runs an "app" in this process.
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let (s, _) = workspace();
        if !control::instances().is_empty() {
            return;
        }
        let (err, text) = call(&s, "app_status", json!({}));
        assert!(err && text.contains("not running"), "{text}");
        let (err, text) = call(&s, "app_call", json!({ "method": "nope.never" }));
        assert!(err && text.contains("unknown method"), "{text}");
        let (err, methods) = call(&s, "api_methods", json!({}));
        assert!(!err && methods.contains("agent.start"), "the schema needs no app");
    }
}
