//! Fork from a response, side chats (`/btw`, `/side`), Rewind to here with
//! its file snapshots, and the account a session runs under (see
//! [`crate::session::fork`], [`crate::checkpoints`], [`crate::accounts`]).

use super::*;
use crate::accounts::{self, Provider};
use crate::checkpoints;
use crate::session::fork;

/// A fork about to start ([`Orchestrator::fork`]).
struct ForkPlan {
    spec: RunSpec,
    chat: Chat,
    account: Option<String>,
    /// Claude: the copied conversation it resumes (session id, transcript).
    resume: Option<(String, PathBuf)>,
    /// Other agents: the carried conversation for its first message.
    carry: Option<PathBuf>,
    next: LaunchMode,
}

/// What Rewind to here may do for a message.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RewindCheck {
    /// A snapshot of the workspace files from before the message exists
    /// (Also rewind workspace files can be offered).
    pub files: bool,
}

impl Handle {
    /// Claude's config folder for this session: its account's, else the default.
    pub(super) fn claude_home(&self) -> PathBuf {
        accounts::home_for(Provider::Claude, self.account.as_deref())
    }

    /// The agent's transcript of this session (Claude), if it is on disk.
    fn claude_transcript(&self) -> Option<PathBuf> {
        let session = self.info.session.as_ref()?;
        self.source
            .0
            .clone()
            .filter(|p| p.is_file())
            .or_else(|| Some(session::claude::transcript_path_in(&self.claude_home(), &self.info.cwd, session)))
            .filter(|p| p.is_file())
    }
}

/// Where a fork of `entries` ends (exclusive): after the turn holding `at`
/// (up to the next message of the user), or by default through the last
/// finished turn (the running one is left out).
pub(super) fn fork_end(entries: &[ChatEntry], at: Option<usize>, working: bool) -> usize {
    let is_user = |e: &ChatEntry| matches!(&e.item, ChatItem::UserMessage { .. }) || matches!(&e.item, ChatItem::Message { from, .. } if from == "you");
    match at {
        Some(i) => entries.iter().enumerate().skip(i + 1).find(|(_, e)| is_user(e)).map(|(j, _)| j).unwrap_or(entries.len()),
        None if working => entries.iter().rposition(is_user).unwrap_or(entries.len()),
        None => entries.len(),
    }
}

/// The user's and the agent's turns of chat entries (as [`Orchestrator::turns`]).
fn turns_of(entries: &[ChatEntry]) -> Vec<session::history::Turn> {
    let mut out: Vec<session::history::Turn> = Vec::new();
    for e in entries {
        let (user, text) = match &e.item {
            ChatItem::UserMessage { text } => (true, text),
            ChatItem::Message { from, text } if from == "you" => (true, text),
            ChatItem::AgentText { text } => (false, text),
            _ => continue,
        };
        match out.last_mut() {
            Some(last) if !user && !last.user => {
                last.text.push_str("\n\n");
                last.text.push_str(text);
            }
            _ => out.push(session::history::Turn { user, text: text.clone() }),
        }
    }
    out
}

impl Orchestrator {
    /// The account a session runs under: `(provider, label)`; `None` for
    /// agents without accounts and for the System default.
    pub fn account_of(&self, id: &str) -> Option<String> {
        let h = self.handle(id)?;
        Provider::of(h.info.agent)?;
        accounts::get().get(h.account.as_deref()?).map(|a| a.label.clone())
    }

    /// The saved account a session runs under (`None`: System default, or
    /// an agent without accounts).
    pub fn account_id(&self, id: &str) -> Option<String> {
        self.handle(id)?.account.clone()
    }

    /// The account switch in the chat: the session's agent stops and
    /// resumes its conversation on `account` (`None`: System default),
    /// which reads the shared conversation records; later starts keep it.
    /// Not while the agent works (its turn would be cut off).
    pub fn switch_account(&mut self, id: &str, account: Option<String>) -> anyhow::Result<()> {
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let Some(provider) = Provider::of(self.runs[ix].info.agent) else { anyhow::bail!("this agent has no accounts") };
        if let Some(a) = account.as_deref()
            && accounts::get().get(a).is_none_or(|a| a.provider != provider)
        {
            anyhow::bail!(crate::i18n::t("accounts.gone"));
        }
        if self.runs[ix].account == account {
            return Ok(());
        }
        let state = self.runs[ix].info.state;
        if matches!(state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent) {
            anyhow::bail!(crate::i18n::t("accounts.switch_busy"));
        }
        self.runs[ix].account_chosen = true;
        if state != RunState::Queued && (state.is_live() || self.runs[ix].conversation_exists()) {
            self.move_to_account(ix, account, false)
        } else {
            // Nothing to carry: the next start uses it.
            self.runs[ix].account = account;
            self.ws.events.bump(Domain::Runs);
            Ok(())
        }
    }

    /// The account (config folder and its variable) for a launch. A new
    /// conversation takes the provider's active account; a resumed one
    /// keeps the account it was made under (its records are there).
    pub(super) fn launch_account(&mut self, ix: usize, new_conversation: bool) -> (Option<PathBuf>, Vec<(String, String)>) {
        let h = &mut self.runs[ix];
        let Some(provider) = Provider::of(h.info.agent) else { return (None, vec![]) };
        let all = accounts::get();
        if new_conversation && !h.account_chosen {
            h.account = all.active(provider).map(|a| a.id.clone());
        }
        let Some(a) = h.account.as_deref().and_then(|id| all.get(id)).filter(|a| a.provider == provider).cloned() else {
            return (None, vec![]);
        };
        let home = accounts::home(&a);
        let system = provider.system_home();
        if let Err(e) = accounts::prepare_home(&a, &home, &system) {
            crate::store::log_warn(&format!("account {}: {e:#}", a.label));
        }
        if provider == Provider::Codex {
            accounts::mirror_codex_config(&system, &home);
        }
        let env = accounts::env_for(provider, &home);
        // Claude and Codex read their records from the account's folder;
        // Antigravity's are the shared ones of the user's home.
        ((provider != Provider::Antigravity).then_some(home), env)
    }

    /// A session stopped on a usage limit: with "Switch accounts
    /// automatically" on, its account cools down until the reset, the next
    /// eligible account becomes active, and the session moves to it and
    /// goes on (automatic account switch). Returns whether it moved.
    pub(super) fn after_limit(&mut self, ix: usize, limit: &session::limits::UsageLimit) -> bool {
        let Some(provider) = Provider::of(self.runs[ix].info.agent) else { return false };
        if !accounts::get().auto_switch {
            return false;
        }
        let now = now();
        let until = limit.resets_at.filter(|t| *t > now).unwrap_or(now + accounts::DEFAULT_COOLDOWN_SECS);
        let current = self.runs[ix].account.clone();
        let next = accounts::update(|a| {
            a.prune(now);
            a.cool_down(provider, current.as_deref(), until);
            let next = a.next_lane(provider, current.as_deref(), now);
            if let Some(n) = &next {
                a.set_active(provider, n.as_deref());
            }
            next
        })
        .ok()
        .flatten();
        match next {
            Some(next) => self.move_to_account(ix, next, true).is_ok(),
            None => false,
        }
    }

    /// Move a session's conversation to another account's folder and start
    /// its agent there; `go_on` sends the continuation.
    fn move_to_account(&mut self, ix: usize, account: Option<String>, go_on: bool) -> anyhow::Result<()> {
        let Some(provider) = Provider::of(self.runs[ix].info.agent) else { anyhow::bail!("this agent has no accounts") };
        let from = accounts::home_for(provider, self.runs[ix].account.as_deref());
        let to = accounts::home_for(provider, account.as_deref());
        let label = account.as_deref().and_then(|id| accounts::get().get(id).map(|a| a.label.clone())).unwrap_or_else(|| crate::i18n::t("accounts.system_default"));
        let h = &mut self.runs[ix];
        // Conversations are shared between accounts: this only copies one
        // the old account kept by itself (a link stands there now).
        let source = match provider {
            Provider::Claude => h.claude_transcript(),
            Provider::Codex => h.source.0.clone().filter(|p| p.is_file()),
            Provider::Antigravity => None,
        };
        if let Some(src) = source {
            let dest = accounts::carry_conversation(&src, &from, &to)?;
            let len = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
            h.source = (Some(dest), len);
        }
        h.account = account;
        if let Some(t) = h.term() {
            t.kill();
        }
        // Taken, not only finished: left in place, its last position (the
        // old account's file) would be copied back over the new source.
        if let Some(f) = h.follower.take() {
            f.finish();
        }
        h.info.state = RunState::Stopped;
        h.info.ended = Some(now());
        h.info.limit_reset = None;
        if let Ok(mut c) = h.chat.lock() {
            let key = if go_on { "accounts.switched" } else { "accounts.moved" };
            c.push(ChatItem::Status { text: crate::i18n::tf(key, &[("account", &label)]) });
        }
        let resume = h.info.session.clone().filter(|_| h.conversation_exists());
        match resume {
            Some(session) if go_on => self.relaunch(ix, LaunchMode::Resume { session, text: session::limits::CONTINUE_MESSAGE.to_string() }),
            Some(session) => self.relaunch(ix, LaunchMode::Resume { session, text: String::new() }),
            None => {}
        }
        self.ws.events.bump(Domain::Runs);
        Ok(())
    }

    /// Take a file snapshot before each new prompt of a Claude session
    /// (Rewind to here can then also rewind the workspace files).
    pub(super) fn checkpoint_prompts(&mut self) {
        for h in &mut self.runs {
            if h.info.chat_source != ChatSource::ClaudeTranscript {
                continue;
            }
            let latest = h.chat.lock().ok().and_then(|c| c.entries().iter().rev().find(|e| matches!(e.item, ChatItem::UserMessage { .. })).map(|e| e.seq));
            let Some(seq) = latest else { continue };
            if h.checkpointed.is_some_and(|done| seq <= done) {
                continue;
            }
            h.checkpointed = Some(seq);
            let (cwd, refname) = (h.info.cwd.clone(), checkpoints::ref_name(&h.info.id, seq));
            std::thread::spawn(move || {
                // Not a git repository: no snapshot (and no file rewind).
                let _ = checkpoints::capture(&cwd, &refname);
            });
        }
    }

    /// Whether a session can be forked now: it has a conversation.
    pub fn can_fork(&self, id: &str) -> bool {
        self.handle(id).is_some_and(|h| h.chat.lock().is_ok_and(|c| c.entries().iter().any(|e| matches!(e.item, ChatItem::AgentText { .. }))))
    }

    /// "Fork from this response": a new session next to this one
    /// with the conversation through the turn of chat item `at` (`None`:
    /// the latest finished turn) and the same folder, agent, model and
    /// permission mode; `question` is sent in it at once (a side chat,
    /// `/btw`). The original stays as it is. Returns the new session's id.
    pub fn fork(&mut self, id: &str, at: Option<usize>, question: Option<&str>) -> anyhow::Result<String> {
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        let plan = self.plan_fork(ix, at, question)?;
        let ForkPlan { spec, chat, account, resume, carry, next } = plan;
        Ok(self.start_with(spec, move |nh| {
            if let Ok(mut c) = nh.chat.lock() {
                *c = chat;
            }
            nh.account = account;
            if let Some((session, dest)) = resume {
                let len = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
                nh.info.session = Some(session);
                nh.source = (Some(dest), len);
            }
            nh.carry = carry;
            nh.next = next;
        }))
    }

    /// What a fork starts with (see [`Orchestrator::fork`]): its chat, the
    /// Claude transcript copy it resumes or the carried conversation, and
    /// how its agent starts.
    fn plan_fork(&self, ix: usize, at: Option<usize>, question: Option<&str>) -> anyhow::Result<ForkPlan> {
        let h = &self.runs[ix];
        let working = matches!(h.info.state, RunState::Working | RunState::Waiting);
        let (end, entries) = {
            let c = h.chat.lock().map_err(|_| anyhow::anyhow!("chat unavailable"))?;
            let entries = c.entries().to_vec();
            (fork_end(&entries, at, working), entries)
        };
        if !entries[..end].iter().any(|e| matches!(e.item, ChatItem::AgentText { .. })) {
            anyhow::bail!(crate::i18n::t("fork.empty"));
        }
        let question = question.map(str::trim).filter(|q| !q.is_empty()).map(str::to_string);
        let title = crate::i18n::tf(if question.is_some() { "fork.side_title" } else { "fork.title" }, &[("title", &h.info.title)]);
        let mut seat = h.spec.seat.clone();
        seat.role = "lead".into();
        let spec = RunSpec { title, seat, cwd: Some(h.info.cwd.clone()), is_leader: true, plain: true, ..RunSpec::default() };
        let note = ChatItem::Status { text: crate::i18n::tf("fork.from", &[("title", &h.info.title)]) };
        let finish = |mut chat: Chat| {
            chat.push(note.clone());
            if let Some(q) = &question {
                chat.user_message(q);
            }
            chat
        };
        // Claude forks its own conversation: a copy of the transcript
        // through the last record of that turn, resumed.
        let cut = (h.info.chat_source == ChatSource::ClaudeTranscript)
            .then(|| entries[..end].iter().rev().find_map(|e| e.key.as_deref().and_then(fork::record_uuid).map(str::to_string)))
            .flatten();
        if let (Some(uuid), Some(path)) = (cut, h.claude_transcript()) {
            let new = session::new_uuid();
            let (dest, renamed) = fork::copy_claude_through(&path, &uuid, &new)?;
            let chat = finish(h.chat.lock().map_err(|_| anyhow::anyhow!("chat unavailable"))?.forked(end, |k| fork::rekey(k, &renamed)));
            let next = LaunchMode::Resume { session: new.clone(), text: question.clone().unwrap_or_default() };
            return Ok(ForkPlan { spec, chat, account: h.account.clone(), resume: Some((new, dest)), carry: None, next });
        }
        // Other agents: the conversation is carried in a file.
        let _ = std::fs::create_dir_all(self.ws.store.runs_dir());
        let file = self.ws.store.runs_dir().join(format!("fork-{}.md", session::new_uuid()));
        std::fs::write(&file, fork::carry_text(&h.info.title, &turns_of(&entries[..end]), 60_000))?;
        let chat = finish(h.chat.lock().map_err(|_| anyhow::anyhow!("chat unavailable"))?.forked(end, |_| None));
        let (carry, next) = match &question {
            Some(q) => (None, LaunchMode::Restart { text: fork::carried_message(&file, q) }),
            None => (Some(file), LaunchMode::Restart { text: String::new() }),
        };
        Ok(ForkPlan { spec, chat, account: h.account.clone(), resume: None, carry, next })
    }

    /// `/btw` / `/side`: ask `question` in a fork beside the chat,
    /// which keeps running.
    pub fn side_chat(&mut self, id: &str, question: &str) -> anyhow::Result<String> {
        self.fork(id, None, Some(question))
    }

    /// The first message of a carried fork points at the earlier
    /// conversation (once).
    pub(super) fn with_carry(&mut self, ix: usize, text: &str) -> Option<String> {
        let file = self.runs[ix].carry.take()?;
        Some(fork::carried_message(&file, text))
    }

    /// Whether Rewind to here works on chat item `at` now: a sent prompt
    /// of an idle Claude session with nothing waiting on the user
    /// ("Rewind needs an idle agent with nothing waiting on you").
    pub fn rewind_check(&self, id: &str, at: usize) -> anyhow::Result<RewindCheck> {
        let h = self.handle(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        if h.info.chat_source != ChatSource::ClaudeTranscript {
            anyhow::bail!(crate::i18n::t("rewind.unsupported"));
        }
        if matches!(h.info.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent | RunState::Queued) {
            anyhow::bail!(crate::i18n::t("rewind.busy"));
        }
        let c = h.chat.lock().map_err(|_| anyhow::anyhow!("chat unavailable"))?;
        if c.has_pending_permission() || !c.pending_asks().is_empty() {
            anyhow::bail!(crate::i18n::t("rewind.busy"));
        }
        let e = c.entries().get(at).ok_or_else(|| anyhow::anyhow!("no such message"))?;
        if !matches!(e.item, ChatItem::UserMessage { .. }) || e.key.as_deref().and_then(fork::record_uuid).is_none() {
            anyhow::bail!(crate::i18n::t("rewind.not_recorded"));
        }
        let files = checkpoints::exists(&h.info.cwd, &checkpoints::ref_name(&h.info.id, e.seq));
        Ok(RewindCheck { files })
    }

    /// "Rewind to here": the conversation goes back to before the
    /// prompt at chat item `at` (Claude resumes a copy cut there) and the
    /// prompt's text is returned for the composer. With `files` the
    /// workspace files go back to the snapshot taken before it: that is
    /// returned as a job to run off the UI thread ([`checkpoints::Restore`]),
    /// its outcome shown with [`Orchestrator::note`].
    pub fn rewind(&mut self, id: &str, at: usize, files: bool) -> anyhow::Result<(String, Option<checkpoints::Restore>)> {
        let check = self.rewind_check(id, at)?;
        let ix = self.ix(id).ok_or_else(|| anyhow::anyhow!("no such session"))?;
        if files {
            if !check.files {
                anyhow::bail!(crate::i18n::t("rewind.no_snapshot"));
            }
            let others = self.others_in_repository(ix);
            if !others.is_empty() {
                return Err(checkpoints::InUse(others).into());
            }
        }
        let (text, seq, next) = self.cut_conversation(ix, at)?;
        let h = &mut self.runs[ix];
        let restore = files.then(|| checkpoints::Restore::new(&h.info.cwd, id, seq));
        // The agent comes back idle on the cut conversation (no turn spent).
        let plain = h.spec.plain;
        match next {
            Some(session) => self.relaunch(ix, LaunchMode::Resume { session, text: String::new() }),
            None if plain => self.relaunch(ix, LaunchMode::Restart { text: String::new() }),
            None => {}
        }
        self.ws.events.bump(Domain::Chat);
        self.ws.events.bump(Domain::Runs);
        Ok((text, restore))
    }

    /// The titles of the other open sessions (idle ones too) in the folder
    /// a file rewind of session `ix` restores, or around it. The rewind
    /// restores the session's own folder (its worktree, or its working
    /// directory inside the repository; [`checkpoints::restore`]): their
    /// edits there since the message would be undone with it.
    fn others_in_repository(&self, ix: usize) -> Vec<String> {
        let h = &self.runs[ix];
        let scope = &h.info.cwd;
        self.runs
            .iter()
            .filter(|o| o.info.id != h.info.id && o.info.state.is_live() && (git::inside(&o.info.cwd, scope) || git::inside(scope, &o.info.cwd)))
            .map(|o| o.info.title.clone())
            .collect()
    }

    /// Add Cosmo's own note (a status or an error) to a session's chat:
    /// how a rewind's file restore went ([`Orchestrator::rewind`]).
    pub fn note(&mut self, id: &str, item: ChatItem) {
        if let Some(Ok(mut c)) = self.handle(id).map(|h| h.chat.lock()) {
            c.push(item);
        }
        self.ws.events.bump(Domain::Chat);
    }

    /// The conversation part of a rewind: the agent stops, the session
    /// moves to a copy of its transcript cut before the prompt at `at`
    /// (none when it was the first), and the chat drops that prompt and
    /// what followed. Returns the prompt's text and chat seq, and the new
    /// session id.
    fn cut_conversation(&mut self, ix: usize, at: usize) -> anyhow::Result<(String, u64, Option<String>)> {
        let (seq, uuid, text) = {
            let c = self.runs[ix].chat.lock().map_err(|_| anyhow::anyhow!("chat unavailable"))?;
            let e = c.entries().get(at).ok_or_else(|| anyhow::anyhow!("no such message"))?;
            let text = match &e.item {
                ChatItem::UserMessage { text } => text.clone(),
                _ => anyhow::bail!(crate::i18n::t("rewind.not_recorded")),
            };
            let uuid = e.key.as_deref().and_then(fork::record_uuid).ok_or_else(|| anyhow::anyhow!(crate::i18n::t("rewind.not_recorded")))?;
            (e.seq, uuid.to_string(), text)
        };
        let h = &self.runs[ix];
        let path = h.claude_transcript().ok_or_else(|| anyhow::anyhow!(crate::i18n::t("rewind.not_recorded")))?;
        let parent = fork::claude_prompt_parent(&path, &uuid).ok_or_else(|| anyhow::anyhow!(crate::i18n::t("rewind.not_recorded")))?;
        let next = match parent {
            Some(p) => {
                let new = session::new_uuid();
                let (dest, renamed) = fork::copy_claude_through(&path, &p, &new)?;
                Some((new, dest, renamed))
            }
            None => None,
        };
        let h = &mut self.runs[ix];
        if let Some(t) = h.term() {
            t.kill();
        }
        // Taken, not only finished: left in place, its last position (the
        // uncut transcript) would be copied back over the cut copy.
        if let Some(f) = h.follower.take() {
            f.finish();
        }
        if h.info.state.is_live() {
            h.info.state = RunState::Stopped;
            h.info.ended = Some(now());
        }
        match &next {
            Some((session, dest, _)) => {
                let len = std::fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
                h.info.session = Some(session.clone());
                h.source = (Some(dest.clone()), len);
            }
            None => {
                h.info.session = None;
                h.source = (None, 0);
            }
        }
        h.info.resumable = h.conversation_exists();
        if let Ok(mut c) = h.chat.lock() {
            c.truncate(at);
            // The kept items now come from the copy's renamed records.
            match &next {
                Some((_, _, renamed)) => c.rekey(|k| fork::rekey(k, renamed)),
                None => c.rekey(|_| None),
            }
            c.push(ChatItem::Status { text: crate::i18n::t("rewind.done") });
        }
        Ok((text, seq, next.map(|(s, _, _)| s)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(seq: u64, item: ChatItem) -> ChatEntry {
        ChatEntry { seq, ts: 0, key: None, item }
    }

    /// An orchestrator over a temp workspace with one stopped Claude
    /// session (no process) whose transcript is `lines`; its chat is read
    /// from that transcript.
    fn claude_session(lines: &[&str]) -> (Orchestrator, String, PathBuf) {
        let root = std::env::temp_dir().join(new_id("cosmo-branch"));
        std::fs::create_dir_all(&root).unwrap();
        let ws = Workspace::open(&root).unwrap();
        let mut o = Orchestrator::new(ws, AppConfig::default());
        o.shut_down = true;
        let id = new_id("run");
        let mut info = RunInfo::test(&id, RunState::Stopped, false);
        info.cwd = root.clone();
        info.title = "Bug".into();
        info.session = Some("s0".into());
        let transcript = root.join("s0.jsonl");
        std::fs::write(&transcript, lines.join("\n") + "\n").unwrap();
        let mut chat = Chat::new();
        let mut ops = Vec::new();
        for l in lines {
            session::claude::parse_line(l, &mut ops);
        }
        chat.apply(ops);
        let spec = RunSpec { title: "Bug".into(), plain: true, ..RunSpec::default() };
        let mut h = Handle::new(info, spec, chat);
        h.source = (Some(transcript.clone()), 0);
        h.user_stopped = true;
        o.runs.push(h);
        (o, id, root)
    }

    const LINES: &[&str] = &[
        r#"{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"s0","message":{"role":"user","content":"fix the bug"}}"#,
        r#"{"type":"assistant","uuid":"a1","parentUuid":"u1","sessionId":"s0","message":{"content":[{"type":"text","text":"fixed it"}]}}"#,
        r#"{"type":"user","uuid":"u2","parentUuid":"a1","sessionId":"s0","message":{"role":"user","content":"now add a test"}}"#,
        r#"{"type":"assistant","uuid":"a2","parentUuid":"u2","sessionId":"s0","message":{"content":[{"type":"text","text":"added"}]}}"#,
    ];

    #[test]
    fn claude_fork_resumes_a_cut_copy() {
        let (o, id, root) = claude_session(LINES);
        let ix = o.ix(&id).unwrap();
        // Fork from the first reply (chat item 1).
        let plan = o.plan_fork(ix, Some(1), None).unwrap();
        let (session, dest) = plan.resume.clone().expect("Claude forks its own conversation");
        match &plan.next {
            LaunchMode::Resume { session: s, text } => {
                assert_eq!(s, &session);
                assert!(text.is_empty(), "a fork comes up idle");
            }
            other => panic!("{other:?}"),
        }
        let copied: Vec<serde_json::Value> = std::fs::read_to_string(&dest).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(copied.len(), 2, "through the first turn only");
        assert!(copied.iter().all(|v| v["sessionId"] == session.as_str()));
        assert_eq!(dest.parent(), Some(root.as_path()), "beside the original, where `claude --resume` finds it");
        // The fork's chat: the turn, then where it came from.
        let shown: Vec<&ChatItem> = plan.chat.entries().iter().map(|e| &e.item).collect();
        assert!(matches!(shown[0], ChatItem::UserMessage { text } if text == "fix the bug"));
        assert!(matches!(shown[1], ChatItem::AgentText { text } if text == "fixed it"));
        assert!(matches!(shown[2], ChatItem::Status { .. }));
        assert!(
            plan.chat.entries()[..2].iter().all(|e| e.key.as_deref().and_then(fork::record_uuid).is_some_and(|u| copied.iter().any(|v| v["uuid"] == u))),
            "the copied items are keyed by the copy's records, so reading it never adds them twice"
        );
        assert_eq!(plan.spec.title, "Fork: Bug");
        // The launch resumes the copy: `claude --resume <new>`.
        let settings = AgentKind::CLAUDE_CODE.default_settings();
        let launch = AgentKind::CLAUDE_CODE.launch_with(&settings, "default", Effort::Default, Permission::Cli, "", &[], Some(&session));
        let at = launch.args.iter().position(|a| a == "--resume").expect("--resume");
        assert_eq!(launch.args[at + 1], session);
        // A side question goes in at once.
        let side = o.plan_fork(ix, None, Some("why?")).unwrap();
        assert!(matches!(&side.next, LaunchMode::Resume { text, .. } if text == "why?"));
        assert_eq!(side.spec.title, "Side chat: Bug");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn other_agents_carry_the_conversation() {
        let (mut o, id, root) = claude_session(LINES);
        let ix = o.ix(&id).unwrap();
        o.runs[ix].info.agent = AgentKind::CODEX;
        o.runs[ix].info.chat_source = ChatSource::CodexRollout;
        let plan = o.plan_fork(ix, None, None).unwrap();
        assert!(plan.resume.is_none());
        let file = plan.carry.clone().expect("carried");
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("fix the bug") && text.contains("added"));
        assert!(matches!(&plan.next, LaunchMode::Restart { text } if text.is_empty()));
        let side = o.plan_fork(ix, None, Some("why?")).unwrap();
        assert!(side.carry.is_none(), "a side question takes the conversation along at once");
        assert!(matches!(&side.next, LaunchMode::Restart { text } if text.contains("read it first") && text.ends_with("why?")));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rewind_cuts_before_the_prompt() {
        let (mut o, id, root) = claude_session(LINES);
        let ix = o.ix(&id).unwrap();
        // The second prompt is chat item 2.
        assert!(o.rewind_check(&id, 2).is_ok());
        assert!(o.rewind_check(&id, 1).is_err(), "only a sent prompt rewinds");
        o.runs[ix].info.state = RunState::Working;
        assert!(o.rewind_check(&id, 2).is_err(), "not while the agent works");
        o.runs[ix].info.state = RunState::Stopped;
        let (text, _, session) = o.cut_conversation(ix, 2).unwrap();
        assert_eq!(text, "now add a test", "the prompt goes back to the composer");
        let session = session.expect("a conversation before it");
        let h = &o.runs[ix];
        assert_eq!(h.info.session.as_deref(), Some(session.as_str()));
        let copy = h.source.0.clone().unwrap();
        let kept = std::fs::read_to_string(&copy).unwrap();
        assert_eq!(kept.lines().count(), 2, "the first turn only");
        assert!(!kept.contains("now add a test"));
        let items = h.chat.lock().unwrap().entries().len();
        assert_eq!(items, 3, "two items before the prompt and the note");
        // The kept prompt still rewinds (its key follows the copy); to the
        // first prompt there is no conversation left.
        // The reader of the uncut transcript is let go with it: its last
        // position never comes back over the cut session's.
        o.runs[ix].follower = Some(Follower::start(Box::new(Uncut), o.runs[ix].chat.clone()));
        let (text, _, none) = o.cut_conversation(ix, 0).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(text, "fix the bug");
        assert!(none.is_none());
        assert!(o.runs[ix].info.session.is_none());
        o.follow_sessions();
        assert!(o.runs[ix].follower.is_none());
        assert_eq!(o.runs[ix].source, (None, 0));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A reader still on the transcript from before a rewind.
    struct Uncut;

    impl SourceReader for Uncut {
        fn poll(&mut self) -> (Vec<session::ChatOp>, Vec<Signal>) {
            (vec![], vec![])
        }

        fn position(&self) -> (Option<PathBuf>, u64) {
            (Some(PathBuf::from("s0.jsonl")), 99)
        }
    }

    /// Files are rewound in the session's own folder: any other open
    /// session in it (idle too), or around it, holds the rewind back;
    /// stopped ones, other folders of the repository and other
    /// repositories do not.
    #[test]
    fn file_rewind_waits_for_other_sessions_in_the_repository() {
        let (mut o, id, root) = claude_session(LINES);
        std::fs::create_dir_all(root.join(".git")).unwrap();
        let ix = o.ix(&id).unwrap();
        o.runs[ix].info.cwd = root.join("app");
        std::fs::create_dir_all(root.join("app")).unwrap();
        let mut other = |cwd: PathBuf, state: RunState, title: &str| {
            std::fs::create_dir_all(&cwd).unwrap();
            let mut info = RunInfo::test(&new_id("run"), state, false);
            info.cwd = cwd;
            info.title = title.into();
            o.runs.push(Handle::new(info, RunSpec::default(), Chat::new()));
        };
        other(root.join("docs"), RunState::Idle, "Docs");
        other(root.join("app").join("ui"), RunState::Idle, "Inside");
        other(root.join("lib"), RunState::Stopped, "Done");
        let elsewhere = std::env::temp_dir().join(new_id("elsewhere"));
        other(elsewhere.clone(), RunState::Working, "Elsewhere");
        other(root.clone(), RunState::Working, "Top");
        other(root.parent().unwrap().to_path_buf(), RunState::Working, "Around");
        assert_eq!(o.others_in_repository(ix), ["Inside", "Top", "Around"]);
        let e = anyhow::Error::from(checkpoints::InUse(o.others_in_repository(ix)));
        assert!(e.downcast_ref::<checkpoints::InUse>().is_some(), "the app names them in its own words");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    #[test]
    fn forks_end_after_the_turn() {
        let e = vec![
            entry(0, ChatItem::UserMessage { text: "a".into() }),
            entry(1, ChatItem::AgentText { text: "one".into() }),
            entry(2, ChatItem::AgentText { text: "two".into() }),
            entry(3, ChatItem::UserMessage { text: "b".into() }),
            entry(4, ChatItem::AgentText { text: "three".into() }),
        ];
        assert_eq!(fork_end(&e, Some(1), false), 3, "through the turn of the reply");
        assert_eq!(fork_end(&e, Some(4), false), 5);
        assert_eq!(fork_end(&e, None, false), 5, "the latest finished turn");
        assert_eq!(fork_end(&e, None, true), 3, "a running turn is left out");
        let turns = turns_of(&e[..3]);
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[1].text, "one\n\ntwo");
    }
}
