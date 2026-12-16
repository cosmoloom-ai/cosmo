//! `cosmo` — the command agents run to reach the user and other agents.
//! It only writes to / reads from `.cosmo/bus`; the Cosmo app routes.

use anyhow::{Result, bail};
use cosmo_core::bus::{self, Envelope, Kind};
use cosmo_core::store::Store;
use std::path::PathBuf;
use std::time::{Duration, Instant};

mod app_cmd;
mod cleanup_cmd;
mod computer_cmd;
mod pane_cmd;
mod integration_cmd;
mod automation_cmd;
mod linear_cmd;
mod machine_cmd;
mod local_cmd;
mod mcp_cmd;
mod plugin_cmd;
mod sparse_cmd;
mod worktree_cmd;

const HELP: &str = "cosmo — talk to the user and other agents in a Cosmo workspace

USAGE
  cosmo ask [--approval] [--wait] [--timeout SECS] \"question\"
  cosmo send <role|run-id|user|@group> \"message\"
                                     groups: @all @idle @<agent> (@claude, @codex…) @worktree:<branch>
  cosmo spawn <role|agent id, e.g. claude, codex, kimi> \"task\"
  cosmo wait [--timeout SECS]        wait for messages addressed to this run
  cosmo inbox                        print unread messages, do not wait
  cosmo hook claude                  (Cosmo's Claude Code hook; reads the event on stdin)
  cosmo status working|waiting
  cosmo done \"summary\"
  cosmo memory add <topic> \"text\"
  cosmo memory list
  cosmo task list                    tasks in .cosmo/tasks.json: id, status, title
  cosmo task add \"title\" [--detail TEXT | --detail-file PATH|-] [--req R-001,R-002] [--main]
  cosmo task update <id> [--title TEXT] [--detail TEXT | --detail-file PATH|-] [--req R-003]
  cosmo task status <id> todo|doing|review|done
  cosmo task done <id>
  cosmo skills list                  Cosmo's skills for this workspace (or the built-in ones)
  cosmo skills get <name> [--reference NAME | --references | --full]
                                     print a skill as this Cosmo version ships it
  cosmo skills install [--global | --project] [--dry-run] [--force]
                                     one copy in .agents/skills (Codex, OpenCode, Kimi, …), linked
                                     from .claude/skills, ~/.gemini/config/skills and other agents'
                                     folders; --dry-run prints the plan; copies you changed are left
                                     alone unless --force (which backs them up first)
  cosmo skills update [--global | --project] [--dry-run] [--force]
                                     refresh only locations that hold Cosmo's skills
  cosmo skills uninstall --global    remove the copies Cosmo placed on this computer
  cosmo plugin install <owner/repo[/subdir]> [--ref REF] [--yes]
                                     install a plugin from GitHub for every project
                                     (shows the plugin and every command it runs first)
  cosmo plugin link <path>           use a local plugin folder (for authoring)
  cosmo plugin list                  installed plugins, their source and hooks
  cosmo plugin update [id…] [--yes]  fetch GitHub-installed plugins again
  cosmo plugin remove <id>           uninstall (config and state are kept)
  cosmo plugin enable|disable <id>
  cosmo plugin config-dir <id>       print the plugin's config folder
  cosmo plugin log <id>              the plugin's builds, startup hooks, hooks, actions, panes
  cosmo plugin catalog [status|update|reset]
                                     Cosmo's own plugins: the catalog in use, fetch a newer one
                                     from the cosmo-plugins repository, or go back to the built-in one
  cosmo plugin action list [--plugin ID]
                                     plugin actions by qualified id (plugin.id.action)
  cosmo plugin action invoke <plugin.id.action>
                                     run an action here (context: this terminal)
  cosmo plugin pane open --plugin ID --entrypoint ID [--placement overlay|popup|split|tab|zoomed]
                                     open a plugin's terminal pane in the running app

Change tasks with `cosmo task`, not by writing .cosmo/tasks.json: it locks the
file, so the app and other agents never lose each other's changes.

WORKSPACE AND APP (add --json for JSON output)
  cosmo terminal list | show <id> | read <id> [--limit N] | send <id> <text> [--enter]
                 wait <id> [--for idle|exit] [--quiet-ms N] [--timeout-ms N]
                 create [--cwd PATH] [--focus] | split <id> [--direction right|down] | focus <id> | close <id>
  cosmo agent installed | list | show <id> | read <id> | send <id> <text> | wait <id> [--for idle|done] | focus <id>
  cosmo worktree list | create <branch> [--base REF] [--setup run|skip] | rm <branch|path> [--force] [--delete-branch]
  cosmo repo list | add <path> | show [path]
  cosmo file open <path> [--line N] [--focus] | diff <path>
  cosmo notification show <title> [--body TEXT] [--sound none|done|request]
  cosmo ports [--all]                listening ports of this workspace's processes
  cosmo doctor                       check git, gh, agent CLIs, the remote and setup
  cosmo machine list | add <ssh-target>|--wsl <distro> | rename | enable | disable | remove | status | hosts | wsl
                 ports <machine> | forward <machine> <port> | unforward <machine> <local-port>
                                     saved SSH machines and WSL distros
  cosmo --machine <id|label> <command…>
                                     run a cosmo command on a saved machine (needs `cosmo` there)
  cosmo mcp list | add | rm | enable | disable | import
                                     this computer's MCP servers, handed to new agent sessions
  cosmo mcp serve [--workspace PATH] [--access full|plan]
                                     Cosmo's own MCP server (stdio): the app, tasks, memory,
                                     requirements, manifest, diagrams and questions as tools;
                                     every agent session Cosmo starts gets it (`plan`: only
                                     the tools that read and ask)
  cosmo gate create --question TEXT [--task ID] [--options a,b] | resolve <id> <answer> | list [--open] | wait <id>
  cosmo search <query> [--agent claude|codex] [--since 7d|24h|N] [--folder PATH] [--limit N]
                                     search the agents' past sessions
  cosmo approve <prompt id> | cosmo deny <prompt id> [--reason TEXT]
                                     answer a worker's permission prompt (when Settings let coordinators)
  cosmo config reload | path | defaults | check
  cosmo keys path | reset            keybindings.json (reset keeps a .bak copy)
  cosmo window title [TEXT]          override the window title (no text: back to the template)
  cosmo api schema [--json] [--output PATH] | cosmo api snapshot

CONTROL API (one JSON answer line, `.result.…`; reads print text; handles: workspace ws1,
tab ws1.tab1, terminal ws1.term1, an agent's terminal ws1.agent1; the app also listens on
COSMO_SOCKET_PATH; `cosmo api schema` lists the methods)
  cosmo workspace list | create [--cwd PATH] [--name TEXT] [--focus] | get|focus|close <ws> | rename <ws> <name>
  cosmo tab list | create [--cwd PATH] [--name TEXT] [--focus] | get|focus|close <tab> | rename <tab> <name>
  cosmo pane list | current | get <term> | layout | neighbor|edges | focus <term> | focus --direction D
             split [<term>] --direction right|down [--ratio F] | resize --direction D [--amount F] | swap --direction D
             rename <term> <name> | close <term> | read <term> [--source visible|recent|recent-unwrapped|detection] [--lines N] [--ansi]
             send-text <term> <text> | send-keys <term> <key>... | run <term> <command>
             wait-output <term> (--match TEXT | --regex RE) [--timeout MS] | annotate <term> --source ID [--title T] [--token K=V]
  cosmo agent start <name> --kind KIND [--pane TERM] [--cwd PATH] [--prompt TEXT] [--timeout MS]
  cosmo agent get|focus <agent> | rename <agent> <name> | prompt <agent> <text> [--wait] [--until S]... [--timeout MS]
             wait <agent> [--until idle|working|blocked|done|unknown]... [--timeout MS] | send-keys <agent> <key>...
             read <agent> [--source …] [--lines N]     (<agent>: a name, ws1.agent1 or a session id)
             explain <agent> [--verbose|--json] | manifests [--reload]   (screen rules: <config>/screen-rules)
  cosmo report-agent --source ID --agent NAME --state idle|working|blocked|unknown [--message TEXT] [--session ID] [--seq N]
  cosmo report-agent-session --source ID --agent NAME --session ID [--seq N]
  cosmo release-agent --source ID --agent NAME [--seq N]
                                     an agent reports its own state to this terminal
  cosmo integration status [<agent>] | install <agent> | uninstall <agent>
                                     hooks that make pi, opencode, kilo, kimi, grok report their state
  cosmo layout export [--tab TAB | --pane TERM] | apply <file.json|-> [--tab TAB] [--focus] | set-ratio <tab> --path 0.1 --ratio F
  cosmo events subscribe [EVENT ...] [--pane TERM] [--status S] [--count N]
  cosmo session snapshot
  cosmo app status | ls | commands | shot [file.png] | do <method> [--arg value ... | JSON]
  cosmo completion bash|zsh|fish|powershell|elvish

SCHEDULED AUTOMATIONS (the app runs them while it is open)
  cosmo automation list | show <id> | history <id> [--limit N]
  cosmo automation add --name NAME --prompt TEXT [--trigger hourly|daily|weekdays|weekly|CRON|RRULE]
                 [--time HH:MM] [--day 0-6|mon…] [--timezone ZONE] [--agent ID] [--model ID]
                 [--workspace PATH] [--worktree PATH | --new-worktree] [--precheck CMD]
                 [--precheck-timeout SECS] [--reuse-session] [--extra-agent-args=ARGS]
                 [--missed-run-grace-minutes N] [--disabled]
  cosmo automation edit <id> [the same flags] [--enabled | --disabled] [--fresh-session]
  cosmo automation rm <id> | enable <id> | disable <id>
  cosmo automation run <id>          run now in the open app (skips the precheck)

Exit codes: 0 ok, 1 failed (or Cosmo not running), 2 usage error. With --json, errors are
JSON on stderr: {\"error\":{\"code\":…,\"message\":…}}.

`wait` and `ask --wait` return after COSMO_WAIT_SECS (set per agent, below its
shell-tool timeout) with \"no message yet\": call again, or end your turn; Cosmo
types new messages into your session as a new prompt.

ENVIRONMENT (set by Cosmo)
  COSMO_WORKSPACE  COSMO_RUN_ID  COSMO_ROLE  COSMO_PARENT  COSMO_WAIT_SECS
  terminals: COSMO_ENV=1  COSMO_WORKSPACE  COSMO_PANE_ID  COSMO_BIN_PATH  COSMO_SOCKET_PATH
  plugin hooks: COSMO_PLUGIN_ID  COSMO_PLUGIN_ROOT  COSMO_PLUGIN_CONFIG_DIR  COSMO_PLUGIN_STATE_DIR
                COSMO_PLUGIN_EVENT  COSMO_PLUGIN_EVENT_JSON  COSMO_BIN_PATH
";

struct Ctx {
    store: Store,
    root: PathBuf,
    run: Option<String>,
    role: String,
}

fn ctx() -> Ctx {
    let root = std::env::var("COSMO_WORKSPACE").map(PathBuf::from).unwrap_or_else(|_| find_workspace());
    Ctx {
        store: Store::new(&root),
        root,
        run: std::env::var("COSMO_RUN_ID").ok(),
        role: std::env::var("COSMO_ROLE").unwrap_or_else(|_| "agent".into()),
    }
}

/// Walk up from the current folder to the nearest `.cosmo` (not Cosmo's
/// own `~/.cosmo`).
fn find_workspace() -> PathBuf {
    cosmo_core::store::find_workspace(&std::env::current_dir().unwrap_or_default())
}

/// A usage error (exit code 2, as in the CLI).
#[derive(Debug)]
struct Usage(String);

impl std::fmt::Display for Usage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Usage {}

static JSON: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// `--json` was given: commands print JSON, errors go to stderr as JSON.
fn json_mode() -> bool {
    JSON.load(std::sync::atomic::Ordering::Relaxed)
}

fn print_json(v: &serde_json::Value) -> Result<()> {
    println!("{}", serde_json::to_string_pretty(v)?);
    Ok(())
}

/// The value after `flag`.
fn opt(rest: &[String], flag: &str) -> Option<String> {
    rest.iter().position(|a| a == flag).and_then(|i| rest.get(i + 1)).cloned()
}

fn main() {
    if let Err(e) = run() {
        // 2 for usage errors, 1 for everything else.
        let usage = e.downcast_ref::<Usage>().is_some() || e.to_string().starts_with("usage:") || e.to_string().starts_with("unknown ");
        if json_mode() {
            let code = if usage { "usage" } else { "failed" };
            eprintln!("{}", serde_json::json!({ "error": { "code": code, "message": format!("{e:#}") } }));
        } else {
            eprintln!("cosmo: {e}");
        }
        std::process::exit(if usage { 2 } else { 1 });
    }
}

fn run() -> Result<()> {
    let mut args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|a| a == "ollama") {
        return cosmo_core::session::ollama::run(&args[1..]);
    }
    // `--machine <label|id>`: the whole command runs on that machine.
    if let Some(routed) = machine_cmd::route(&args) {
        return routed;
    }
    // `--json` anywhere (agents' `cosmo worktree current --json` keeps it).
    if args.iter().any(|a| a == "--json") {
        JSON.store(true, std::sync::atomic::Ordering::Relaxed);
        if !matches!(args.first().map(String::as_str), Some("worktree" | "worktrees" | "api")) {
            args.retain(|a| a != "--json");
        }
    }
    let Some(cmd) = args.first().map(String::as_str) else {
        print!("{HELP}");
        return Ok(());
    };
    let rest = &args[1..];
    let c = ctx();
    match cmd {
        "ask" => ask(&c, rest),
        "send" => {
            let (to, body) = two(rest, "cosmo send <to> \"message\"")?;
            post(&c, Kind::Send, Some(to), body, false).map(|_| ())
        }
        "spawn" => {
            let (to, body) = two(rest, "cosmo spawn <role> \"task\"")?;
            post(&c, Kind::Spawn, Some(to.clone()), body, false)?;
            println!("Started {to}. Its report will arrive here; use `cosmo wait`.");
            Ok(())
        }
        "done" => post(&c, Kind::Done, None, rest.join(" "), false).map(|_| ()),
        "status" => post(&c, Kind::Status, None, rest.join(" "), false).map(|_| ()),
        "wait" => {
            let timeout = flag_value(rest, "--timeout").unwrap_or_else(default_wait);
            wait(&c, None, timeout)
        }
        "hook" => hook(&c, rest),
        "inbox" => {
            let run = c.run.as_deref().ok_or_else(|| anyhow::anyhow!("COSMO_RUN_ID is not set"))?;
            let msgs = bus::take_mailbox(&c.store, run);
            if msgs.is_empty() {
                println!("No new messages.");
            }
            for m in msgs {
                println!("{}", m.render());
            }
            Ok(())
        }
        "memory" => memory(&c, rest),
        "task" | "tasks" => task(&c, rest),
        "skills" | "skill" => skills_cmd(&c, rest),
        "plugin" | "plugins" => plugin_cmd::run(rest),
        "worktree" | "worktrees" => match rest.first().map(String::as_str) {
            Some("list" | "ls" | "ps" | "create" | "new" | "rm" | "remove") => local_cmd::worktree(&c, rest),
            _ => worktree_cmd::run(rest),
        },
        "sparse" => sparse_cmd::run(rest),
        "linear" => linear_cmd::run(&c, rest),
        "automation" | "automations" => automation_cmd::run(&c, rest),
        "mcp" => mcp_cmd::run(rest, json_mode()),
        "machine" | "machines" => machine_cmd::run(rest, json_mode()),
        "computer" => computer_cmd::computer(&c, rest),
        "emulator" => computer_cmd::emulator(&c, rest),
        "terminal" | "terminals" => app_cmd::terminal(&c, rest),
        "agent" | "agents" => app_cmd::agent(&c, rest),
        "workspace" | "workspaces" if rest.first().map(String::as_str) == Some("cleanup") => cleanup_cmd::run(&rest[1..], json_mode()),
        "workspace" | "workspaces" => pane_cmd::workspace(&c, rest),
        "tab" | "tabs" => pane_cmd::tab(&c, rest),
        "pane" | "panes" => pane_cmd::pane(&c, rest),
        // Self-report protocol, for the calling terminal.
        "report-agent" | "report-agent-session" | "release-agent" => pane_cmd::report_agent_top(&c, cmd, rest),
        "integration" | "integrations" => integration_cmd::run(rest),
        "layout" => pane_cmd::layout(&c, rest),
        "events" => pane_cmd::events(&c, rest),
        "session" => pane_cmd::session(&c, rest),
        "app" => pane_cmd::app(&c, rest),
        "repo" | "repos" => app_cmd::repo(&c, rest),
        "file" => app_cmd::file(&c, rest),
        "notification" | "notify" => app_cmd::notification(&c, rest),
        "ports" | "port" => app_cmd::ports(&c, rest),
        "config" => app_cmd::config(&c, rest),
        "keys" => app_cmd::keys(rest),
        "window" => app_cmd::window(&c, rest),
        "api" if rest.first().map(String::as_str) == Some("snapshot") => pane_cmd::session(&c, rest),
        "api" => app_cmd::api(rest),
        "doctor" => local_cmd::doctor(&c),
        "gate" | "gates" => local_cmd::gate(&c, rest),
        "approve" => local_cmd::decide(&c, true, rest),
        "search" => local_cmd::search(rest),
        "deny" => local_cmd::decide(&c, false, rest),
        "completion" | "completions" => local_cmd::completion(rest),
        "help" | "--help" | "-h" => {
            print!("{HELP}");
            print!("\nWORKTREE CHECKPOINTS\n{}", worktree_cmd::HELP);
            print!("\nWORKSPACE CLEANUP\n{}", cleanup_cmd::HELP);
            print!("\nSPARSE CHECKOUT\n{}", sparse_cmd::HELP);
            print!("\nCOMPUTER USE (add --json)\n{}", computer_cmd::COMPUTER_HELP);
            print!("\nMOBILE EMULATOR (add --json)\n{}", computer_cmd::EMULATOR_HELP);
            print!("\nLINEAR (add --json)\n{}", linear_cmd::HELP);
            Ok(())
        }
        other => bail!("unknown command `{other}`. Run `cosmo help`."),
    }
}

fn two(rest: &[String], usage: &str) -> Result<(String, String)> {
    if rest.len() < 2 {
        bail!("usage: {usage}");
    }
    Ok((rest[0].clone(), rest[1..].join(" ")))
}

fn flag_value(rest: &[String], flag: &str) -> Option<u64> {
    rest.iter().position(|a| a == flag).and_then(|i| rest.get(i + 1)).and_then(|v| v.parse().ok())
}

fn post(c: &Ctx, kind: Kind, to: Option<String>, body: String, approval: bool) -> Result<String> {
    if body.trim().is_empty() && kind != Kind::Status {
        bail!("message is empty");
    }
    // Outside a workspace the message would make a `.cosmo` folder wherever
    // the command happens to run (a probe in the temp folder, say), and no
    // Cosmo reads it there.
    if std::env::var_os("COSMO_WORKSPACE").is_none() && !c.store.root().is_dir() {
        bail!("not in a Cosmo workspace: no .cosmo folder here or above, and COSMO_WORKSPACE is not set");
    }
    let mut env = Envelope::new(kind, c.role.clone(), body);
    env.from_run = c.run.clone();
    env.to = to;
    env.approval = approval;
    bus::post(&c.store, &env)?;
    Ok(env.id)
}

fn ask(c: &Ctx, rest: &[String]) -> Result<()> {
    let approval = rest.iter().any(|a| a == "--approval");
    let wait_for = rest.iter().any(|a| a == "--wait");
    let timeout = flag_value(rest, "--timeout").unwrap_or_else(default_wait);
    let mut words = Vec::new();
    let mut skip = false;
    for a in rest {
        if skip {
            skip = false;
            continue;
        }
        match a.as_str() {
            "--approval" | "--wait" => {}
            "--timeout" => skip = true,
            _ => words.push(a.clone()),
        }
    }
    let id = post(c, Kind::Ask, Some("user".into()), words.join(" "), approval)?;
    if !wait_for {
        println!("Asked the user. Use `cosmo wait` to receive the answer.");
        return Ok(());
    }
    wait(c, Some(&id), timeout)
}

/// Block until a message arrives (or the reply to `reply_to`), print it.
fn wait(c: &Ctx, reply_to: Option<&str>, timeout_secs: u64) -> Result<()> {
    let run = c.run.as_deref().ok_or_else(|| anyhow::anyhow!("COSMO_RUN_ID is not set"))?;
    // The timeout lets Cosmo tell a wait killed by Esc / Ctrl+C (it never
    // posts `working`) from a long one.
    let _ = post(c, Kind::Status, None, format!("waiting {timeout_secs}"), false);
    let deadline = Instant::now() + Duration::from_secs(timeout_secs);
    loop {
        let msgs = bus::take_mailbox(&c.store, run);
        let matched = match reply_to {
            Some(id) => msgs.iter().any(|m| m.reply_to.as_deref() == Some(id)),
            None => !msgs.is_empty(),
        };
        for m in &msgs {
            println!("{}", m.render());
        }
        if matched {
            let _ = post(c, Kind::Status, None, "working".into(), false);
            return Ok(());
        }
        if Instant::now() >= deadline {
            let _ = post(c, Kind::Status, None, "working".into(), false);
            let again = if reply_to.is_some() { "`cosmo wait`" } else { "`cosmo wait` again" };
            println!(
                "<cosmo from=\"cosmo\" kind=\"timeout\">No message yet. Run {again} to keep waiting, continue with what you can, or end your turn: Cosmo delivers the answer to you as a new message.</cosmo>"
            );
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(700));
    }
}

/// How long `wait` blocks: Cosmo sets `COSMO_WAIT_SECS` per agent, below
/// its shell-tool timeout; 60 s otherwise.
fn default_wait() -> u64 {
    std::env::var("COSMO_WAIT_SECS").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(60)
}

/// `cosmo hook claude`: Claude Code runs this for every hook event (from the
/// per-run `--settings` file Cosmo writes). It records the event for the app
/// and always answers with JSON on stdout; for a PermissionRequest it waits up
/// to `COSMO_PERMISSION_HOLD` seconds for Allow once / Deny from Cosmo. It
/// never fails the agent: any problem prints `{}`.
fn hook(c: &Ctx, rest: &[String]) -> Result<()> {
    use std::io::Read;
    let agent = rest.first().map(String::as_str).unwrap_or("claude");
    let mut input = String::new();
    let _ = std::io::stdin().read_to_string(&mut input);
    let reply = match (agent, c.run.as_deref(), serde_json::from_str::<serde_json::Value>(&input)) {
        ("claude", Some(run), Ok(v)) => claude_hook(c, run, v),
        _ => "{}".to_string(),
    };
    println!("{reply}");
    Ok(())
}

fn claude_hook(c: &Ctx, run: &str, v: serde_json::Value) -> String {
    use cosmo_core::session::claude;
    let log = c.store.runs_dir().join(format!("{run}.hooks.jsonl"));
    let record = |v: &serde_json::Value| {
        let _ = cosmo_core::store::append_line(&log, &v.to_string());
    };
    let mut v = claude::trim_payload(v);
    if v["hook_event_name"] != "PermissionRequest" {
        record(&v);
        return "{}".into();
    }
    let hold: u64 = std::env::var("COSMO_PERMISSION_HOLD").ok().and_then(|s| s.trim().parse().ok()).unwrap_or(90);
    let request = cosmo_core::model::new_id("perm");
    v["cosmo_request"] = request.clone().into();
    v["cosmo_held"] = (hold > 0).into();
    record(&v);
    if hold == 0 {
        return "{}".into();
    }
    let deadline = Instant::now() + Duration::from_secs(hold);
    while Instant::now() < deadline {
        if let Some(allow) = bus::take_decision(&c.store, run, &request) {
            return claude::permission_reply(Some(allow));
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    record(&serde_json::json!({ "hook_event_name": "CosmoPermissionReleased", "cosmo_request": request }));
    claude::permission_reply(None)
}

fn memory(c: &Ctx, rest: &[String]) -> Result<()> {
    match rest.first().map(String::as_str) {
        Some("add") if rest.len() >= 3 => {
            let name = cosmo_core::memory::append(&c.store, &rest[1], &c.role, &rest[2..].join(" "))?;
            println!("Saved to .cosmo/memory/{name}.md");
            Ok(())
        }
        Some("list") => {
            for n in cosmo_core::memory::list(&c.store) {
                println!("{}", c.root.join(".cosmo/memory").join(format!("{}.md", n.name)).display());
            }
            Ok(())
        }
        _ => bail!("usage: cosmo memory add <topic> \"text\" | cosmo memory list"),
    }
}

const TASK_USAGE: &str = "usage: cosmo task list | add \"title\" [--detail TEXT | --detail-file PATH|-] [--req R-001,R-002] [--main] | \
update <id> [--title TEXT] [--detail TEXT | --detail-file PATH|-] [--req R-003] | status <id> todo|doing|review|done | done <id>";

/// What `cosmo task add/update` was given.
#[derive(Default)]
struct TaskArgs {
    words: Vec<String>,
    title: Option<String>,
    detail: Option<String>,
    reqs: Vec<String>,
    main: bool,
}

fn task_args(rest: &[String]) -> Result<TaskArgs> {
    let mut a = TaskArgs::default();
    let mut it = rest.iter();
    while let Some(arg) = it.next() {
        let mut value = || it.next().cloned().ok_or_else(|| anyhow::anyhow!("{arg} needs a value. {TASK_USAGE}"));
        match arg.as_str() {
            "--title" => a.title = Some(value()?),
            "--detail" => a.detail = Some(value()?),
            "--detail-file" => {
                let path = value()?;
                a.detail = Some(if path == "-" {
                    let mut s = String::new();
                    std::io::Read::read_to_string(&mut std::io::stdin(), &mut s)?;
                    s
                } else {
                    std::fs::read_to_string(&path).map_err(|e| anyhow::anyhow!("could not read {path}: {e}"))?
                });
            }
            "--req" => a.reqs.extend(value()?.split(',').map(str::trim).filter(|r| !r.is_empty()).map(String::from)),
            "--main" => a.main = true,
            _ => a.words.push(arg.clone()),
        }
    }
    Ok(a)
}

fn parse_status(s: &str) -> Result<cosmo_core::tasks::TaskStatus> {
    serde_json::from_value(serde_json::Value::String(s.trim().to_lowercase())).map_err(|_| anyhow::anyhow!("unknown status `{s}`: use todo, doing, review or done"))
}

/// `cosmo task …`: change `.cosmo/tasks.json` under its lock (the same
/// read-modify-write the app uses), so concurrent writers never drop each
/// other's tasks.
fn task(c: &Ctx, rest: &[String]) -> Result<()> {
    use cosmo_core::tasks::{self, Placement, Task, TaskStatus};
    let print = |t: &Task| {
        let reqs = if t.requirements.is_empty() { String::new() } else { format!("  [{}]", t.requirements.join(", ")) };
        println!("{}  {}  {}{reqs}", t.id, t.status.key().trim_start_matches("status."), t.title);
    };
    let sub = rest.first().map(String::as_str);
    let args = rest.get(1..).unwrap_or_default();
    match sub {
        Some("list") => {
            let all = tasks::load(&c.store);
            if all.is_empty() {
                println!("No tasks.");
            }
            all.iter().for_each(print);
            Ok(())
        }
        Some("add") => {
            let a = task_args(args)?;
            let title = a.title.unwrap_or_else(|| a.words.join(" "));
            if title.trim().is_empty() {
                bail!("{TASK_USAGE}");
            }
            let mut t = Task::new(title.trim(), a.detail.unwrap_or_default());
            t.requirements = a.reqs;
            t.placement = if a.main { Placement::Main } else { Placement::Worktree };
            let t = tasks::add(&c.store, t)?;
            print(&t);
            Ok(())
        }
        Some("update") => {
            let a = task_args(args)?;
            let [id] = a.words.as_slice() else { bail!("{TASK_USAGE}") };
            if a.title.is_none() && a.detail.is_none() && a.reqs.is_empty() {
                bail!("nothing to change. {TASK_USAGE}");
            }
            let t = tasks::edit(&c.store, id, |t| {
                if let Some(title) = a.title.filter(|s| !s.trim().is_empty()) {
                    t.title = title.trim().to_string();
                }
                if let Some(detail) = a.detail {
                    t.detail = detail;
                }
                for r in a.reqs {
                    if !t.requirements.contains(&r) {
                        t.requirements.push(r);
                    }
                }
            })?;
            print(&t);
            Ok(())
        }
        Some("status") if args.len() == 2 => {
            let status = parse_status(&args[1])?;
            print(&tasks::edit(&c.store, &args[0], |t| t.status = status)?);
            Ok(())
        }
        Some("done") if args.len() == 1 => {
            print(&tasks::edit(&c.store, &args[0], |t| t.status = TaskStatus::Done)?);
            Ok(())
        }
        _ => bail!("{TASK_USAGE}"),
    }
}

// ---- skills -----------------------------------------------------------------

/// The skills of this workspace (enabled plugins and the workspace's own),
/// or Cosmo's built-in ones outside a workspace.
fn workspace_skills(c: &Ctx) -> Vec<cosmo_core::skills::Skill> {
    if c.root.join(Store::DIR).is_dir() {
        cosmo_core::plugins::active_skills(&c.store)
    } else {
        cosmo_core::skills::built_in()
    }
}

fn skills_cmd(c: &Ctx, rest: &[String]) -> Result<()> {
    use cosmo_core::skill_places::{self, Action, Mode, Plan, Reason, Report, Scope};
    let sub = rest.first().map(String::as_str).unwrap_or("list");
    let has = |f: &str| rest.iter().any(|a| a == f);
    let print_plan = |plan: &Plan| {
        for d in &plan.destinations {
            let agents = if d.agents.is_empty() { String::new() } else { format!("  ({})", d.agents.join(", ")) };
            println!("{}{agents}", d.root.display());
            for op in plan.at(d) {
                let what = match op.action {
                    Action::Install => "will install",
                    Action::Update => "will update",
                    Action::Link => "will link",
                    Action::NoChange => "no change",
                    Action::Remove => "will remove",
                    Action::LeftAlone(Reason::Changed) => "left alone: you've changed this copy",
                    Action::LeftAlone(Reason::Other) => "left alone: a different skill already uses this name",
                };
                println!("  {:<22} {what}", op.skill);
            }
        }
    };
    let print_report = |r: &Report| {
        println!(
            "{} written, {} linked{}, {} up to date, {} removed",
            r.written,
            r.linked,
            if r.copied > 0 { format!(" ({} as copies: links unavailable)", r.copied) } else { String::new() },
            r.unchanged,
            r.removed
        );
        for k in &r.kept {
            println!("left alone: {}", k.display());
        }
        for b in &r.backed_up {
            println!("replaced; the old one is in {}", b.display());
        }
        for k in &r.changed_since_review {
            println!("changed since it was planned, skipped: {}", k.display());
        }
    };
    match sub {
        "list" => {
            for s in workspace_skills(c) {
                println!("{}\t{}", s.name, s.description);
            }
            Ok(())
        }
        "get" | "show" => {
            let Some(name) = rest.get(1) else { bail!("usage: cosmo skills get <name>") };
            let skill = workspace_skills(c)
                .into_iter()
                .chain(cosmo_core::skills::built_in())
                .find(|s| &s.name == name)
                .ok_or_else(|| anyhow::anyhow!("no skill `{name}`. Run `cosmo skills list`."))?;
            if has("--references") {
                for r in &skill.references {
                    println!("{r}");
                }
                return Ok(());
            }
            if let Some(r) = flag_value_str(rest, "--reference") {
                let r = r.trim_start_matches("references/").trim_end_matches(".md");
                let text = cosmo_core::skills::reference(r).filter(|_| skill.references.iter().any(|x| x == r)).ok_or_else(|| anyhow::anyhow!("`{name}` has no reference `{r}`"))?;
                print!("{text}");
                return Ok(());
            }
            print!("{}", skill.to_markdown());
            if has("--full") {
                for r in &skill.references {
                    if let Some(text) = cosmo_core::skills::reference(r) {
                        println!("\n---\n\n<!-- references/{r}.md -->\n\n{text}");
                    }
                }
            }
            Ok(())
        }
        "install" | "update" => {
            let mode = if sub == "update" { Mode::Update } else { Mode::Install };
            let global = has("--global") || (!c.root.join(Store::DIR).is_dir() && !has("--project"));
            let plan = if global {
                skill_places::plan_global(mode)?
            } else {
                let skills = workspace_skills(c);
                if !has("--dry-run") {
                    cosmo_core::skills::write_project_files(&c.store, &c.root, &skills)?;
                }
                skill_places::plan(Scope::Project, &c.root, &skills, mode)
            };
            print_plan(&plan);
            if has("--dry-run") {
                return Ok(());
            }
            // A real run plans again and writes only what still matches the plan.
            let replace = if has("--force") { plan.left_alone().map(|o| o.path.clone()).collect() } else { Default::default() };
            print_report(&skill_places::apply(&plan, &replace)?);
            Ok(())
        }
        "uninstall" | "remove" => {
            if !has("--global") {
                bail!("usage: cosmo skills uninstall --global");
            }
            print_report(&skill_places::uninstall_global()?);
            Ok(())
        }
        other => bail!("unknown `cosmo skills {other}`. Run `cosmo help`."),
    }
}

fn flag_value_str(rest: &[String], flag: &str) -> Option<String> {
    rest.iter().position(|a| a == flag).and_then(|i| rest.get(i + 1)).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A bus message outside any workspace is refused instead of making a
    /// `.cosmo` folder where the command ran.
    #[test]
    fn messages_need_a_workspace() {
        if std::env::var_os("COSMO_WORKSPACE").is_some() {
            return; // run inside a Cosmo terminal: the workspace is known
        }
        let dir = std::env::temp_dir().join(cosmo_core::model::new_id("cosmo-cli-nows"));
        std::fs::create_dir_all(&dir).unwrap();
        let c = Ctx { store: Store::new(&dir), root: dir.clone(), run: None, role: "agent".into() };
        assert!(post(&c, Kind::Done, None, "finished".into(), false).is_err());
        assert!(!dir.join(".cosmo").exists());
        std::fs::create_dir_all(dir.join(".cosmo")).unwrap();
        assert!(post(&c, Kind::Done, None, "finished".into(), false).is_ok(), "inside a workspace it goes out");
        std::fs::remove_dir_all(&dir).ok();
    }
}
