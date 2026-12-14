//! Antigravity CLI (`agy`): the chat of a running session, read from the
//! step transcript it writes.
//!
//! Each conversation lives in `~/.gemini/antigravity-cli/brain/<id>/` and
//! its steps are appended to `.system_generated/logs/transcript_full.jsonl`
//! (`transcript.jsonl` carries the same steps with shortened output). A
//! step is one JSON object: the user's prompt, a model response (reply,
//! reasoning and tool calls), the result of one tool call, or a system
//! notice. The transcript does not say which folder the conversation ran
//! in; `history.jsonl` in the home does. The conversation id is the
//! session id (`agy --conversation <id>`).

use super::follow::{JsonlReader, Layout};
use super::transcripts::{Emit, FolderIndex};
use super::{ChatOp, ReaderContext, Signal};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const TRANSCRIPTS: [&str; 2] = ["transcript_full.jsonl", "transcript.jsonl"];

pub fn reader(ctx: ReaderContext) -> JsonlReader<Agy> {
    let home = crate::home::dir_or_default().join(".gemini").join("antigravity-cli");
    JsonlReader::new(ctx, Agy::at(home))
}

pub struct Agy {
    brain: PathBuf,
    history: FolderIndex,
}

impl Agy {
    pub fn at(home: PathBuf) -> Agy {
        Agy { brain: home.join("brain"), history: FolderIndex::new(home.join("history.jsonl"), "conversationId", "workspace") }
    }

    fn transcript_of(conversation: &Path) -> Option<PathBuf> {
        let logs = conversation.join(".system_generated").join("logs");
        TRANSCRIPTS.iter().map(|name| logs.join(name)).find(|p| p.is_file())
    }
}

/// The conversation id of `brain/<id>/.system_generated/logs/<file>`.
fn conversation_of(transcript: &Path) -> Option<String> {
    let mut up = transcript.ancestors().skip(1);
    let (logs, generated, conversation) = (up.next()?, up.next()?, up.next()?);
    if logs.file_name()? != "logs" || generated.file_name()? != ".system_generated" {
        return None;
    }
    Some(conversation.file_name()?.to_string_lossy().into_owned())
}

impl Layout for Agy {
    fn recent(&self, since: SystemTime) -> Vec<PathBuf> {
        let Ok(entries) = std::fs::read_dir(&self.brain) else { return Vec::new() };
        let changed = |p: &PathBuf| std::fs::metadata(p).is_ok_and(|m| m.len() > 0 && m.modified().is_ok_and(|t| t >= since));
        entries.flatten().filter_map(|e| Agy::transcript_of(&e.path())).filter(changed).collect()
    }

    fn by_id(&self, session: &str) -> Option<PathBuf> {
        Agy::transcript_of(&self.brain.join(session))
    }

    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>) {
        let id = conversation_of(file);
        let folder = id.as_deref().and_then(|i| self.history.folder_of(i));
        (id, folder)
    }

    fn line(&mut self, line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
        if let Ok(step) = serde_json::from_str::<Step>(line) {
            step.emit(&mut Emit { ops, signals });
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Step {
    /// A number, or a numeric string in some builds.
    step_index: Value,
    source: Option<String>,
    #[serde(rename = "type")]
    kind: Option<String>,
    status: Option<String>,
    content: Option<String>,
    thinking: Option<String>,
    error: Option<String>,
    tool_calls: Option<Vec<Call>>,
    created_at: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Call {
    name: Option<String>,
    args: Value,
}

impl Step {
    fn index(&self) -> Option<u64> {
        self.step_index.as_u64().or_else(|| self.step_index.as_str()?.trim().parse().ok())
    }

    /// An exhausted quota this step reports (an error step), when it still
    /// holds: its reset is ahead, or the step is recent (not one read back
    /// from an old transcript).
    fn usage_limit(&self, now: i64) -> Option<crate::session::limits::UsageLimit> {
        if self.status.as_deref() != Some("ERROR") {
            return None;
        }
        let text = [self.error.as_deref(), self.content.as_deref()].into_iter().flatten().collect::<Vec<_>>().join("\n");
        let limit = crate::session::limits::error_limit(&text, now)?;
        let at = self.created_at.as_deref().and_then(|t| t.parse::<jiff::Timestamp>().ok()).map(|t| t.as_second());
        let current = match limit.resets_at {
            Some(reset) => reset > now,
            None => at.is_none_or(|t| t >= now - 600),
        };
        current.then_some(limit)
    }

    fn emit(&self, out: &mut Emit) {
        let Some(n) = self.index() else { return };
        if let Some(limit) = self.usage_limit(crate::model::now()) {
            // The turn is over first; the limit then moves the session or waits.
            out.signal(Signal::TurnEnded);
            out.signal(Signal::UsageLimit(limit));
            return;
        }
        let key = |part: &str| Some(format!("agy:{n}:{part}"));
        let content = self.content.as_deref().unwrap_or_default();
        match (self.source.as_deref().unwrap_or_default(), self.kind.as_deref().unwrap_or_default()) {
            ("USER_EXPLICIT" | "USER", "USER_INPUT" | "REQUEST") => out.prompt(key("u"), prompt_of(content)),
            ("MODEL", "PLANNER_RESPONSE") => {
                out.thought(key("th"), self.thinking.as_deref().unwrap_or_default());
                out.reply(key("t"), content);
                let calls = self.tool_calls.as_deref().unwrap_or_default();
                // Call i of this response is answered by step n + 1 + i.
                for (i, call) in (n + 1..).zip(calls) {
                    out.call(&format!("agy:{i}"), call.name.as_deref().unwrap_or("tool"), &call.args);
                }
                if calls.is_empty() && !content.trim().is_empty() {
                    out.signal(Signal::TurnEnded);
                }
            }
            ("MODEL", "GENERIC") => {
                let id = format!("agy:{n}");
                match self.status.as_deref() {
                    Some("ERROR") => {
                        let why = self.error.as_deref().filter(|e| !e.trim().is_empty()).map(str::to_string).unwrap_or_else(|| without_timing(content));
                        out.result(&id, why, false);
                    }
                    Some("CANCELED") => out.result(&id, "Canceled".into(), false),
                    _ => out.result(&id, without_timing(content), true),
                }
            }
            _ => {}
        }
    }
}

/// What the person typed: the `<USER_REQUEST>` element of the input (agy
/// wraps it with metadata such as the local time).
fn prompt_of(content: &str) -> &str {
    const OPEN: &str = "<USER_REQUEST>";
    let Some(at) = content.find(OPEN) else { return content.trim() };
    let inner = &content[at + OPEN.len()..];
    inner.rfind("</USER_REQUEST>").map_or(inner, |end| &inner[..end]).trim()
}

/// Tool output without the `Created At:` / `Completed At:` header lines.
fn without_timing(content: &str) -> String {
    let mut lines = content.lines().peekable();
    while lines.next_if(|l| l.starts_with("Created At:") || l.starts_with("Completed At:")).is_some() {}
    lines.collect::<Vec<_>>().join("\n").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transcripts::{test_context, test_home, write_lines};
    use crate::session::{Chat, ChatItem, SourceReader, ToolStatus};

    const STEPS: &[&str] = &[
        r#"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"2026-12-03T10:01:09Z","content":"<USER_REQUEST>\nprint 7\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-03T13:01:09+03:00.\n</ADDITIONAL_METADATA>"}"#,
        r#"{"step_index":"1","source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","model":"m","thinking":"Run it.","tool_calls":[{"name":"run_command","args":{"CommandLine":"python -c \"print(7)\"","toolSummary":"Run python"}},{"name":"write_file","args":{"Path":"C:\\w\\seven.txt","Content":"7\n","Overwrite":true}}]}"#,
        r#"{"step_index":2,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created At: 2026-12-03T13:01:12+03:00\nCompleted At: 2026-12-03T13:01:13+03:00\n7"}"#,
        r#"{"step_index":3,"source":"MODEL","type":"GENERIC","status":"ERROR","error":"permission check failed: user denied permission","content":"Created At: x\nEncountered error"}"#,
        r#"{"step_index":4,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"notice"}"#,
        r#"{"step_index":5,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"It printed **7**."}"#,
    ];

    fn parse_all(lines: &[&str]) -> (Vec<ChatOp>, Vec<Signal>) {
        let mut agy = Agy::at(PathBuf::from("/nowhere"));
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        for l in lines {
            agy.line(l, &mut ops, &mut signals);
        }
        (ops, signals)
    }

    #[test]
    fn steps_become_chat() {
        let (ops, signals) = parse_all(STEPS);
        let mut chat = Chat::new();
        chat.apply(ops);
        let e = chat.entries();
        assert!(matches!(&e[0].item, ChatItem::UserMessage { text } if text == "print 7"), "{e:?}");
        assert!(matches!(&e[1].item, ChatItem::Thinking { text } if text == "Run it."));
        assert!(matches!(&e[2].item, ChatItem::ToolCall { input, output: Some(o), status: ToolStatus::Ok, .. } if input == "python -c \"print(7)\"" && o == "7"));
        assert!(matches!(&e[3].item, ChatItem::ToolCall { status: ToolStatus::Error, output: Some(o), .. } if o.contains("denied")));
        assert!(matches!(&e[4].item, ChatItem::Diff { file, .. } if file.ends_with("seven.txt")));
        assert!(matches!(&e[5].item, ChatItem::AgentText { text } if text == "It printed **7**."));
        assert_eq!(e.len(), 6);
        assert_eq!(signals, vec![Signal::TurnStarted, Signal::TurnEnded]);
    }

    #[test]
    fn an_exhausted_quota_is_a_usage_limit() {
        let now = crate::model::now();
        let at = jiff::Timestamp::from_second(now).unwrap().to_string();
        let line = serde_json::json!({"step_index": 4, "source": "MODEL", "type": "GENERIC", "status": "ERROR", "created_at": at, "error": "RESOURCE_EXHAUSTED: You have exhausted your capacity on this model."}).to_string();
        let (_, signals) = parse_all(&[&line]);
        assert!(signals.iter().any(|s| matches!(s, Signal::UsageLimit(_))));
        // An old one read back is not.
        let old = serde_json::json!({"step_index": 4, "source": "MODEL", "type": "GENERIC", "status": "ERROR", "created_at": "2020-01-01T00:00:00Z", "error": "Quota exceeded"}).to_string();
        let (_, signals) = parse_all(&[&old]);
        assert!(!signals.iter().any(|s| matches!(s, Signal::UsageLimit(_))));
    }

    #[test]
    fn cancelled_and_odd_steps() {
        let (ops, _) = parse_all(&[r#"{"step_index":9,"source":"MODEL","type":"GENERIC","status":"CANCELED"}"#, r#"{"source":"MODEL","type":"PLANNER_RESPONSE","content":"no index"}"#, "not json"]);
        assert!(matches!(&ops[..], [ChatOp::ToolResult { id, ok: false, output }] if id == "agy:9" && output == "Canceled"), "{ops:?}");
        assert_eq!(prompt_of("plain prompt "), "plain prompt");
        assert_eq!(without_timing("Created At: a\nbody\nCreated At: kept"), "body\nCreated At: kept");
    }

    /// The run's conversation is found through `history.jsonl`, read as it
    /// grows, and its id becomes the session id.
    #[test]
    fn finds_the_conversation_of_the_run_folder() {
        let home = test_home("agy");
        let logs = |id: &str| home.join("brain").join(id).join(".system_generated").join("logs");
        for id in ["mine", "other"] {
            write_lines(&logs(id).join("transcript_full.jsonl"), &[STEPS[0].to_string()]);
        }
        let cwd = home.join("work");
        let history = [
            serde_json::json!({"display": "x", "timestamp": 1, "workspace": cwd, "conversationId": "mine"}).to_string(),
            serde_json::json!({"display": "y", "timestamp": 2, "workspace": home.join("elsewhere"), "conversationId": "other"}).to_string(),
        ];
        write_lines(&home.join("history.jsonl"), &history);
        let mut r = JsonlReader::new(test_context(cwd), Agy::at(home.clone()));
        let (ops, signals) = r.poll();
        assert!(signals.contains(&Signal::SessionId("mine".into())), "{signals:?}");
        assert_eq!(ops.len(), 1);
        let mut f = std::fs::OpenOptions::new().append(true).open(logs("mine").join("transcript_full.jsonl")).unwrap();
        std::io::Write::write_all(&mut f, format!("{}\n", STEPS[5]).as_bytes()).unwrap();
        let (ops, _) = r.poll();
        assert!(matches!(&ops[..], [ChatOp::Upsert(_, ChatItem::AgentText { .. })]), "{ops:?}");
        std::fs::remove_dir_all(home).ok();
    }
}
