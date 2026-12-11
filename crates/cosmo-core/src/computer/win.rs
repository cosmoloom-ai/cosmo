//! Computer use on Windows: UI Automation for the tree and the semantic
//! actions (Invoke, Toggle, SelectionItem, ExpandCollapse, Value,
//! RangeValue, Scroll, ScrollItem, LegacyIAccessible), `SendInput` only
//! for what needs the real keyboard or pointer, `PrintWindow` for the
//! screenshot. The tree walk follows `runtime.ps1` (1200 elements,
//! depth 64, generic containers folded, labelled controls without
//! children), read in one cross-process call through a cache request.

use super::{Error, Params, Record, Result, diff_lines, is_skipped_container, query_lines, render_line, suppresses_children, tree_text};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize};
use windows::Win32::System::Threading::{OpenProcess, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW};
use windows::Win32::System::Variant::{VARIANT, VariantClear, VariantToBooleanWithDefault, VariantToStringWithDefault};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, Interface, PCWSTR, PWSTR};

const MAX_NODES: usize = 1200;
const MAX_DEPTH: usize = 64;

fn err(code: &str, e: impl std::fmt::Display) -> Error {
    Error::new(code, e.to_string())
}

fn uia_err(e: windows::core::Error) -> Error {
    err("accessibility_error", e)
}

/// COM for this thread (the app runs each request on its own thread).
struct Com;

impl Com {
    fn init() -> Com {
        // SAFETY: balanced by CoUninitialize in Drop on the same thread.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Com
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        // SAFETY: paired with `init`.
        unsafe { CoUninitialize() };
    }
}

// ---- apps and windows ------------------------------------------------------------

#[derive(Clone, Debug)]
struct Win {
    hwnd: isize,
    pid: u32,
    title: String,
    path: String,
    rect: RECT,
}

fn hwnd(h: isize) -> HWND {
    HWND(h as *mut core::ffi::c_void)
}

fn process_path(pid: u32) -> String {
    // SAFETY: a handle opened and closed here; the buffer outlives the call.
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else { return String::new() };
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len).is_ok();
        let _ = CloseHandle(h);
        if ok { String::from_utf16_lossy(&buf[..len as usize]) } else { String::new() }
    }
}

unsafe extern "system" fn each_window(h: HWND, lp: LPARAM) -> BOOL {
    // SAFETY: `lp` is the Vec passed by `windows()`.
    let out = unsafe { &mut *(lp.0 as *mut Vec<Win>) };
    // SAFETY: plain queries on a window handle EnumWindows gave us.
    unsafe {
        if !IsWindowVisible(h).as_bool() || GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
            return BOOL(1);
        }
        if GetWindowLongPtrW(h, GWL_EXSTYLE) & WS_EX_TOOLWINDOW.0 as isize != 0 {
            return BOOL(1);
        }
        let mut cloaked = 0u32;
        if DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut core::ffi::c_void, 4).is_ok() && cloaked != 0 {
            return BOOL(1);
        }
        let mut buf = [0u16; 512];
        let n = GetWindowTextW(h, &mut buf);
        if n <= 0 {
            return BOOL(1);
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(h, Some(&mut pid as *mut u32));
        let mut rect = RECT::default();
        let _ = GetWindowRect(h, &mut rect);
        out.push(Win { hwnd: h.0 as isize, pid, title: String::from_utf16_lossy(&buf[..n as usize]), path: String::new(), rect });
    }
    BOOL(1)
}

/// Top-level app windows, front to back.
fn windows() -> Vec<Win> {
    let mut out: Vec<Win> = vec![];
    // SAFETY: the callback only touches `out` for the duration of the call.
    let _ = unsafe { EnumWindows(Some(each_window), LPARAM(&mut out as *mut Vec<Win> as isize)) };
    let mut paths = std::collections::HashMap::new();
    for w in &mut out {
        w.path = paths.entry(w.pid).or_insert_with(|| process_path(w.pid)).clone();
    }
    out
}

fn app_json(w: &Win) -> Value {
    json!({ "name": super::app_name_from_path(&w.path), "bundleId": w.path, "pid": w.pid })
}

fn window_json(w: &Win, index: usize) -> Value {
    json!({
        "id": w.hwnd,
        "index": index,
        "title": w.title,
        "x": w.rect.left, "y": w.rect.top,
        "width": w.rect.right - w.rect.left, "height": w.rect.bottom - w.rect.top,
        // SAFETY: a plain query.
        "isMinimized": unsafe { IsIconic(hwnd(w.hwnd)).as_bool() },
    })
}

fn list_apps() -> Value {
    let mut seen = std::collections::HashSet::new();
    let apps: Vec<Value> = windows().iter().filter(|w| seen.insert(w.pid)).map(app_json).collect();
    json!({ "apps": apps })
}

fn app_windows(sel: &str) -> Result<Vec<Win>> {
    let all = windows();
    let mut found: Vec<Win> = all.iter().filter(|w| super::app_matches(sel, w.pid, &w.path)).cloned().collect();
    if found.is_empty() {
        // A window title names it too (app names are accepted).
        let s = sel.to_lowercase();
        found = all.into_iter().filter(|w| w.title.to_lowercase() == s).collect();
    }
    let pids: std::collections::HashSet<u32> = found.iter().map(|w| w.pid).collect();
    if pids.len() > 1 && !sel.starts_with("pid:") {
        return Err(Error::new("ambiguous_app", format!("`{sel}` matches {} running apps; use --app pid:<number> (see list-apps)", pids.len())));
    }
    if found.is_empty() {
        return Err(Error::new("app_not_found", format!("no running app `{sel}` with a window (see list-apps)")));
    }
    Ok(found)
}

fn target(p: &Params) -> Result<(Win, usize)> {
    let sel = p.app.as_deref().ok_or_else(|| Error::new("invalid_argument", "--app is required"))?;
    let wins = app_windows(sel)?;
    if let Some(id) = p.window_id {
        return wins.iter().enumerate().find(|(_, w)| w.hwnd as i64 == id).map(|(i, w)| (w.clone(), i)).ok_or_else(|| Error::new("window_not_found", format!("no window {id} for `{sel}` (see list-windows)")));
    }
    let i = p.window_index.unwrap_or(0);
    wins.get(i).cloned().map(|w| (w, i)).ok_or_else(|| Error::new("window_not_found", format!("`{sel}` has {} windows", wins.len())))
}

// ---- the tree ---------------------------------------------------------------------

struct Node {
    rec: Record,
    el: IUIAutomationElement,
}

struct Walk {
    nodes: Vec<Node>,
    lines: Vec<String>,
    truncated: bool,
    depth_reached: bool,
}

fn automation() -> Result<IUIAutomation> {
    // SAFETY: COM is initialised on this thread (`Com`).
    unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(uia_err)
}

const PROPS: &[UIA_PROPERTY_ID] = &[
    UIA_NamePropertyId,
    UIA_LocalizedControlTypePropertyId,
    UIA_ControlTypePropertyId,
    UIA_AutomationIdPropertyId,
    UIA_IsEnabledPropertyId,
    UIA_BoundingRectanglePropertyId,
    UIA_ValueValuePropertyId,
    UIA_IsInvokePatternAvailablePropertyId,
    UIA_IsTogglePatternAvailablePropertyId,
    UIA_IsSelectionItemPatternAvailablePropertyId,
    UIA_IsExpandCollapsePatternAvailablePropertyId,
    UIA_IsValuePatternAvailablePropertyId,
    UIA_IsScrollPatternAvailablePropertyId,
    UIA_IsScrollItemPatternAvailablePropertyId,
    UIA_IsRangeValuePatternAvailablePropertyId,
];

fn cached_bool(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> bool {
    // SAFETY: the VARIANT is read then cleared here.
    unsafe {
        let Ok(mut v) = el.GetCachedPropertyValue(id) else { return false };
        let b = VariantToBooleanWithDefault(&v as *const VARIANT, false).as_bool();
        let _ = VariantClear(&mut v);
        b
    }
}

fn cached_string(el: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> String {
    // SAFETY: the string is copied before the VARIANT is cleared.
    unsafe {
        let Ok(mut v) = el.GetCachedPropertyValue(id) else { return String::new() };
        let s = VariantToStringWithDefault(&v as *const VARIANT, PCWSTR::null());
        let out = if s.is_null() { String::new() } else { s.to_string().unwrap_or_default() };
        let _ = VariantClear(&mut v);
        out
    }
}

fn record_of(el: &IUIAutomationElement, index: usize, parent: Option<usize>) -> Record {
    // SAFETY: cached reads of an element from BuildUpdatedCache.
    unsafe {
        let name = el.CachedName().map(|b| b.to_string()).unwrap_or_default();
        let auto_id = el.CachedAutomationId().map(|b| b.to_string()).unwrap_or_default();
        let mut role = el.CachedLocalizedControlType().map(|b| b.to_string()).unwrap_or_default();
        if role.is_empty() {
            role = format!("control {}", el.CachedControlType().map(|c| c.0).unwrap_or_default());
        }
        let r = el.CachedBoundingRectangle().unwrap_or_default();
        let mut actions = vec![];
        for (id, label) in [
            (UIA_IsInvokePatternAvailablePropertyId, "Invoke"),
            (UIA_IsTogglePatternAvailablePropertyId, "Toggle"),
            (UIA_IsSelectionItemPatternAvailablePropertyId, "Select"),
            (UIA_IsExpandCollapsePatternAvailablePropertyId, "Expand"),
            (UIA_IsScrollItemPatternAvailablePropertyId, "ScrollToVisible"),
        ] {
            if cached_bool(el, id) {
                actions.push(label.to_string());
                if label == "Expand" {
                    actions.push("Collapse".into());
                }
            }
        }
        let value = if cached_bool(el, UIA_IsValuePatternAvailablePropertyId) { cached_string(el, UIA_ValueValuePropertyId) } else { String::new() };
        Record {
            index,
            role,
            name: if name.trim().is_empty() { auto_id } else { name },
            value,
            disabled: !el.CachedIsEnabled().map(|b| b.as_bool()).unwrap_or(true),
            actions,
            rect: [r.left, r.top, r.right, r.bottom],
            parent,
        }
    }
}

fn children(el: &IUIAutomationElement) -> Vec<IUIAutomationElement> {
    // SAFETY: cached children of a cached element.
    unsafe {
        let Ok(arr) = el.GetCachedChildren() else { return vec![] };
        let n = arr.Length().unwrap_or(0);
        (0..n).filter_map(|i| arr.GetElement(i).ok()).collect()
    }
}

fn walk(win: &Win, limit: usize) -> Result<Walk> {
    let a = automation()?;
    // SAFETY: UI Automation calls on objects created here.
    let root = unsafe {
        let req = a.CreateCacheRequest().map_err(uia_err)?;
        for p in PROPS {
            req.AddProperty(*p).map_err(uia_err)?;
        }
        req.SetTreeScope(TreeScope_Subtree).map_err(uia_err)?;
        a.ElementFromHandleBuildCache(hwnd(win.hwnd), &req).map_err(uia_err)?
    };
    let mut w = Walk { nodes: vec![], lines: vec![], truncated: false, depth_reached: false };
    visit(&mut w, root, 0, None, limit);
    Ok(w)
}

fn visit(w: &mut Walk, el: IUIAutomationElement, depth: usize, parent: Option<usize>, limit: usize) {
    let rec = record_of(&el, w.nodes.len(), parent);
    let kids = children(&el);
    if is_skipped_container(&rec.role, &rec.name, &rec.value, &rec.actions, kids.len()) {
        visit_children(w, kids, depth, parent, limit);
        return;
    }
    let index = rec.index;
    w.lines.push(format!("{}{}", "\t".repeat(depth), render_line(&rec)));
    let suppress = suppresses_children(&rec.role, &rec.name, &rec.value);
    w.nodes.push(Node { rec, el });
    if !suppress {
        visit_children(w, kids, depth + 1, Some(index), limit);
    }
}

fn visit_children(w: &mut Walk, kids: Vec<IUIAutomationElement>, depth: usize, parent: Option<usize>, limit: usize) {
    let n = kids.len();
    for (i, k) in kids.into_iter().enumerate() {
        if w.nodes.len() >= limit || depth > MAX_DEPTH {
            w.truncated = true;
            w.depth_reached |= depth > MAX_DEPTH;
            w.lines.push(format!("{}... {} more not shown (snapshot limit)", "\t".repeat(depth), n - i));
            return;
        }
        visit(w, k, depth, parent, limit);
    }
}

/// The last snapshot of a window: what an index meant.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    pid: u32,
    limit: usize,
    lines: Vec<String>,
    elements: Vec<(usize, String, String)>,
}

fn saved_path(win: &Win) -> PathBuf {
    super::state_dir().join("state").join(format!("{}.json", win.hwnd))
}

fn save(win: &Win, w: &Walk, limit: usize) {
    let s = Saved { pid: win.pid, limit, lines: w.lines.clone(), elements: w.nodes.iter().map(|n| (n.rec.index, n.rec.role.clone(), n.rec.name.clone())).collect() };
    let _ = crate::store::write_json(&saved_path(win), &s);
}

fn load_saved(win: &Win) -> Option<Saved> {
    let s: Saved = crate::store::read_json(&saved_path(win));
    (s.pid == win.pid && !s.elements.is_empty()).then_some(s)
}

fn subtree(w: &Walk, root: usize) -> Vec<String> {
    let inside = |mut i: usize| loop {
        if i == root {
            return true;
        }
        match w.nodes.iter().find(|n| n.rec.index == i).and_then(|n| n.rec.parent) {
            Some(p) => i = p,
            None => return false,
        }
    };
    w.lines.iter().filter(|l| super::line_index(l).is_some_and(inside)).cloned().collect()
}

fn screenshot(win: &Win) -> std::result::Result<Value, String> {
    let (wd, ht, rgba) = crate::screenshot::capture_window(win.hwnd).map_err(|e| e.to_string())?;
    let dir = super::state_dir().join("shots");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("{}-{}.png", win.hwnd, crate::model::now()));
    std::fs::write(&path, crate::screenshot::png(wd, ht, &rgba)).map_err(|e| e.to_string())?;
    // Keep the last 20.
    if let Ok(rd) = std::fs::read_dir(&dir) {
        let mut all: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        all.sort_by_key(|p| p.metadata().and_then(|m| m.modified()).ok());
        let extra = all.len().saturating_sub(20);
        for p in all.into_iter().take(extra) {
            let _ = std::fs::remove_file(p);
        }
    }
    Ok(json!({ "path": path, "format": "png", "width": wd, "height": ht, "scale": 1 }))
}

fn snapshot_json(win: &Win, index: usize, w: &Walk, lines: Vec<String>, root: Option<usize>, limit: usize) -> Value {
    let name = super::app_name_from_path(&win.path);
    json!({
        "id": format!("{}:{}:{}", name, win.pid, win.hwnd),
        "app": app_json(win),
        "window": window_json(win, index),
        "coordinateSpace": "screen",
        "treeText": tree_text(&name, win.pid, &win.title, root, &lines),
        "elementCount": w.nodes.len(),
        "disabledElementIndexes": w.nodes.iter().filter(|n| n.rec.disabled).map(|n| n.rec.index).collect::<Vec<_>>(),
        "truncation": { "truncated": w.truncated, "maxNodes": limit, "maxDepth": MAX_DEPTH, "maxDepthReached": w.depth_reached },
    })
}

fn get_app_state(p: &Params) -> Result<Value> {
    let (win, index) = target(p)?;
    let limit = if p.element_index.is_some() { 5000 } else { MAX_NODES };
    let w = walk(&win, limit)?;
    save(&win, &w, limit);
    let mut lines = match p.element_index {
        Some(i) => {
            if !w.nodes.iter().any(|n| n.rec.index == i) {
                return Err(Error::new("element_not_found", format!("no element {i}; run get-app-state again")));
            }
            subtree(&w, i)
        }
        None => w.lines.clone(),
    };
    if let Some(q) = p.query.as_deref().filter(|q| !q.trim().is_empty()) {
        lines = query_lines(&lines, q.trim());
    }
    if let Some(max) = p.max_elements
        && lines.len() > max
    {
        let more = lines.len() - max;
        lines.truncate(max);
        lines.push(format!("... {more} more not shown (--max-elements)"));
    }
    let snap = snapshot_json(&win, index, &w, lines, p.element_index, limit);
    let (shot, status) = if p.no_screenshot {
        (Value::Null, json!({ "state": "skipped", "reason": "no_screenshot_flag" }))
    } else {
        match screenshot(&win) {
            Ok(s) => (s, json!({ "state": "captured" })),
            Err(e) => (Value::Null, json!({ "state": "failed", "code": "screenshot_failed", "message": e })),
        }
    };
    Ok(json!({ "snapshot": snap, "screenshot": shot, "screenshotStatus": status }))
}

/// The element at `index` of the latest snapshot, re-read now; refused when
/// what is there is not what the snapshot showed.
fn element(win: &Win, index: usize) -> Result<(Walk, usize)> {
    let saved = load_saved(win).ok_or_else(|| Error::new("no_snapshot", "run get-app-state for this window first"))?;
    let (_, role, name) = saved.elements.iter().find(|e| e.0 == index).cloned().ok_or_else(|| Error::new("element_not_found", format!("element {index} is not in the latest get-app-state")))?;
    let w = walk(win, saved.limit.max(MAX_NODES))?;
    let pos = w.nodes.iter().position(|n| n.rec.index == index && n.rec.role == role && n.rec.name == name).ok_or_else(|| Error::new("stale_element", format!("element {index} ({role} {name}) changed; run get-app-state again")))?;
    Ok((w, pos))
}

fn pattern<T: Interface>(el: &IUIAutomationElement, id: UIA_PATTERN_ID) -> Option<T> {
    // SAFETY: a COM query on a live element.
    unsafe { el.GetCurrentPatternAs::<T>(id).ok() }
}

/// A click through UI Automation, if the element has a pattern for it.
fn semantic_click(el: &IUIAutomationElement) -> Option<windows::core::Result<()>> {
    // SAFETY: pattern calls on a live element.
    unsafe {
        if let Some(x) = pattern::<IUIAutomationInvokePattern>(el, UIA_InvokePatternId) {
            return Some(x.Invoke());
        }
        if let Some(x) = pattern::<IUIAutomationTogglePattern>(el, UIA_TogglePatternId) {
            return Some(x.Toggle());
        }
        if let Some(x) = pattern::<IUIAutomationSelectionItemPattern>(el, UIA_SelectionItemPatternId) {
            return Some(x.Select());
        }
        if let Some(x) = pattern::<IUIAutomationExpandCollapsePattern>(el, UIA_ExpandCollapsePatternId) {
            let open = x.CurrentExpandCollapseState().is_ok_and(|s| s == ExpandCollapseState_Expanded);
            return Some(if open { x.Collapse() } else { x.Expand() });
        }
        let x = pattern::<IUIAutomationLegacyIAccessiblePattern>(el, UIA_LegacyIAccessiblePatternId)?;
        x.DoDefaultAction().ok().map(Ok)
    }
}

fn foreground(win: &Win) -> bool {
    // SAFETY: a plain query.
    unsafe { GetForegroundWindow().0 as isize == win.hwnd }
}

/// Make sure the window is in front for real input (`--restore-window`).
fn need_front(win: &Win, p: &Params, what: &str) -> Result<()> {
    if foreground(win) {
        return Ok(());
    }
    if !p.restore_window {
        return Err(Error::new(
            "window_not_foreground",
            format!("{what} needs the real keyboard or pointer and the window is not in front; ask the user before passing --restore-window"),
        ));
    }
    // SAFETY: plain window calls on the target.
    unsafe {
        if IsIconic(hwnd(win.hwnd)).as_bool() {
            let _ = ShowWindow(hwnd(win.hwnd), SW_RESTORE);
        }
        let _ = SetForegroundWindow(hwnd(win.hwnd));
    }
    std::thread::sleep(Duration::from_millis(150));
    if foreground(win) { Ok(()) } else { Err(Error::new("window_not_foreground", "the window could not be brought to the front")) }
}

fn send(inputs: &[INPUT]) -> Result<()> {
    // SAFETY: a slice of initialised INPUTs.
    let n = unsafe { SendInput(inputs, std::mem::size_of::<INPUT>() as i32) };
    if n as usize == inputs.len() { Ok(()) } else { Err(Error::new("input_failed", "the input was blocked (another window or UIPI)")) }
}

fn key_input(vk: VIRTUAL_KEY, scan: u16, flags: KEYBD_EVENT_FLAGS) -> INPUT {
    INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }
}

fn type_unicode(text: &str) -> Result<()> {
    let mut v = vec![];
    for u in text.encode_utf16() {
        v.push(key_input(VIRTUAL_KEY(0), u, KEYEVENTF_UNICODE));
        v.push(key_input(VIRTUAL_KEY(0), u, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
    }
    send(&v)
}

fn vk_of(key: &str) -> Option<VIRTUAL_KEY> {
    let k = match key {
        "return" => VK_RETURN,
        "tab" => VK_TAB,
        "escape" => VK_ESCAPE,
        "backspace" => VK_BACK,
        "delete" | "del" => VK_DELETE,
        "insert" => VK_INSERT,
        "space" => VK_SPACE,
        "up" | "arrowup" => VK_UP,
        "down" | "arrowdown" => VK_DOWN,
        "left" | "arrowleft" => VK_LEFT,
        "right" | "arrowright" => VK_RIGHT,
        "home" => VK_HOME,
        "end" => VK_END,
        "pageup" => VK_PRIOR,
        "pagedown" => VK_NEXT,
        k if k.len() > 1 && k.starts_with('f') && k[1..].parse::<u16>().is_ok_and(|n| (1..=24).contains(&n)) => VIRTUAL_KEY(VK_F1.0 + k[1..].parse::<u16>().unwrap_or(1) - 1),
        k if k.chars().count() == 1 => {
            let c = k.chars().next()?.to_ascii_uppercase();
            if c.is_ascii_alphanumeric() { VIRTUAL_KEY(c as u16) } else { return None }
        }
        _ => return None,
    };
    Some(k)
}

fn press(spec: &super::KeySpec) -> Result<()> {
    let key = vk_of(&spec.key).ok_or_else(|| Error::new("invalid_argument", format!("unknown key `{}`", spec.key)))?;
    let mods: Vec<VIRTUAL_KEY> = spec
        .modifiers
        .iter()
        .map(|m| match m.as_str() {
            "ctrl" => VK_CONTROL,
            "alt" => VK_MENU,
            "shift" => VK_SHIFT,
            _ => VK_LWIN,
        })
        .collect();
    let mut v: Vec<INPUT> = mods.iter().map(|m| key_input(*m, 0, KEYBD_EVENT_FLAGS(0))).collect();
    v.push(key_input(key, 0, KEYBD_EVENT_FLAGS(0)));
    v.push(key_input(key, 0, KEYEVENTF_KEYUP));
    v.extend(mods.iter().rev().map(|m| key_input(*m, 0, KEYEVENTF_KEYUP)));
    send(&v)
}

fn click_at(x: i32, y: i32) -> Result<()> {
    let mut old = POINT::default();
    // SAFETY: plain pointer calls; the pointer goes back where it was.
    unsafe {
        let _ = GetCursorPos(&mut old);
        SetCursorPos(x, y).map_err(|e| err("input_failed", e))?;
    }
    let m = |flags| INPUT { r#type: INPUT_MOUSE, Anonymous: INPUT_0 { mi: MOUSEINPUT { dx: 0, dy: 0, mouseData: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } };
    let r = send(&[m(MOUSEEVENTF_LEFTDOWN), m(MOUSEEVENTF_LEFTUP)]);
    std::thread::sleep(Duration::from_millis(50));
    // SAFETY: as above.
    unsafe {
        let _ = SetCursorPos(old.x, old.y);
    }
    r
}

/// After an action: the changed lines (or the whole tree), and whether the
/// window came forward.
fn after(win: &Win, index: usize, p: &Params, was_front: bool) -> Result<Value> {
    std::thread::sleep(Duration::from_millis(250));
    let before = load_saved(win).map(|s| s.lines).unwrap_or_default();
    // `delivery`: did the target window end up in front?
    let delivery = if foreground(win) { "foreground" } else { "background" };
    let _ = was_front;
    // The window may be gone (the action closed it).
    let snap = match walk(win, MAX_NODES) {
        Ok(w) => {
            save(win, &w, MAX_NODES);
            if p.full_tree {
                snapshot_json(win, index, &w, w.lines.clone(), None, MAX_NODES)
            } else {
                let mut s = snapshot_json(win, index, &w, vec![], None, MAX_NODES);
                s["treeDiff"] = json!(true);
                let name = super::app_name_from_path(&win.path);
                s["treeText"] = json!(tree_text(&name, win.pid, &win.title, None, &diff_lines(&before, &w.lines)));
                s
            }
        }
        Err(_) => Value::Null,
    };
    Ok(json!({ "action": { "ok": true, "delivery": delivery }, "snapshot": snap }))
}

fn element_action(p: &Params, what: &str) -> Result<Value> {
    let (win, wi) = target(p)?;
    let was_front = foreground(&win);
    let i = p.element_index.ok_or_else(|| Error::new("invalid_argument", "--element-index is required"))?;
    let (w, pos) = element(&win, i)?;
    let el = w.nodes[pos].el.clone();
    let rect = w.nodes[pos].rec.rect;
    // SAFETY: UI Automation pattern calls on a live element.
    unsafe {
        match what {
            "click" => {
                match semantic_click(&el) {
                    Some(r) => r.map_err(uia_err)?,
                    None => {
                        need_front(&win, p, "clicking this element")?;
                        click_at((rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2)?;
                    }
                }
            }
            "set-value" => {
                let v = p.value.clone().ok_or_else(|| Error::new("invalid_argument", "--value is required"))?;
                if let Some(x) = pattern::<IUIAutomationValuePattern>(&el, UIA_ValuePatternId) {
                    let h = windows::core::BSTR::from(v.as_str());
                    x.SetValue(&h).map_err(uia_err)?;
                } else if let Some(x) = pattern::<IUIAutomationRangeValuePattern>(&el, UIA_RangeValuePatternId) {
                    let n: f64 = v.trim().parse().map_err(|_| Error::new("invalid_argument", "this element takes a number"))?;
                    x.SetValue(n).map_err(uia_err)?;
                } else if let Some(x) = pattern::<IUIAutomationSelectionItemPattern>(&el, UIA_SelectionItemPatternId) {
                    x.Select().map_err(uia_err)?;
                } else {
                    return Err(Error::new("action_unsupported", format!("element {i} takes no value")));
                }
            }
            "type-text" => {
                let t = p.text.clone().ok_or_else(|| Error::new("invalid_argument", "--text is required"))?;
                let x = pattern::<IUIAutomationValuePattern>(&el, UIA_ValuePatternId).ok_or_else(|| Error::new("action_unsupported", format!("element {i} is not a text field")))?;
                // No caret through UI Automation's value: the text goes at the end.
                let cur = x.CurrentValue().map(|b| b.to_string()).unwrap_or_default();
                let h = windows::core::BSTR::from(format!("{cur}{t}").as_str());
                x.SetValue(&h).map_err(uia_err)?;
            }
            "scroll" => {
                let dir = p.direction.as_deref().unwrap_or("down");
                let (h, v) = match dir {
                    "down" => (ScrollAmount_NoAmount, ScrollAmount_LargeIncrement),
                    "up" => (ScrollAmount_NoAmount, ScrollAmount_LargeDecrement),
                    "right" => (ScrollAmount_LargeIncrement, ScrollAmount_NoAmount),
                    "left" => (ScrollAmount_LargeDecrement, ScrollAmount_NoAmount),
                    other => return Err(Error::new("invalid_argument", format!("direction `{other}`: up, down, left or right"))),
                };
                // The element or the nearest ancestor that scrolls.
                let mut at = Some(pos);
                let mut sp = None;
                while let Some(k) = at {
                    if let Some(x) = pattern::<IUIAutomationScrollPattern>(&w.nodes[k].el, UIA_ScrollPatternId) {
                        sp = Some(x);
                        break;
                    }
                    at = w.nodes[k].rec.parent.and_then(|pi| w.nodes.iter().position(|n| n.rec.index == pi));
                }
                let sp = sp.ok_or_else(|| Error::new("action_unsupported", format!("nothing scrolls at element {i}")))?;
                for _ in 0..p.pages.unwrap_or(1).clamp(1, 20) {
                    sp.Scroll(h, v).map_err(uia_err)?;
                }
            }
            "perform-secondary-action" => {
                let a = p.action.clone().ok_or_else(|| Error::new("invalid_argument", "--action is required"))?;
                match a.to_lowercase().as_str() {
                    "invoke" => pattern::<IUIAutomationInvokePattern>(&el, UIA_InvokePatternId).map(|x| x.Invoke()),
                    "toggle" => pattern::<IUIAutomationTogglePattern>(&el, UIA_TogglePatternId).map(|x| x.Toggle()),
                    "select" => pattern::<IUIAutomationSelectionItemPattern>(&el, UIA_SelectionItemPatternId).map(|x| x.Select()),
                    "expand" => pattern::<IUIAutomationExpandCollapsePattern>(&el, UIA_ExpandCollapsePatternId).map(|x| x.Expand()),
                    "collapse" => pattern::<IUIAutomationExpandCollapsePattern>(&el, UIA_ExpandCollapsePatternId).map(|x| x.Collapse()),
                    "scrolltovisible" => pattern::<IUIAutomationScrollItemPattern>(&el, UIA_ScrollItemPatternId).map(|x| x.ScrollIntoView()),
                    _ => return Err(Error::new("invalid_argument", format!("action `{a}`: Invoke, Toggle, Select, Expand, Collapse or ScrollToVisible"))),
                }
                .ok_or_else(|| Error::new("action_unsupported", format!("element {i} has no {a}")))?
                .map_err(uia_err)?;
            }
            _ => unreachable!(),
        }
    }
    after(&win, wi, p, was_front)
}

fn wait(p: &Params) -> Result<Value> {
    let timeout = Duration::from_millis(p.timeout.unwrap_or(10_000).min(120_000));
    let start = Instant::now();
    loop {
        if let Some(t) = p.window_title.as_deref() {
            let sel = p.app.as_deref().unwrap_or_default();
            if let Ok(ws) = app_windows(sel)
                && let Some(w) = ws.iter().find(|w| w.title.to_lowercase().contains(&t.to_lowercase()))
            {
                return Ok(json!({ "matched": "window", "windows": [window_json(w, 0)] }));
            }
        } else if let Ok((win, _)) = target(p)
            && let Ok(w) = walk(&win, MAX_NODES)
        {
            if let Some(t) = p.text.as_deref() {
                let lines = query_lines(&w.lines, t);
                if lines.iter().any(|l| l.to_lowercase().contains(&t.to_lowercase())) {
                    save(&win, &w, MAX_NODES);
                    return Ok(json!({ "matched": "text", "lines": lines }));
                }
            } else if let Some(t) = p.enabled.as_deref() {
                let tl = t.to_lowercase();
                let hits: Vec<&Node> = w.nodes.iter().filter(|n| render_line(&n.rec).to_lowercase().contains(&tl)).collect();
                if !hits.is_empty() && hits.iter().all(|n| !n.rec.disabled) {
                    save(&win, &w, MAX_NODES);
                    return Ok(json!({ "matched": "enabled", "lines": hits.iter().map(|n| render_line(&n.rec)).collect::<Vec<_>>() }));
                }
            } else {
                return Err(Error::new("invalid_argument", "wait needs --text, --enabled or --window-title"));
            }
        }
        if start.elapsed() >= timeout {
            return Err(Error::new("wait_timeout", format!("not seen within {} ms", timeout.as_millis())));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

pub fn run(command: &str, p: &Params) -> Result<Value> {
    let _com = Com::init();
    match command {
        "list-apps" => Ok(list_apps()),
        "list-windows" => {
            let sel = p.app.as_deref().ok_or_else(|| Error::new("invalid_argument", "--app is required"))?;
            let wins = app_windows(sel)?;
            Ok(json!({ "app": app_json(&wins[0]), "windows": wins.iter().enumerate().map(|(i, w)| window_json(w, i)).collect::<Vec<_>>() }))
        }
        "get-app-state" => get_app_state(p),
        "click" if p.element_index.is_none() => {
            let (win, wi) = target(p)?;
            let (x, y) = p.x.zip(p.y).ok_or_else(|| Error::new("invalid_argument", "click needs --element-index or --x and --y"))?;
            let was_front = foreground(&win);
            need_front(&win, p, "a coordinate click")?;
            click_at(x, y)?;
            after(&win, wi, p, was_front)
        }
        "click" | "set-value" | "scroll" | "perform-secondary-action" => element_action(p, command),
        "type-text" if p.element_index.is_some() => element_action(p, command),
        "type-text" => {
            let (win, wi) = target(p)?;
            let t = p.text.clone().ok_or_else(|| Error::new("invalid_argument", "--text is required"))?;
            let was_front = foreground(&win);
            need_front(&win, p, "typing without --element-index")?;
            type_unicode(&t)?;
            after(&win, wi, p, was_front)
        }
        "press-key" | "hotkey" => {
            let spec = super::check_key(p.key.as_deref().ok_or_else(|| Error::new("invalid_argument", "--key is required"))?, p.allow_system_shortcut)?;
            let (win, wi) = target(p)?;
            let was_front = foreground(&win);
            need_front(&win, p, "a key press")?;
            press(&spec)?;
            after(&win, wi, p, was_front)
        }
        "wait" => wait(p),
        other => Err(Error::new("unknown_command", format!("unknown `cosmo computer {other}`"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::core::w;

    #[test]
    fn keys_map_to_virtual_keys() {
        assert_eq!(vk_of("return"), Some(VK_RETURN));
        assert_eq!(vk_of("f4"), Some(VK_F4));
        assert_eq!(vk_of("a"), Some(VIRTUAL_KEY(b'A' as u16)));
        assert_eq!(vk_of("7"), Some(VIRTUAL_KEY(b'7' as u16)));
        assert_eq!(vk_of("f30"), None);
        assert_eq!(vk_of("ü"), None);
    }

    /// Against a window this test makes (never the user's apps): its tree
    /// lists the edit box, `set-value` writes it through UI Automation, a
    /// stale index is refused.
    #[test]
    fn reads_and_sets_a_window_of_its_own() {
        let (tx, rx) = std::sync::mpsc::channel::<(isize, isize)>();
        let ui = std::thread::spawn(move || unsafe {
            let inst = GetModuleHandleW(None).unwrap();
            let top = CreateWindowExW(WINDOW_EX_STYLE(0), w!("STATIC"), w!("Cosmo computer-use test"), WS_OVERLAPPEDWINDOW, 0, 0, 360, 200, None, None, Some(inst.into()), None).unwrap();
            let edit = CreateWindowExW(WINDOW_EX_STYLE(0), w!("EDIT"), w!(""), WS_CHILD | WS_VISIBLE | WINDOW_STYLE(0x80), 10, 10, 300, 24, Some(top), None, Some(inst.into()), None).unwrap();
            let _ = ShowWindow(top, SW_SHOWNOACTIVATE);
            tx.send((top.0 as isize, edit.0 as isize)).unwrap();
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
        let (top, edit) = rx.recv().unwrap();
        let _com = Com::init();
        let win = Win { hwnd: top, pid: std::process::id(), title: "Cosmo computer-use test".into(), path: String::new(), rect: RECT::default() };
        let w = walk(&win, MAX_NODES).unwrap();
        save(&win, &w, MAX_NODES);
        let e = w.nodes.iter().find(|n| n.rec.role.to_lowercase().contains("edit")).map(|n| n.rec.index).unwrap_or_else(|| panic!("no edit in {:?}", w.lines));
        let p = Params { app: Some(format!("pid:{}", std::process::id())), window_id: Some(top as i64), element_index: Some(e), value: Some("hello".into()), ..Default::default() };
        // `target` looks the window up among top-level windows of this pid.
        let (found, _) = target(&p).unwrap();
        assert_eq!(found.hwnd, top);
        let r = element_action(&p, "set-value").unwrap();
        assert_eq!(r["action"]["ok"], json!(true));
        let mut buf = [0u16; 64];
        let n = unsafe { GetWindowTextW(hwnd(edit), &mut buf) };
        assert_eq!(String::from_utf16_lossy(&buf[..n as usize]), "hello");
        // An index that now means something else is refused.
        let mut s = load_saved(&win).unwrap();
        s.elements.iter_mut().for_each(|x| x.2 = "other".into());
        let _ = crate::store::write_json(&saved_path(&win), &s);
        assert_eq!(element_action(&p, "set-value").unwrap_err().code, "stale_element");
        let _ = std::fs::remove_file(saved_path(&win));
        unsafe {
            let thread = GetWindowThreadProcessId(hwnd(top), None);
            let _ = PostMessageW(Some(hwnd(top)), WM_CLOSE, Default::default(), Default::default());
            let _ = PostThreadMessageW(thread, WM_QUIT, Default::default(), Default::default());
        }
        let _ = ui.join();
    }
}
