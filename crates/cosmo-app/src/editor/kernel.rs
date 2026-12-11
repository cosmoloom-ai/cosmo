//! Running notebook cells. Cosmo ships no Python: it runs a short helper
//! (passed as `-c` text) in the interpreter the user picked, and the helper
//! uses that interpreter's `jupyter_client` to start an `ipykernel` and talk
//! to it in the Jupyter messaging protocol. Between Cosmo and the helper
//! goes one JSON object per line: commands on stdin, events on stdout.
//! When Cosmo closes stdin the helper shuts the kernel down, so a kernel
//! never outlives its notebook; when the kernel dies the helper exits.
//! An interpreter without `jupyter_client`/`ipykernel` reports so and the
//! notebook stays a plain editor (with an "Install ipykernel" action).

use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, Sender, TryRecvError, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// The helper. Messaging protocol facts it relies on (Jupyter's
/// "Messaging in Jupyter" docs): an `execute_request` goes on the shell
/// channel; everything the cell prints or shows arrives on IOPub with the
/// request's id as `parent_header.msg_id`; IOPub's `status` message with
/// `execution_state: idle` ends the outputs of that request, and the shell
/// channel's `execute_reply` carries `status` and `execution_count`.
const HELPER: &str = r#"import json, os, queue, sys, threading

# Events go out on a private copy of stdout; anything else that writes to
# stdout (the kernel's launcher, libraries) lands on stderr instead.
_events = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)
sys.stdout = sys.stderr
_events_lock = threading.Lock()

def emit(event, **fields):
    fields["event"] = event
    data = (json.dumps(fields) + "\n").encode("utf-8")
    with _events_lock:
        _events.write(data)

try:
    import ipykernel  # noqa: F401  (the kernel the manager will start)
    from jupyter_client.manager import KernelManager
    from jupyter_client.kernelspec import KernelSpec
except ImportError:
    emit("no-jupyter")
    sys.exit(0)

SHOWN = ("stream", "display_data", "execute_result", "update_display_data", "clear_output", "error")

def run_cell(client, manager, code):
    msg_id = client.execute(code, store_history=True, allow_stdin=False)
    idle = False
    reply = None
    while not (idle and reply is not None):
        if not manager.is_alive():
            return
        if not idle:
            try:
                msg = client.get_iopub_msg(timeout=0.2)
            except queue.Empty:
                msg = None
            if msg is not None and msg.get("parent_header", {}).get("msg_id") == msg_id:
                kind = msg["header"]["msg_type"]
                if kind in SHOWN:
                    emit("output", msg_type=kind, content=msg["content"])
                elif kind == "status" and msg["content"].get("execution_state") == "idle":
                    idle = True
        if reply is None:
            try:
                msg = client.get_shell_msg(timeout=0 if not idle else 0.2)
            except queue.Empty:
                msg = None
            if msg is not None and msg.get("parent_header", {}).get("msg_id") == msg_id:
                reply = msg["content"]
    emit("finished", status=reply.get("status", "ok"), execution_count=reply.get("execution_count"))

def cell_worker(client, manager, cells):
    while True:
        run_cell(client, manager, cells.get())

def watchdog(manager):
    stop = threading.Event()
    while manager.is_alive():
        stop.wait(0.5)
    os._exit(3)

manager = KernelManager()
# The kernel runs in this very interpreter, whatever kernelspecs are installed.
manager._kernel_spec = KernelSpec(
    argv=[sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"],
    display_name="Python 3", language="python")
manager.start_kernel()
client = manager.client()
client.start_channels()
try:
    client.wait_for_ready(timeout=60)
except RuntimeError:
    manager.shutdown_kernel(now=True)
    sys.exit(2)
cells = queue.Queue()
threading.Thread(target=cell_worker, args=(client, manager, cells), daemon=True).start()
threading.Thread(target=watchdog, args=(manager,), daemon=True).start()
emit("ready")
for raw in sys.stdin.buffer:
    command = json.loads(raw)
    if command.get("do") == "run":
        cells.put(command.get("code", ""))
    elif command.get("do") == "interrupt":
        manager.interrupt_kernel()
client.stop_channels()
manager.shutdown_kernel(now=True)
os._exit(0)
"#;

/// An event from the helper.
#[derive(Clone, Debug, PartialEq)]
pub enum Frame {
    /// The kernel is up and takes cells.
    Ready,
    /// The interpreter has no `ipykernel` / `jupyter_client`.
    Missing,
    /// Something the running cell shows: an IOPub message of type
    /// `stream`, `display_data`, `execute_result`, `update_display_data`,
    /// `clear_output` or `error`, with its content.
    Output { msg_type: String, content: Value },
    /// The running cell ended: `ok`, `error` or `abort`.
    Done { status: String, execution_count: Option<i64> },
    /// The helper (and so the kernel) is gone; the end of what it wrote to stderr.
    Exit(String),
}

/// One line of the helper's stdout as an event (`None` for anything else).
pub fn parse_frame(line: &str) -> Option<Frame> {
    let obj: Value = serde_json::from_str(line).ok()?;
    let text = |key: &str| obj.get(key).and_then(Value::as_str);
    match text("event")? {
        "ready" => Some(Frame::Ready),
        "no-jupyter" => Some(Frame::Missing),
        "finished" => Some(Frame::Done { status: text("status").unwrap_or("ok").to_owned(), execution_count: obj.get("execution_count").and_then(Value::as_i64) }),
        "output" => {
            let msg_type = text("msg_type")?;
            let known = ["stream", "display_data", "execute_result", "update_display_data", "clear_output", "error"];
            let content = obj.get("content").filter(|c| c.is_object())?;
            known.contains(&msg_type).then(|| Frame::Output { msg_type: msg_type.to_owned(), content: content.clone() })
        }
        _ => None,
    }
}

/// An interpreter to run kernels with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Python {
    pub program: PathBuf,
    /// Arguments before Cosmo's own (`-3` for the Windows launcher).
    pub args: Vec<String>,
    /// How the picker names it (`.venv`, `analysis/.conda`, `py -3`…).
    pub label: String,
}

/// The interpreters for a notebook, best first: virtual environments
/// (`.venv`, `.conda`) in its folder and each folder above it up to the
/// workspace root, then the Pythons on the PATH.
pub fn interpreters(notebook: &Path, root: &Path) -> Vec<Python> {
    let mut found = Vec::new();
    for dir in folders_up_to(notebook.parent(), root) {
        for env_name in [".venv", ".conda"] {
            let env = dir.join(env_name);
            let Some(program) = env_python(&env) else { continue };
            let label = match dir.strip_prefix(root) {
                Ok(rel) => slash_path(&rel.join(env_name)),
                Err(_) => slash_path(&env),
            };
            found.push(Python { program, args: Vec::new(), label });
        }
    }
    let on_path: &[(&str, &[&str])] = if cfg!(windows) { &[("py", &["-3"]), ("python", &[])] } else { &[("python3", &[]), ("python", &[])] };
    for (name, args) in on_path {
        let Some(program) = find_on_path(name) else { continue };
        let label = if args.is_empty() { name.to_string() } else { format!("{name} {}", args.join(" ")) };
        found.push(Python { program, args: args.iter().map(|a| a.to_string()).collect(), label });
    }
    found
}

/// `start`, its parent, … while inside `root` (the root itself included).
fn folders_up_to<'a>(start: Option<&'a Path>, root: &Path) -> Vec<&'a Path> {
    let mut out = Vec::new();
    let mut next = start;
    while let Some(dir) = next {
        out.push(dir);
        if dir == root || !dir.starts_with(root) {
            break;
        }
        next = dir.parent();
    }
    out
}

/// The interpreter inside a virtual environment folder.
fn env_python(env: &Path) -> Option<PathBuf> {
    let candidates = if cfg!(windows) { vec![env.join("Scripts").join("python.exe"), env.join("python.exe")] } else { vec![env.join("bin").join("python")] };
    candidates.into_iter().find(|p| p.is_file())
}

fn slash_path(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// A program in a PATH folder. On Windows the `WindowsApps` folder is
/// skipped: its `python.exe` is an alias that opens the Microsoft Store.
fn find_on_path(name: &str) -> Option<PathBuf> {
    let file = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    std::env::split_paths(&std::env::var_os("PATH")?)
        .filter(|dir| !(cfg!(windows) && dir.to_string_lossy().to_ascii_lowercase().contains("windowsapps")))
        .map(|dir| dir.join(&file))
        .find(|p| p.is_file())
}

/// A command for `py` with no console window.
fn python_command(py: &Python) -> Command {
    let mut cmd = Command::new(&py.program);
    cmd.args(&py.args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// The helper's command line. The helper travels as `-c` text: no script
/// file is ever written or read, so nobody can swap one in.
fn helper_command(py: &Python, cwd: &Path) -> Command {
    let mut cmd = python_command(py);
    cmd.arg("-c").arg(HELPER).current_dir(cwd);
    cmd
}

/// "Install ipykernel": `python -m pip install -U ipykernel`, after
/// `python -m ensurepip` when the environment has no pip. The error is the
/// last part of pip's output.
pub fn install_ipykernel(py: &Python) -> Result<(), String> {
    let pip_install = || python_command(py).args(["-m", "pip", "install", "-U", "ipykernel"]).stdin(Stdio::null()).output().map_err(|e| e.to_string());
    let mut out = pip_install()?;
    if !out.status.success() && String::from_utf8_lossy(&out.stderr).contains("No module named pip") {
        python_command(py).args(["-m", "ensurepip"]).stdin(Stdio::null()).output().map_err(|e| e.to_string())?;
        out = pip_install()?;
    }
    if out.status.success() {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    let said = if stderr.trim().is_empty() { String::from_utf8_lossy(&out.stdout) } else { stderr };
    Err(last_chars(said.trim(), 4000))
}

/// The last `n` characters of `s`.
fn last_chars(s: &str, n: usize) -> String {
    let skip = s.chars().count().saturating_sub(n);
    s.chars().skip(skip).collect()
}

/// The last lines a process wrote to stderr (a bounded window).
#[derive(Default)]
struct StderrTail {
    lines: VecDeque<String>,
    bytes: usize,
}

impl StderrTail {
    const KEEP_BYTES: usize = 6000;

    fn push(&mut self, line: String) {
        self.bytes += line.len() + 1;
        self.lines.push_back(line);
        while self.bytes > Self::KEEP_BYTES && self.lines.len() > 1 {
            if let Some(old) = self.lines.pop_front() {
                self.bytes -= old.len() + 1;
            }
        }
    }

    fn clear(&mut self) {
        self.lines.clear();
        self.bytes = 0;
    }

    fn text(&self) -> String {
        self.lines.iter().map(String::as_str).collect::<Vec<_>>().join("\n").trim().to_owned()
    }
}

/// A running kernel (through its helper).
pub struct Kernel {
    helper: Option<Child>,
    commands: Option<ChildStdin>,
    events: Receiver<Frame>,
}

impl Kernel {
    /// Starts the helper in `cwd` (the notebook's folder); [`Frame::Ready`]
    /// follows once the kernel answers.
    pub fn start(py: &Python, cwd: &Path) -> std::io::Result<Kernel> {
        let mut helper = helper_command(py, cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        let tail = Arc::new(Mutex::new(StderrTail::default()));
        let (to_cosmo, events) = channel();
        let stderr_done = helper.stderr.take().map(|err| collect_stderr(err, tail.clone()));
        if let Some(out) = helper.stdout.take() {
            std::thread::spawn(move || forward_events(out, to_cosmo, tail, stderr_done));
        }
        let commands = helper.stdin.take();
        Ok(Kernel { helper: Some(helper), commands, events })
    }

    fn command(&mut self, cmd: Value) {
        if let Some(stdin) = self.commands.as_mut() {
            // A helper that is gone shows up as Exit; nothing to do here.
            let _ = stdin.write_all(format!("{cmd}\n").as_bytes()).and_then(|()| stdin.flush());
        }
    }

    /// Queues a cell; cells run one after another.
    pub fn execute(&mut self, code: &str) {
        self.command(json!({ "do": "run", "code": code }));
    }

    /// Interrupts the running cell (KeyboardInterrupt in Python).
    pub fn interrupt(&mut self) {
        self.command(json!({ "do": "interrupt" }));
    }

    /// The events so far; `None` when the helper is gone and nothing is left.
    pub fn poll(&self) -> Option<Vec<Frame>> {
        let mut batch = Vec::new();
        loop {
            match self.events.try_recv() {
                Ok(frame) => batch.push(frame),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) if batch.is_empty() => return None,
                Err(TryRecvError::Disconnected) => break,
            }
        }
        Some(batch)
    }
}

/// Keeps the helper's stderr in `tail`; the receiver fires when it ends.
fn collect_stderr(err: impl Read + Send + 'static, tail: Arc<Mutex<StderrTail>>) -> Receiver<()> {
    let (done, finished) = channel();
    std::thread::spawn(move || {
        for line in BufReader::new(err).lines().map_while(Result::ok) {
            if let Ok(mut t) = tail.lock() {
                t.push(line);
            }
        }
        let _ = done.send(());
    });
    finished
}

/// Turns the helper's stdout into events, then reports its end with the
/// stderr seen after start-up.
fn forward_events(out: impl Read, to_cosmo: Sender<Frame>, tail: Arc<Mutex<StderrTail>>, stderr_done: Option<Receiver<()>>) {
    for line in BufReader::new(out).lines().map_while(Result::ok) {
        let Some(frame) = parse_frame(&line) else { continue };
        if frame == Frame::Ready
            && let Ok(mut t) = tail.lock()
        {
            // Start-up chatter is not a reason the kernel died later.
            t.clear();
        }
        if to_cosmo.send(frame).is_err() {
            return;
        }
    }
    if let Some(done) = stderr_done {
        let _ = done.recv_timeout(Duration::from_millis(500));
    }
    let detail = tail.lock().map(|t| t.text()).unwrap_or_default();
    let _ = to_cosmo.send(Frame::Exit(detail));
}

impl Drop for Kernel {
    /// Closing stdin tells the helper to shut the kernel down; one still
    /// running after five seconds is killed.
    fn drop(&mut self) {
        drop(self.commands.take());
        let Some(mut helper) = self.helper.take() else { return };
        std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while std::time::Instant::now() < deadline {
                if !matches!(helper.try_wait(), Ok(None)) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            let _ = helper.kill();
            let _ = helper.wait();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{Frame, HELPER, Python, StderrTail, folders_up_to, helper_command, interpreters, last_chars, parse_frame};
    use serde_json::json;
    use std::path::Path;

    #[test]
    fn helper_events_parse() {
        assert_eq!(parse_frame(r#"{"event":"ready"}"#), Some(Frame::Ready));
        assert_eq!(parse_frame(r#"{"event":"no-jupyter","extra":1}"#), Some(Frame::Missing));
        assert_eq!(parse_frame(r#"{"event":"finished","status":"error","execution_count":4}"#), Some(Frame::Done { status: "error".into(), execution_count: Some(4) }));
        assert_eq!(parse_frame(r#"{"event":"finished","execution_count":null}"#), Some(Frame::Done { status: "ok".into(), execution_count: None }));
        assert_eq!(
            parse_frame(r#"{"event":"output","msg_type":"stream","content":{"name":"stdout","text":"x"}}"#),
            Some(Frame::Output { msg_type: "stream".into(), content: json!({"name":"stdout","text":"x"}) })
        );
        // Content must be an object; unknown message types and junk are dropped.
        assert_eq!(parse_frame(r#"{"event":"output","msg_type":"stream","content":3}"#), None);
        assert_eq!(parse_frame(r#"{"event":"output","msg_type":"comm_open","content":{}}"#), None);
        assert_eq!(parse_frame(r#"{"event":"later"}"#), None);
        assert_eq!(parse_frame("Kernel started"), None);
    }

    #[test]
    fn the_helper_goes_in_as_text_not_as_a_file() {
        let py = Python { program: "python".into(), args: vec!["-X".into(), "utf8".into()], label: "python".into() };
        let cmd = helper_command(&py, &std::env::temp_dir());
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args, ["-X", "utf8", "-c", HELPER]);
        assert!(!args.iter().any(|a| a.ends_with(".py")));
        assert_eq!(cmd.get_current_dir(), Some(std::env::temp_dir().as_path()));
    }

    #[test]
    fn the_helper_follows_the_messaging_protocol() {
        // Outputs are matched to the request and the cell ends on idle + reply.
        for needle in ["parent_header", "execution_state", "\"idle\"", "get_shell_msg", "allow_stdin=False", "interrupt_kernel", "shutdown_kernel"] {
            assert!(HELPER.contains(needle), "{needle}");
        }
    }

    #[test]
    fn environments_are_searched_from_the_notebook_up_to_the_root() {
        let root = Path::new("/w");
        let dirs = folders_up_to(Some(Path::new("/w/a/b")), root);
        assert_eq!(dirs, [Path::new("/w/a/b"), Path::new("/w/a"), Path::new("/w")]);
        // A notebook outside the workspace: only its own folder.
        assert_eq!(folders_up_to(Some(Path::new("/elsewhere/x")), root), [Path::new("/elsewhere/x")]);
    }

    #[test]
    fn workspace_environments_come_first() {
        let dir = std::env::temp_dir().join(format!("cosmo-nb-envs-{}", std::process::id()));
        let sub = dir.join("analysis");
        let near = if cfg!(windows) { sub.join(".conda").join("python.exe") } else { sub.join(".conda").join("bin").join("python") };
        let far = if cfg!(windows) { dir.join(".venv").join("Scripts").join("python.exe") } else { dir.join(".venv").join("bin").join("python") };
        for exe in [&near, &far] {
            std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
            std::fs::write(exe, "").unwrap();
        }
        let found = interpreters(&sub.join("a.ipynb"), &dir);
        let firsts: Vec<_> = found.iter().take(2).map(|p| (p.program.clone(), p.label.clone())).collect();
        assert_eq!(firsts, [(near.clone(), "analysis/.conda".to_string()), (far.clone(), ".venv".to_string())]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Against a real kernel: `COSMO_TEST_PYTHON=<python with ipykernel>
    /// cargo test -p cosmo-app kernel -- --ignored`.
    #[test]
    #[ignore = "needs a Python with ipykernel (COSMO_TEST_PYTHON)"]
    fn cells_run_fail_and_interrupt_in_a_real_kernel() {
        use super::Kernel;
        let program = std::env::var_os("COSMO_TEST_PYTHON").expect("COSMO_TEST_PYTHON");
        let py = Python { program: program.into(), args: vec![], label: "test".into() };
        let mut kernel = Kernel::start(&py, &std::env::temp_dir()).unwrap();
        let wait_for = |kernel: &mut Kernel, done: &dyn Fn(&Frame) -> bool| {
            let mut seen = Vec::new();
            let until = std::time::Instant::now() + std::time::Duration::from_secs(90);
            while std::time::Instant::now() < until {
                let batch = kernel.poll().expect("helper alive");
                let stop = batch.iter().any(done);
                seen.extend(batch);
                if stop {
                    return seen;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            panic!("timed out; saw {seen:?}");
        };
        let is_done = |f: &Frame| matches!(f, Frame::Done { .. });
        wait_for(&mut kernel, &|f| *f == Frame::Ready);
        kernel.execute("print('hi')\n6 * 7");
        let seen = wait_for(&mut kernel, &is_done);
        assert!(seen.iter().any(|f| matches!(f, Frame::Output { msg_type, content } if msg_type == "stream" && content["text"] == "hi\n")), "{seen:?}");
        assert!(seen.iter().any(|f| matches!(f, Frame::Output { msg_type, content } if msg_type == "execute_result" && content["data"]["text/plain"] == "42")), "{seen:?}");
        assert!(matches!(seen.last(), Some(Frame::Done { status, execution_count: Some(1) }) if status == "ok"));
        kernel.execute("1 / 0");
        let seen = wait_for(&mut kernel, &is_done);
        assert!(seen.iter().any(|f| matches!(f, Frame::Output { msg_type, content } if msg_type == "error" && content["ename"] == "ZeroDivisionError")));
        assert!(matches!(seen.last(), Some(Frame::Done { status, .. }) if status == "error"));
        kernel.execute("import time\ntime.sleep(60)");
        std::thread::sleep(std::time::Duration::from_secs(2));
        kernel.interrupt();
        let seen = wait_for(&mut kernel, &is_done);
        assert!(seen.iter().any(|f| matches!(f, Frame::Output { msg_type, content } if msg_type == "error" && content["ename"] == "KeyboardInterrupt")), "{seen:?}");
    }

    #[test]
    fn stderr_keeps_only_its_end() {
        let mut tail = StderrTail::default();
        for i in 0..2000 {
            tail.push(format!("line {i}"));
        }
        let text = tail.text();
        assert!(text.len() <= StderrTail::KEEP_BYTES && text.ends_with("line 1999") && !text.contains("line 10\n"));
        tail.clear();
        assert_eq!(tail.text(), "");
        assert_eq!(last_chars("abcdé", 2), "dé");
        assert_eq!(last_chars("ab", 5), "ab");
    }
}
