//! `cosmo emulator`: mobile emulator. A worktree attaches
//! one Android emulator or device (over `adb`) or, on macOS, an iOS
//! Simulator (`xcrun simctl`); agents then tap at normalized coordinates
//! (0–1 of the screen), swipe, send gestures, type, press hardware keys,
//! rotate, take screenshots and shut the emulator down. The app shows the
//! attached device's screen in its emulator pane.
//!
//! Nothing is installed: without `adb` (on PATH, or `ANDROID_HOME` /
//! `ANDROID_SDK_ROOT` platform-tools) Android answers `adb_unavailable`;
//! iOS needs macOS with Xcode. An iOS Simulator takes no synthetic taps or
//! typing from `simctl` (that needs a helper of its own), so those answer
//! `unsupported_on_ios`.

use crate::config::AppConfig;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

pub use crate::computer::{Error, Result};

fn e(code: &str, msg: impl Into<String>) -> Error {
    Error::new(code, msg)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Android,
    Ios,
}

/// A device either backend reports.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Device {
    /// adb serial or simulator UDID.
    pub id: String,
    pub name: String,
    pub platform: Platform,
    /// `device`, `offline`, `unauthorized`, `Booted`…
    pub state: String,
    pub emulator: bool,
}

// ---- adb / simctl ----------------------------------------------------------------

/// The `adb` to use, if there is one.
pub fn adb() -> Option<PathBuf> {
    let exe = if cfg!(windows) { "adb.exe" } else { "adb" };
    for var in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Some(home) = std::env::var_os(var) {
            let p = Path::new(&home).join("platform-tools").join(exe);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

/// How long one adb or simctl call may take: an offline device or a wedged
/// adb server must not hold an agent's command, or the emulator pane, for good.
const LIMIT: Duration = Duration::from_secs(10);

/// Whether `xcrun simctl` works, asked once: the emulator pane and every
/// command that finds no device ask again, and on a Mac without the
/// developer tools each `xcrun` call is slow (and may offer to install them).
fn simctl_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| cfg!(target_os = "macos") && simctl(&["help"], LIMIT).is_ok())
}

fn simctl(args: &[&str], limit: Duration) -> Result<String> {
    let all: Vec<&str> = std::iter::once("simctl").chain(args.iter().copied()).collect();
    crate::process::run_limited("xcrun", &all, &std::env::temp_dir(), &[], limit).map_err(|x| e("simctl_failed", x.to_string()))
}

/// Run `program` within `limit`; its stdout as bytes (a screenshot is a
/// PNG). Not [`crate::process::run_limited`]: that ends the program's whole
/// process tree, and the adb server an `adb` call starts on first use joins
/// that tree on Windows (its job object); ending it would drop every
/// device. Only the program itself is killed at the limit here.
fn run_bounded(program: &str, args: &[&str], limit: Duration) -> std::result::Result<Vec<u8>, String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::sync::mpsc::{Receiver, channel};
    fn drain(pipe: Option<impl Read + Send + 'static>) -> Receiver<Vec<u8>> {
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            let _ = tx.send(buf);
        });
        rx
    }
    let mut child = crate::process::command(program)
        .args(args)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|x| format!("could not start {program}: {x}"))?;
    let (out, err) = (drain(child.stdout.take()), drain(child.stderr.take()));
    // A caller's duration (a swipe's) cannot push the deadline out of range.
    let deadline = Instant::now() + limit.min(Duration::from_secs(3600));
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("timed out after {} s", limit.as_secs()));
            }
            Err(x) => return Err(x.to_string()),
        }
    };
    // A helper it left running could hold the pipes open: what was written
    // by the deadline is the answer.
    let rest = || deadline.saturating_duration_since(Instant::now()).max(Duration::from_millis(500));
    if !status.success() {
        return Err(String::from_utf8_lossy(&err.recv_timeout(rest()).unwrap_or_default()).trim().to_string());
    }
    Ok(out.recv_timeout(rest()).unwrap_or_default())
}

fn adb_bytes(serial: Option<&str>, args: &[&str], limit: Duration) -> Result<Vec<u8>> {
    let adb = adb().ok_or_else(|| e("adb_unavailable", "adb was not found (install Android platform-tools, or set ANDROID_HOME); Cosmo does not install it"))?;
    let mut all: Vec<&str> = vec![];
    if let Some(s) = serial {
        all.extend(["-s", s]);
    }
    all.extend_from_slice(args);
    run_bounded(&adb.to_string_lossy(), &all, limit).map_err(|x| e("adb_failed", x))
}

/// An adb call that may take `limit` (a long swipe, much text).
fn run_adb_for(serial: Option<&str>, args: &[&str], limit: Duration) -> Result<String> {
    adb_bytes(serial, args, limit).map(|out| String::from_utf8_lossy(&out).into_owned())
}

fn run_adb(serial: Option<&str>, args: &[&str]) -> Result<String> {
    run_adb_for(serial, args, LIMIT)
}

/// `adb devices -l` → devices.
pub fn parse_adb_devices(text: &str) -> Vec<Device> {
    text.lines()
        .skip_while(|l| !l.starts_with("List of devices"))
        .skip(1)
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let id = it.next()?.to_string();
            let state = it.next()?.to_string();
            let fields: BTreeMap<&str, &str> = it.filter_map(|kv| kv.split_once(':')).collect();
            let name = fields.get("model").map(|m| m.replace('_', " ")).unwrap_or_else(|| id.clone());
            Some(Device { emulator: id.starts_with("emulator-"), id, name, platform: Platform::Android, state })
        })
        .collect()
}

#[derive(Deserialize)]
struct SimList {
    devices: BTreeMap<String, Vec<SimDevice>>,
}

#[derive(Deserialize)]
struct SimDevice {
    udid: String,
    name: String,
    state: String,
    #[serde(default, rename = "isAvailable")]
    is_available: bool,
}

/// `xcrun simctl list devices --json` → available iOS simulators.
pub fn parse_simctl(json: &str) -> Vec<Device> {
    let Ok(l) = serde_json::from_str::<SimList>(json) else { return vec![] };
    l.devices
        .into_iter()
        .filter(|(rt, _)| rt.contains("iOS"))
        .flat_map(|(_, v)| v)
        .filter(|d| d.is_available)
        .map(|d| Device { id: d.udid, name: d.name, platform: Platform::Ios, state: d.state, emulator: true })
        .collect()
}

/// Every device either backend sees (empty for a missing backend).
pub fn devices() -> Vec<Device> {
    let mut v = run_adb(None, &["devices", "-l"]).map(|t| parse_adb_devices(&t)).unwrap_or_default();
    if simctl_available()
        && let Ok(t) = simctl(&["list", "devices", "--json"], LIMIT)
    {
        v.extend(parse_simctl(&t));
    }
    v
}

// ---- attachment (per worktree) ---------------------------------------------------

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Attached {
    by_worktree: BTreeMap<String, Device>,
}

fn attached_file() -> PathBuf {
    AppConfig::dir().join("emulator").join("attached.json")
}

fn wt_key(worktree: &str) -> String {
    crate::worktree_meta::key(Path::new(worktree))
}

/// The device attached to a worktree.
pub fn attached(worktree: &str) -> Option<Device> {
    crate::store::read_json::<Attached>(&attached_file()).by_worktree.get(&wt_key(worktree)).cloned()
}

/// Every attachment (the app's pane lists them).
pub fn all_attached() -> Vec<(String, Device)> {
    crate::store::read_json::<Attached>(&attached_file()).by_worktree.into_iter().collect()
}

fn set_attached(worktree: &str, d: Option<Device>) -> Result<()> {
    crate::store::update_json(&attached_file(), |a: &mut Attached| match d {
        Some(d) => {
            a.by_worktree.insert(wt_key(worktree), d);
        }
        None => {
            a.by_worktree.remove(&wt_key(worktree));
        }
    })
    .map_err(|x| e("failed", x.to_string()))
}

// ---- input -----------------------------------------------------------------------

/// Text for `adb shell input text`: spaces as `%s`, shell characters escaped.
pub fn adb_text(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        match c {
            ' ' => out.push_str("%s"),
            '\\' | '"' | '\'' | '`' | '$' | '&' | '|' | ';' | '<' | '>' | '(' | ')' | '*' | '?' | '~' | '#' | '!' | '[' | ']' | '{' | '}' | '%' => {
                out.push('\\');
                out.push(c);
            }
            '\n' | '\r' => {}
            c => out.push(c),
        }
    }
    out
}

/// A normalized coordinate (0–1) on a `size` pixel axis.
pub fn to_px(v: f64, size: u32) -> Result<u32> {
    if !(0.0..=1.0).contains(&v) || v.is_nan() {
        return Err(e("invalid_argument", format!("{v} is outside 0–1 (coordinates are fractions of the screen)")));
    }
    Ok(((v * size as f64).round() as u32).min(size.saturating_sub(1)))
}

/// `adb shell wm size` → (width, height), the override if set.
pub fn parse_wm_size(text: &str) -> Option<(u32, u32)> {
    let line = text.lines().find(|l| l.starts_with("Override size:")).or_else(|| text.lines().find(|l| l.starts_with("Physical size:")))?;
    let (w, h) = line.split(':').nth(1)?.trim().split_once('x')?;
    Some((w.trim().parse().ok()?, h.trim().parse().ok()?))
}

/// Hardware keys by the names → Android key codes.
pub fn keycode(name: &str) -> Option<u32> {
    Some(match name.to_lowercase().as_str() {
        "home" => 3,
        "back" => 4,
        "call" => 5,
        "volume_up" | "volumeup" => 24,
        "volume_down" | "volumedown" => 25,
        "power" => 26,
        "camera" => 27,
        "enter" | "return" => 66,
        "delete" | "backspace" | "del" => 67,
        "tab" => 61,
        "menu" => 82,
        "app_switch" | "recents" => 187,
        "escape" | "esc" => 111,
        _ => return None,
    })
}

/// A gesture point (`begin` / `move` / `end`, normalized).
#[derive(Clone, Debug, Deserialize)]
pub struct GesturePoint {
    #[serde(rename = "type")]
    pub kind: String,
    pub x: f64,
    pub y: f64,
}

/// One straight swipe: from, to (normalized), milliseconds.
pub type Swipe = ((f64, f64), (f64, f64), u32);

/// A gesture as straight swipes between its points (`adb shell input
/// swipe` has no multi-point drag), splitting `duration` between them.
pub fn gesture_swipes(points: &[GesturePoint], duration_ms: u32) -> Result<Vec<Swipe>> {
    if points.len() < 2 || points.first().is_none_or(|p| p.kind != "begin") || points.last().is_none_or(|p| p.kind != "end") {
        return Err(e("invalid_argument", "a gesture starts with `begin`, ends with `end`"));
    }
    let n = points.len() as u32 - 1;
    Ok(points.windows(2).map(|w| ((w[0].x, w[0].y), (w[1].x, w[1].y), (duration_ms / n).max(10))).collect())
}

/// Rotation names → Android `user_rotation`.
pub fn rotation(name: &str) -> Option<u32> {
    Some(match name {
        "portrait" => 0,
        "landscape_left" | "landscape" => 1,
        "portrait_upside_down" => 2,
        "landscape_right" => 3,
        _ => return None,
    })
}

// ---- commands --------------------------------------------------------------------

fn param<'a>(p: &'a Value, k: &str) -> Option<&'a str> {
    p.get(k).and_then(Value::as_str)
}

fn num(p: &Value, k: &str) -> Result<f64> {
    p.get(k).and_then(|v| v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))).ok_or_else(|| e("invalid_argument", format!("--{k} (a number 0–1) is required")))
}

/// The device a command is for: `--device` (id or name), else the
/// worktree's attached one, else the only device there is.
fn target(p: &Value) -> Result<Device> {
    let all = || devices();
    if let Some(want) = param(p, "device") {
        let list = all();
        return list.iter().find(|d| d.id == want).or_else(|| list.iter().find(|d| d.name.eq_ignore_ascii_case(want))).cloned().ok_or_else(|| e("device_not_found", format!("no device `{want}` (see cosmo emulator list)")));
    }
    if let Some(d) = param(p, "worktree").and_then(attached) {
        return Ok(d);
    }
    let list: Vec<Device> = all().into_iter().filter(|d| d.state == "device" || d.state == "Booted").collect();
    match list.len() {
        1 => Ok(list[0].clone()),
        0 => Err(e("no_device", if adb().is_none() && !simctl_available() { "adb was not found and there is no iOS Simulator; nothing to attach" } else { "no running emulator or device; start one, then cosmo emulator attach" })),
        _ => Err(e("ambiguous_device", "several devices are running; cosmo emulator attach <id> first, or pass --device")),
    }
}

fn android_size(d: &Device) -> Result<(u32, u32)> {
    let t = run_adb(Some(&d.id), &["shell", "wm", "size"])?;
    parse_wm_size(&t).ok_or_else(|| e("adb_failed", format!("unexpected `wm size`: {}", t.trim())))
}

fn ios_only_list(d: &Device, what: &str) -> Result<Value> {
    Err(e("unsupported_on_ios", format!("{what} is not possible on an iOS Simulator through simctl ({}); use an Android emulator", d.name)))
}

/// Save the screen of `d` as PNG; returns the path.
pub fn screenshot(d: &Device) -> Result<PathBuf> {
    let dir = AppConfig::dir().join("emulator").join("shots");
    std::fs::create_dir_all(&dir).map_err(|x| e("failed", x.to_string()))?;
    let path = dir.join(format!("{}.png", crate::model::slug(&d.id)));
    match d.platform {
        Platform::Android => {
            let png = adb_bytes(Some(&d.id), &["exec-out", "screencap", "-p"], LIMIT)?;
            if !png.starts_with(b"\x89PNG") {
                return Err(e("adb_failed", "screencap returned no PNG"));
            }
            std::fs::write(&path, png).map_err(|x| e("failed", x.to_string()))?;
        }
        Platform::Ios => {
            let p = path.to_string_lossy().to_string();
            simctl(&["io", &d.id, "screenshot", &p], LIMIT)?;
        }
    }
    Ok(path)
}

/// Run one command. Blocking (adb / simctl).
pub fn execute(command: &str, p: &Value) -> Result<Value> {
    let worktree = param(p, "worktree").unwrap_or_default().to_string();
    match command {
        "list" => {
            let mine = attached(&worktree);
            let list: Vec<Value> = devices().into_iter().map(|d| json!({ "id": d.id, "name": d.name, "platform": d.platform, "state": d.state, "emulator": d.emulator, "attached": mine.as_ref().is_some_and(|m| m.id == d.id) })).collect();
            Ok(json!({ "devices": list, "adb": adb().map(|a| a.display().to_string()), "simctl": simctl_available() }))
        }
        "attach" => {
            let d = target(p)?;
            if worktree.is_empty() {
                return Err(e("invalid_argument", "no worktree to attach to"));
            }
            set_attached(&worktree, Some(d.clone()))?;
            Ok(json!({ "attached": d, "worktree": worktree }))
        }
        "detach" => {
            set_attached(&worktree, None)?;
            Ok(json!({}))
        }
        "screenshot" => {
            let d = target(p)?;
            Ok(json!({ "path": screenshot(&d)?, "device": d.id }))
        }
        "tap" | "swipe" | "gesture" | "type" | "key" | "rotate" => {
            let d = target(p)?;
            if d.platform == Platform::Ios {
                return ios_only_list(&d, command);
            }
            let s = Some(d.id.as_str());
            match command {
                "tap" => {
                    let (w, h) = android_size(&d)?;
                    let (x, y) = (to_px(num(p, "x")?, w)?, to_px(num(p, "y")?, h)?);
                    run_adb(s, &["shell", "input", "tap", &x.to_string(), &y.to_string()])?;
                    Ok(json!({ "x": x, "y": y }))
                }
                "swipe" => {
                    let (w, h) = android_size(&d)?;
                    let pts = [to_px(num(p, "x1")?, w)?, to_px(num(p, "y1")?, h)?, to_px(num(p, "x2")?, w)?, to_px(num(p, "y2")?, h)?];
                    let ms = p.get("duration").and_then(Value::as_u64).unwrap_or(300);
                    let a: Vec<String> = pts.iter().map(u32::to_string).collect();
                    run_adb_for(s, &["shell", "input", "swipe", &a[0], &a[1], &a[2], &a[3], &ms.to_string()], LIMIT + Duration::from_millis(ms))?;
                    Ok(json!({}))
                }
                "gesture" => {
                    let raw = param(p, "points").ok_or_else(|| e("invalid_argument", "gesture needs its points as JSON"))?;
                    let pts: Vec<GesturePoint> = serde_json::from_str(raw).map_err(|x| e("invalid_argument", x.to_string()))?;
                    let (w, h) = android_size(&d)?;
                    let ms = p.get("duration").and_then(Value::as_u64).unwrap_or(400) as u32;
                    for ((x1, y1), (x2, y2), t) in gesture_swipes(&pts, ms)? {
                        let a = [to_px(x1, w)?, to_px(y1, h)?, to_px(x2, w)?, to_px(y2, h)?].map(|v| v.to_string());
                        run_adb_for(s, &["shell", "input", "swipe", &a[0], &a[1], &a[2], &a[3], &t.to_string()], LIMIT + Duration::from_millis(u64::from(t)))?;
                    }
                    Ok(json!({}))
                }
                "type" => {
                    let t = param(p, "text").ok_or_else(|| e("invalid_argument", "text is required"))?;
                    // `input text` types key by key: long text takes a while.
                    run_adb_for(s, &["shell", "input", "text", &adb_text(t)], LIMIT + Duration::from_millis(20 * t.len() as u64))?;
                    Ok(json!({}))
                }
                "key" => {
                    let k = param(p, "key").ok_or_else(|| e("invalid_argument", "key is required"))?;
                    let code = keycode(k).ok_or_else(|| e("invalid_argument", format!("unknown key `{k}`: home, back, enter, delete, tab, menu, power, volume_up, volume_down, app_switch, escape")))?;
                    run_adb(s, &["shell", "input", "keyevent", &code.to_string()])?;
                    Ok(json!({ "keycode": code }))
                }
                _ => {
                    let r = param(p, "orientation").ok_or_else(|| e("invalid_argument", "orientation is required"))?;
                    let n = rotation(r).ok_or_else(|| e("invalid_argument", format!("`{r}`: portrait, landscape_left, landscape_right or portrait_upside_down")))?;
                    run_adb(s, &["shell", "settings", "put", "system", "accelerometer_rotation", "0"])?;
                    run_adb(s, &["shell", "settings", "put", "system", "user_rotation", &n.to_string()])?;
                    Ok(json!({ "orientation": r }))
                }
            }
        }
        "kill" => {
            let d = target(p)?;
            match d.platform {
                Platform::Android if d.emulator => {
                    run_adb(Some(&d.id), &["emu", "kill"])?;
                }
                Platform::Android => return Err(e("invalid_argument", format!("{} is a real device; only emulators are shut down", d.name))),
                Platform::Ios => {
                    // Shutting a simulator down waits for it to stop.
                    simctl(&["shutdown", &d.id], LIMIT * 3)?;
                }
            }
            let _ = set_attached(&worktree, None);
            Ok(json!({ "killed": d.id }))
        }
        other => Err(e("unknown_command", format!("unknown `cosmo emulator {other}`"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adb_output_parses() {
        let t = "* daemon started successfully\nList of devices attached\nemulator-5554          device product:sdk_gphone64 model:sdk_gphone64_x86_64 device:emu64x transport_id:1\nR58M123   unauthorized usb:1-1 transport_id:2\n\n";
        let d = parse_adb_devices(t);
        assert_eq!(d.len(), 2);
        assert_eq!((d[0].id.as_str(), d[0].name.as_str(), d[0].emulator, d[0].state.as_str()), ("emulator-5554", "sdk gphone64 x86 64", true, "device"));
        assert_eq!((d[1].name.as_str(), d[1].emulator, d[1].state.as_str()), ("R58M123", false, "unauthorized"));
        assert_eq!(parse_wm_size("Physical size: 1080x2400\n"), Some((1080, 2400)));
        assert_eq!(parse_wm_size("Physical size: 1080x2400\nOverride size: 720x1600\n"), Some((720, 1600)));
        assert_eq!(parse_wm_size("nope"), None);
        let sims = r#"{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-17-0":[{"udid":"A","name":"iPhone 15","state":"Booted","isAvailable":true},{"udid":"B","name":"Old","state":"Shutdown","isAvailable":false}],"com.apple.CoreSimulator.SimRuntime.watchOS-10-0":[{"udid":"C","name":"Watch","state":"Shutdown","isAvailable":true}]}}"#;
        let s = parse_simctl(sims);
        assert_eq!(s.len(), 1);
        assert_eq!((s[0].id.as_str(), s[0].platform), ("A", Platform::Ios));
    }

    #[test]
    fn input_is_converted() {
        assert_eq!(adb_text("hi there & $x"), "hi%sthere%s\\&%s\\$x");
        assert_eq!(adb_text("50%"), "50\\%");
        assert_eq!(to_px(0.5, 1080).unwrap(), 540);
        assert_eq!(to_px(1.0, 1080).unwrap(), 1079);
        assert!(to_px(1.5, 100).is_err() && to_px(-0.1, 100).is_err() && to_px(f64::NAN, 100).is_err());
        assert_eq!(keycode("Home"), Some(3));
        assert_eq!(keycode("nope"), None);
        assert_eq!(rotation("landscape_right"), Some(3));
        let pts: Vec<GesturePoint> = serde_json::from_str(r#"[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.4},{"type":"end","x":0.5,"y":0.2}]"#).unwrap();
        let sw = gesture_swipes(&pts, 400).unwrap();
        assert_eq!(sw, vec![((0.5, 0.8), (0.5, 0.4), 200), ((0.5, 0.4), (0.5, 0.2), 200)]);
        assert!(gesture_swipes(&pts[..1], 400).is_err());
        assert_eq!(execute("nope", &json!({})).unwrap_err().code, "unknown_command");
    }

    #[test]
    fn attachments_are_per_worktree() {
        let wt = std::env::temp_dir().join(crate::model::new_id("emu-wt"));
        let w = wt.to_string_lossy().to_string();
        assert!(attached(&w).is_none());
        let d = Device { id: "emulator-5554".into(), name: "Pixel".into(), platform: Platform::Android, state: "device".into(), emulator: true };
        set_attached(&w, Some(d.clone())).unwrap();
        assert_eq!(attached(&w), Some(d));
        assert!(all_attached().iter().any(|(k, _)| *k == wt_key(&w)));
        set_attached(&w, None).unwrap();
        assert!(attached(&w).is_none());
    }
}
