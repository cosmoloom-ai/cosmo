# Computer use on Linux, for `python3` (src/core/computer/linux.ts): the windows and elements of other apps through AT-SPI, the accessibility
# interface of the desktop. A line of JSON comes in for each question ({id, method, args}), and one goes out ({id, result} or {id, error}).

import json
import math
import os
import signal
import sys
import time

import gi

gi.require_version("Atspi", "2.0")
from gi.repository import Atspi  # noqa: E402

DEEPEST = 100
# Only an X server lets a program press keys, click and take pictures; on Wayland each of these asks the user.
HAS_X = bool(os.environ.get("DISPLAY")) and os.environ.get("XDG_SESSION_TYPE") != "wayland"
WINDOWS = {"frame", "window", "dialog", "file chooser", "alert"}

State, Component, Text, Value = Atspi.StateType, Atspi.Component, Atspi.Text, Atspi.Value


def needs_x(what):
    if not HAS_X:
        raise RuntimeError(f"Wayland lets no program {what} other apps' windows; it works in an X11 session")


def inside(element):
    return [child for child in (element.get_child_at_index(i) for i in range(element.get_child_count())) if child]


def has(element, state):
    return element.get_state_set().contains(state)


def rect(element):
    if not element.get_component_iface():
        return [0, 0, 0, 0]
    box = Component.get_extents(element, Atspi.CoordType.SCREEN)
    return [box.x, box.y, box.x + box.width, box.y + box.height]


# ---- windows

# Each window that was ever seen has a number. One of an earlier helper must not mean another window now: they begin somewhere else each time.
first_number = int(time.time()) % 1_000_000 * 1000
seen = []


def number(window):
    if window not in seen:
        seen.append(window)
    return first_number + seen.index(window)


def window_of(at):
    place = at - first_number
    if not 0 <= place < len(seen) or has(seen[place], State.DEFUNCT):
        raise RuntimeError("the window is gone")
    return seen[place]


def windows():
    found = []
    for app in inside(Atspi.get_desktop(0)):
        try:
            for window in inside(app):
                if window.get_role_name() not in WINDOWS or not (has(window, State.SHOWING) or has(window, State.ICONIFIED)):
                    continue
                left, top, right, bottom = rect(window)
                found.append((not has(window, State.ACTIVE), {
                    "id": number(window), "pid": app.get_process_id(), "title": window.get_name() or "", "path": app.get_name() or "",
                    "left": left, "top": top, "right": right, "bottom": bottom, "minimized": has(window, State.ICONIFIED),
                }))
        except gi.repository.GLib.Error:
            pass  # An app that ended meanwhile, or does not answer.
    # Nobody tells the order of the others.
    return [window for _, window in sorted(found, key=lambda one: one[0])]


def foreground():
    return next((window["id"] for window in windows() if has(window_of(window["id"]), State.ACTIVE)), 0)


def raise_window(at):
    Component.grab_focus(window_of(at))


# ---- the elements of a window

# The elements of the last `read`, which the other questions mean by their place.
elements = []


def read(at, most):
    elements.clear()
    found = []

    def visit(element, depth):
        if len(elements) >= most or depth > DEEPEST:
            return
        children = [child for child in inside(element) if has(child, State.SHOWING) or depth == 0]
        elements.append(element)
        found.append({"depth": depth, "children": len(children), **describe(element)})
        for child in children:
            visit(child, depth + 1)

    window = window_of(at)
    window.clear_cache()
    visit(window, 0)
    return found


def actions(element):
    if not element.get_action_iface():
        return []
    return [Atspi.Action.get_action_name(element, i) or "" for i in range(Atspi.Action.get_n_actions(element))]


def written(element):
    return Text.get_text(element, 0, Text.get_character_count(element))


def describe(element):
    can = actions(element)
    holder = element.get_parent()
    if element.get_editable_text_iface() and has(element, State.EDITABLE):
        can.append("set text")
    number_here = element.get_value_iface()
    if number_here:
        can.append("set number")
    if holder and holder.get_selection_iface() and has(element, State.SELECTABLE):
        can.append("select in list")
    if any(bar_of(element, across) for across in (True, False)):
        can.append("scroll")
    value = str(Value.get_current_value(element)) if number_here else ""
    if element.get_text_iface():
        value = written(element)
    if has(element, State.CHECKABLE):
        value = "on" if has(element, State.CHECKED) else "off"
    return {
        "role": element.get_role_name() or "", "subrole": "", "name": element.get_name() or element.get_description() or "", "value": value,
        "disabled": not (has(element, State.SENSITIVE) or has(element, State.ENABLED)), "can": can,
        "expanded": has(element, State.EXPANDED) if has(element, State.EXPANDABLE) else None, "rect": rect(element),
    }


def perform(at, name):
    if not Atspi.Action.do_action(elements[at], actions(elements[at]).index(name)):
        raise RuntimeError(f"the app refused `{name}`")


def taken(ok):
    if not ok:
        raise RuntimeError("the app refused it")


def write(at, text):
    taken(Atspi.EditableText.set_text_contents(elements[at], text))


def append(at, text):
    taken(Atspi.EditableText.insert_text(elements[at], Text.get_character_count(elements[at]), text, len(text.encode())))


def set_number(at, value):
    taken(Value.set_current_value(elements[at], value))


def select(at):
    taken(Atspi.Selection.select_child(elements[at].get_parent(), elements[at].get_index_in_parent()))


def show(at):
    taken(Component.scroll_to(elements[at], Atspi.ScrollType.ANYWHERE))


def bar_of(element, across):
    way = State.HORIZONTAL if across else State.VERTICAL
    if element.get_role_name() != "scroll pane":
        return None
    return next((child for child in inside(element) if child.get_role_name() == "scroll bar" and has(child, way)), None)


def finite(number):
    """Some apps report a bar without an end, which JSON has no word for."""
    return 0 if math.isnan(number) else max(-1e15, min(number, 1e15))


def bar(at, across):
    found = bar_of(elements[at], across)
    if not found:
        return None
    left, top, right, bottom = rect(elements[at])
    return {
        "value": finite(Value.get_current_value(found)), "min": finite(Value.get_minimum_value(found)), "max": finite(Value.get_maximum_value(found)),
        "page": (right - left) if across else (bottom - top),
    }


def scroll_to(at, across, value):
    taken(Value.set_current_value(bar_of(elements[at], across), value))


# ---- the real keyboard and pointer

def keys(strokes):
    needs_x("press keys in")
    ok = True
    for stroke in strokes:
        held = []
        # Whatever happens, also when it is told to end: a key that stays down would change every key the user presses.
        try:
            for code in stroke["held"]:
                held.append(code)
                ok = Atspi.generate_keyboard_event(code, None, Atspi.KeySynthType.PRESS) and ok
            if "text" in stroke:
                ok = Atspi.generate_keyboard_event(0, stroke["text"], Atspi.KeySynthType.STRING) and ok
            else:
                ok = Atspi.generate_keyboard_event(stroke["symbol"], None, Atspi.KeySynthType.SYM) and ok
        finally:
            for code in reversed(held):
                ok = Atspi.generate_keyboard_event(code, None, Atspi.KeySynthType.RELEASE) and ok
    return ok


def click(at, x, y):
    needs_x("click in")
    left, top, right, bottom = rect(window_of(at))
    if not (left <= x < right and top <= y < bottom):
        return "elsewhere"
    return "ok" if Atspi.generate_mouse_event(x, y, "b1c") else "blocked"


def capture(at, file):
    needs_x("take pictures of")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Gdk

    left, top, right, bottom = rect(window_of(at))
    picture = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), left, top, right - left, bottom - top)
    if not picture:
        raise RuntimeError("the window gave no picture")
    picture.savev(file, "png", [], [])
    return [picture.get_width(), picture.get_height()]


# ---- questions and answers

METHODS = {
    "windows": windows, "foreground": foreground, "raise": raise_window, "read": read, "perform": perform, "write": write, "append": append,
    "number": set_number, "select": select, "show": show, "bar": bar, "scrollTo": scroll_to, "keys": keys, "click": click, "capture": capture,
    "permissions": lambda: {"input": HAS_X},
}


def answer(question):
    try:
        return {"id": question["id"], "result": METHODS[question["method"]](*question["args"])}
    except Exception as e:  # noqa: BLE001: whatever it is, the one who asked has to hear it.
        return {"id": question["id"], "error": str(e) or type(e).__name__}


signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
Atspi.init()
for line in sys.stdin:
    print(json.dumps(answer(json.loads(line))), flush=True)
