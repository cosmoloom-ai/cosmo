# In place of the desktop's own bindings: an editor with a window, so that the script for Linux runs where there is no AT-SPI. Put before it.
import ctypes
import os
import sys
import time
import types
from enum import Enum, auto


class State(Enum):
    ACTIVE = auto(); CHECKABLE = auto(); CHECKED = auto(); DEFUNCT = auto(); EDITABLE = auto(); ENABLED = auto(); EXPANDABLE = auto(); EXPANDED = auto()
    HORIZONTAL = auto(); ICONIFIED = auto(); PRESSED = auto(); SELECTABLE = auto(); SENSITIVE = auto(); SHOWING = auto(); VERTICAL = auto()


did = []


class Element:
    def __init__(self, role, name="", states=(), children=(), actions=(), text=None, value=None, box=(0, 0, 100, 20), selects=False):
        self.role, self.name, self.children, self.actions, self.text, self.value, self.box, self.selects = role, name, list(children), actions, text, value, box, selects
        self.states, self.parent = {State.SHOWING, State.ENABLED, *states}, None
        for child in self.children:
            child.parent = self

    get_child_count = lambda self: len(self.children)
    get_child_at_index = lambda self, i: self.children[i]
    get_role_name = lambda self: self.role
    get_name = lambda self: self.name
    get_description = lambda self: ""
    get_parent = lambda self: self.parent
    get_process_id = lambda self: 70
    get_index_in_parent = lambda self: self.parent.children.index(self)
    get_state_set = lambda self: types.SimpleNamespace(contains=self.states.__contains__)
    get_component_iface = lambda self: self
    get_action_iface = lambda self: self.actions or None
    get_text_iface = lambda self: self.text is not None
    get_editable_text_iface = lambda self: self.text is not None
    get_value_iface = lambda self: self.value is not None
    get_selection_iface = lambda self: self.selects
    clear_cache = lambda self: None


def note(*what):
    did.append(what)
    return True


def key(code, text, kind):
    """Ctrl+Q cannot be pressed, and Ctrl+W hangs. All of it also goes to a file, for when this process has ended."""
    with open(os.environ.get("FAKE_KEYS", os.devnull), "a") as file:
        file.write(f"{kind} {text or code}\n")
    if kind == "symbol" and code == 0x71:
        raise RuntimeError("no such key")
    if kind == "symbol" and code == 0x77:
        time.sleep(20)
    return note("key", kind, text or code)


def set_text(element, text):
    element.text = text
    return True


def set_value(element, value):
    element.value = value
    return True


bar = Element("scroll bar", states=[State.VERTICAL], value=0.0)
window = Element("frame", "Letter", [State.ACTIVE], [
    Element("scroll pane", children=[Element("text", "Body", [State.EDITABLE], text="Dear é"), bar], box=(0, 0, 100, 200)),
    Element("push button", "Save", actions=["click"]),
    Element("check box", "Wrap", actions=["click"]),
    Element("toggle button", "Bold", [State.PRESSED], actions=["click"]),
    Element("list", "Files", selects=True, children=[Element("list item", "a.txt", [State.SELECTABLE])]),
], box=(10, 20, 600, 400))
hidden = Element("frame", "Away")
hidden.states = {State.ICONIFIED}
desktop = Element("desktop", children=[Element("application", "editor", children=[hidden, window]), Element("application", "panel", children=[Element("menu bar")])])

Atspi = types.SimpleNamespace(
    StateType=State, CoordType=types.SimpleNamespace(SCREEN=0), ScrollType=types.SimpleNamespace(ANYWHERE=0),
    KeySynthType=types.SimpleNamespace(PRESS="press", RELEASE="release", SYM="symbol", STRING="text"),
    init=lambda: 0, get_desktop=lambda _: desktop,
    Component=types.SimpleNamespace(
        get_extents=lambda e, _: types.SimpleNamespace(x=e.box[0], y=e.box[1], width=e.box[2], height=e.box[3]),
        scroll_to=lambda e, _: note("show", e.name)),
    Action=types.SimpleNamespace(
        get_n_actions=lambda e: len(e.actions), get_action_name=lambda e, i: e.actions[i], do_action=lambda e, i: note(e.actions[i], e.name)),
    Text=types.SimpleNamespace(get_text=lambda e, a, b: e.text[a:b], get_character_count=lambda e: len(e.text)),
    EditableText=types.SimpleNamespace(set_text_contents=set_text, insert_text=lambda e, at, text, _: set_text(e, e.text[:at] + text + e.text[at:])),
    Value=types.SimpleNamespace(
        get_current_value=lambda e: e.value, get_minimum_value=lambda e: 0.0, get_maximum_value=lambda e: 500.0, set_current_value=set_value),
    Selection=types.SimpleNamespace(select_child=lambda e, i: note("select", e.children[i].name)),
    generate_keyboard_event=key, generate_mouse_event=lambda x, y, what: note("mouse", x, y, what),
)


def call(*asked):
    """The switch of the desktop's accessibility, off at first."""
    _, _, _, method, (_, _, *value) = asked[:5]
    if method == "Set":
        note("switch", *value)
    return types.SimpleNamespace(unpack=lambda: [False])


def x_server():
    """The X library, and a window manager that knows three windows: another one of the editor, the letter, and one of another app with its title."""
    kept, names = [], {}
    has = {1: {"_NET_CLIENT_LIST": [7, 8, 9]}, 7: {"_NET_WM_PID": [70], "_NET_WM_NAME": b"Away"}, 8: {"_NET_WM_PID": [70], "_NET_WM_NAME": b"Letter"}, 9: {"_NET_WM_PID": [80], "_NET_WM_NAME": b"Letter"}}

    def intern(_, name, __):
        return names.setdefault(name.decode(), len(names) + 1)

    def get(_, where, name, *rest):
        value = has[where.value][next(known for known, number in names.items() if number == name.value)]
        kept.append(ctypes.create_string_buffer(value) if isinstance(value, bytes) else (ctypes.c_ulong * len(value))(*value))
        count, _, data = (one._obj for one in rest[-3:])
        count.value, data.value = len(value), ctypes.addressof(kept[-1])

    def send(_, __, ___, ____, event):
        note("front", event._obj.window, next(known for known, number in names.items() if number == event._obj.what))

    return types.SimpleNamespace(
        XOpenDisplay=lambda _: 1, XDefaultRootWindow=lambda _: 1, XInternAtom=intern, XGetWindowProperty=get, XSendEvent=send, XFree=lambda _: 0, XCloseDisplay=lambda _: 0,
        XSetErrorHandler=lambda _: 0)


ctypes.CDLL = lambda _: x_server()

gi = types.ModuleType("gi")
gi.require_version = lambda *_: None
gi.repository = types.ModuleType("gi.repository")
gi.repository.Atspi, gi.repository.GLib = Atspi, types.SimpleNamespace(Error=OSError, Variant=lambda _, value: value)
gi.repository.Gio = types.SimpleNamespace(
    BusType=types.SimpleNamespace(SESSION=0), DBusCallFlags=types.SimpleNamespace(NONE=0), bus_get_sync=lambda *_: types.SimpleNamespace(call_sync=call))
sys.modules["gi"], sys.modules["gi.repository"] = gi, gi.repository

