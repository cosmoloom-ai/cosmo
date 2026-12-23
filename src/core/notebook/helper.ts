/**
 * The program that runs a notebook's cells, as text for `python -c`: no file of it is ever written, so nobody can put another in its
 * place. It starts a kernel in the interpreter it runs in and speaks one JSON object per line: commands on stdin, events on stdout.
 * When stdin closes it shuts the kernel down, and when the kernel dies it ends, so neither outlives the other.
 *
 * A request goes to the kernel's shell channel. What the cell shows comes on the output channel with the request's id as its parent;
 * there the state `idle` ends it, and the reply on the shell channel carries the status and the count.
 */
export const HELPER = `import json, os, queue, sys, threading

# Events have stdout for themselves; what a library prints goes to stderr.
events = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)
sys.stdout = sys.stderr
events_lock = threading.Lock()

def tell(event, **fields):
    line = (json.dumps({"event": event, **fields}) + "\\n").encode("utf-8")
    with events_lock:
        while line:
            line = line[events.write(line):]

try:
    import ipykernel
    from jupyter_client.manager import KernelManager
    from jupyter_client.kernelspec import KernelSpec
except ImportError:
    tell("no-jupyter")
    sys.exit(0)

SHOWN = ("stream", "display_data", "execute_result", "update_display_data", "clear_output", "error")

def of(message, request):
    return message is not None and message.get("parent_header", {}).get("msg_id") == request

def receive(get, timeout):
    try:
        return get(timeout=timeout)
    except queue.Empty:
        return None

def run_cell(code):
    request = client.execute(code, store_history=True, allow_stdin=False)
    idle, reply = False, None
    while not (idle and reply is not None):
        if not manager.is_alive():
            return
        if not idle:
            message = receive(client.get_iopub_msg, 0.2)
            if of(message, request):
                kind, content = message["header"]["msg_type"], message["content"]
                if kind in SHOWN:
                    tell("output", msg_type=kind, content=content)
                elif kind == "status" and content.get("execution_state") == "idle":
                    idle = True
        if reply is None:
            message = receive(client.get_shell_msg, 0.2 if idle else 0)
            if of(message, request):
                reply = message["content"]
    tell("finished", status=reply.get("status", "ok"), execution_count=reply.get("execution_count"))

def run_cells():
    while True:
        run_cell(cells.get())

def watch():
    pause = threading.Event()
    while manager.is_alive():
        pause.wait(0.5)
    os._exit(3)

manager = KernelManager()
# In this very interpreter, whatever kernels are installed.
manager._kernel_spec = KernelSpec(argv=[sys.executable, "-m", "ipykernel_launcher", "-f", "{connection_file}"], display_name="Python 3", language="python")
manager.start_kernel()
client = manager.client()
client.start_channels()
try:
    client.wait_for_ready(timeout=60)
except RuntimeError:
    manager.shutdown_kernel(now=True)
    sys.exit(2)
cells = queue.Queue()
threading.Thread(target=run_cells, daemon=True).start()
threading.Thread(target=watch, daemon=True).start()
tell("ready")
for line in sys.stdin.buffer:
    command = json.loads(line)
    if command.get("do") == "run":
        cells.put(command.get("code", ""))
    elif command.get("do") == "interrupt":
        manager.interrupt_kernel()
client.stop_channels()
manager.shutdown_kernel(now=True)
os._exit(0)
`
