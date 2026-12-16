//! UI design canvas (optional): screens generated as single, self-contained
//! HTML files in `.cosmo/ui/`, runnable in any browser, like an artifact.
//! Thumbnails come from a headless Chrome/Edge when one is installed.

use crate::model::{now, slug};
use crate::store::{Store, write_atomic};
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// What a screen is designed for. `Desktop` is a desktop application's
/// window; `Web` a site or web app in a browser (drawn in a browser frame).
/// Screens written before `Web` existed have no other meaning for
/// `desktop`, so it stays the default when a file names none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Device {
    Web,
    #[default]
    Desktop,
    Tablet,
    Mobile,
}

impl Device {
    pub const ALL: [Device; 4] = [Device::Web, Device::Desktop, Device::Tablet, Device::Mobile];
    pub fn key(self) -> &'static str {
        match self {
            Device::Web => "screens.web",
            Device::Desktop => "screens.desktop",
            Device::Tablet => "screens.tablet",
            Device::Mobile => "screens.mobile",
        }
    }
    /// The id in `screens.json` (`web`, `desktop`, …).
    pub fn id(self) -> &'static str {
        match self {
            Device::Web => "web",
            Device::Desktop => "desktop",
            Device::Tablet => "tablet",
            Device::Mobile => "mobile",
        }
    }
    pub fn from_id(id: &str) -> Option<Device> {
        Device::ALL.into_iter().find(|d| d.id() == id)
    }
    /// The viewport the page is designed at (a web page's is the browser's
    /// content area, under its address bar).
    pub fn size(self) -> (u32, u32) {
        match self {
            Device::Web => (1440, 900),
            Device::Desktop => (1280, 800),
            Device::Tablet => (834, 1112),
            Device::Mobile => (390, 844),
        }
    }
    /// What the designer is told about the target, beyond its size.
    fn brief(self) -> &'static str {
        match self {
            Device::Web => "a web page or web app shown in a browser (no browser chrome in the page itself). Responsive: \
designed at 1440 px wide, it must still work down to 375 px (Tailwind `sm:`/`md:`/`lg:` classes); web conventions \
(top navigation or sidebar, links, URLs per screen)",
            Device::Desktop => "a desktop application's window (native-app conventions: toolbar or sidebar, dense controls, \
keyboard shortcuts shown in menus and tooltips; no marketing layout, no browser look)",
            Device::Tablet => "a tablet app (touch: 44×44 px targets, no hover-only affordances, safe areas)",
            Device::Mobile => "a phone app (touch: 44×44 px targets, thumb-reachable primary actions, safe areas, \
platform navigation such as a tab bar or a back button)",
        }
    }
}

/// The device new screens start with: what the workspace's manifest says
/// the product is (its presets: `web` → Web, `mobile` → Mobile, `desktop`
/// → Desktop; the first that names a platform wins), else Web.
pub fn default_device(store: &Store) -> Device {
    let m = crate::manifest::load(store);
    let presets = m.presets.iter().chain(m.projects.iter().flat_map(|p| p.presets.iter()));
    // By the preset's id, so platforms added to the manifest later count too.
    presets
        .filter_map(|p| serde_json::to_value(p).ok().and_then(|v| v.as_str().map(str::to_string)))
        .find_map(|id| device_for_preset(&id))
        .unwrap_or(Device::Web)
}

fn device_for_preset(id: &str) -> Option<Device> {
    if id.contains("mobile") || id == "ios" || id == "android" {
        Some(Device::Mobile)
    } else if id.contains("web") {
        Some(Device::Web)
    } else if id.contains("desktop") {
        Some(Device::Desktop)
    } else {
        None
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Screen {
    pub name: String,
    pub title: String,
    pub prompt: String,
    pub device: Device,
    pub updated: i64,
    /// Where the screen sits on the canvas (its top left); placed next to
    /// the others when missing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f32>,
}

/// A screen name is a slug (`[a-z0-9-]`, as [`slug`] makes it): names come
/// from `screens.json`, which arrives with the repository, and become file
/// paths, so anything else is not a screen.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 120 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn dir(store: &Store) -> PathBuf {
    store.path("ui")
}

pub fn html_path(store: &Store, name: &str) -> PathBuf {
    dir(store).join(format!("{name}.html"))
}

/// Thumbnail file; the timestamp in the name busts image caches.
pub fn thumb_path(store: &Store, s: &Screen) -> PathBuf {
    dir(store).join(".thumbs").join(format!("{}-{}.png", s.name, s.updated))
}

const INDEX: &str = "ui/screens.json";

/// The screens, for display (a damaged index reads as none; see
/// [`crate::store::read_json`]).
pub fn list(store: &Store) -> Vec<Screen> {
    let mut v: Vec<Screen> = store.read_json(INDEX);
    v.retain(|s| valid_name(&s.name) && html_path(store, &s.name).exists());
    v.sort_by_key(|s| std::cmp::Reverse(s.updated));
    v
}

/// A screen as an agent reads it in a list: its file, title and target.
fn file_line(s: &Screen) -> String {
    let (w, h) = s.device.size();
    format!("- `.cosmo/ui/{}.html` — {} ({}, {w}×{h})", s.name, s.title, s.device.id())
}

/// Words that say a task is about user interface (a word starting with one
/// of these; `ui` and `ux` only as whole words).
const UI_WORDS: &[&str] = &[
    "screen", "page", "view", "form", "button", "frontend", "front-end", "layout", "component", "style", "css", "tailwind", "design",
    "dialog", "modal", "navigation", "menu", "dashboard", "html", "react", "vue", "svelte", "angular", "swiftui", "compose", "flutter",
    "widget", "ekran", "sayfa", "arayüz", "tasarım", "görünüm", "buton", "düğme", "bileşen", "menü", "pencere",
];

fn about_ui(text: &str) -> bool {
    text.split(|c: char| !(c.is_alphanumeric() || c == '-')).any(|w| w == "ui" || w == "ux" || UI_WORDS.iter().any(|u| w.starts_with(u)))
}

/// What an agent's run prompt says about the designed screens: when its
/// task builds user interface, the screens are the specification and are
/// reproduced 1:1. The screens the task names (by file, `ui/<name>` or
/// title) come first. `None` when there are no screens, or the task
/// neither names one nor is about UI.
pub fn agent_brief(store: &Store, task_text: &str) -> Option<String> {
    let all = list(store);
    if all.is_empty() {
        return None;
    }
    let text = task_text.to_lowercase();
    let named = |s: &Screen| {
        let title = s.title.trim().to_lowercase();
        text.contains(&format!("{}.html", s.name)) || text.contains(&format!("ui/{}", s.name)) || (title.chars().count() >= 4 && text.contains(&title))
    };
    let (mine, others): (Vec<&Screen>, Vec<&Screen>) = all.iter().partition(|s| named(s));
    if mine.is_empty() && !about_ui(&text) {
        return None;
    }
    let mut p = String::from(
        "## UI screens: the approved design\n\
The product's screens are designed as runnable HTML files in `.cosmo/ui/` (index: `.cosmo/ui/screens.json`; open a file \
to read it, or open it in a browser to see it). When this task builds or changes user interface, the screen is the \
specification: reproduce it 1:1 in the project's own stack — the same layout and structure, spacing and sizes, colours \
and design tokens (the Tailwind config at the top of the file), typography, icons, copy and labels, states, interactions \
and the links between screens. Do not restyle, simplify or \"improve\" it. Where it cannot be followed (a requirement \
or the platform says otherwise), ask with `cosmo ask` before deviating. Before `cosmo done`, compare the result with the \
screen side by side and fix every difference.\n",
    );
    if !mine.is_empty() {
        p.push_str("\nScreens this task implements:\n");
        for s in &mine {
            p.push_str(&file_line(s));
            p.push('\n');
        }
    }
    if !others.is_empty() {
        p.push_str(if mine.is_empty() { "\nScreens:\n" } else { "\nOther screens (for shared components and links):\n" });
        for s in others.iter().take(30) {
            p.push_str(&file_line(s));
            p.push('\n');
        }
    }
    Some(p)
}

/// What the task planner is told about the designed screens: a task that
/// builds UI names the screen files it implements, so the agent that runs
/// it reproduces them. Empty when there are none.
pub fn tasks_note(store: &Store) -> String {
    let all = list(store);
    if all.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = all.iter().take(40).map(file_line).collect();
    format!(
        "\n## Designed screens\nThese HTML screens are the approved UI. Every task that builds user interface names, in its \
detail, the screen files it implements (for example \"Implement `.cosmo/ui/login.html` 1:1: same layout, spacing, colours, \
copy and components\"), so the agent reproduces them exactly.\n{}\n",
        lines.join("\n")
    )
}

/// A screen name for a title: [`slug`] after the accents and Turkish
/// letters are spelled in ASCII (`Giriş` → `giris`, not `giri`).
pub fn name_for(title: &str) -> String {
    let ascii: String = title
        .chars()
        .map(|c| match c {
            'ç' | 'Ç' => 'c',
            'ğ' | 'Ğ' => 'g',
            'ı' | 'I' | 'İ' | 'î' | 'í' | 'ì' | 'ï' => 'i',
            'ö' | 'Ö' | 'ó' | 'ò' | 'ô' | 'õ' => 'o',
            'ş' | 'Ş' => 's',
            'ü' | 'Ü' | 'ú' | 'ù' | 'û' => 'u',
            'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'Â' | 'Ä' => 'a',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'ñ' => 'n',
            c => c,
        })
        .collect();
    let s = slug(&ascii);
    s.chars().take(80).collect::<String>().trim_end_matches('-').to_string()
}

/// `base`, or `base-2`, `base-3`… when a screen of that name exists (a new
/// screen never replaces another one).
pub fn unique_name(store: &Store, base: &str) -> String {
    let taken = |n: &str| html_path(store, n).exists();
    if !taken(base) {
        return base.to_string();
    }
    (2..).map(|n| format!("{base}-{n}")).find(|c| !taken(c)).unwrap_or_else(|| base.to_string())
}

/// The page's `<title>`, when it has a short one (the designer is asked
/// for the screen's name there).
pub fn html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title>")? + "<title>".len();
    let end = start + lower[start..].find("</title>")?;
    let t = html[start..end].split_whitespace().collect::<Vec<_>>().join(" ");
    let t = t.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&#39;", "'");
    (!t.is_empty() && t.chars().count() <= 80).then_some(t)
}

pub fn save(store: &Store, mut screen: Screen, html: &str) -> Result<Screen> {
    if screen.name.is_empty() {
        screen.name = name_for(&screen.title);
    }
    if !valid_name(&screen.name) {
        bail!("not a screen name: {}", screen.name);
    }
    screen.updated = now();
    write_atomic(&html_path(store, &screen.name), html.as_bytes())?;
    // Under the index's lock; an index that cannot be read is never replaced.
    store.update_json(INDEX, |all: &mut Vec<Screen>| {
        all.retain(|s| s.name != screen.name);
        all.push(screen.clone());
    })?;
    Ok(screen)
}

pub fn delete(store: &Store, name: &str) -> Result<()> {
    if !valid_name(name) {
        bail!("not a screen name: {name}");
    }
    let _ = fs::remove_file(html_path(store, name));
    store.update_json(INDEX, |all: &mut Vec<Screen>| all.retain(|s| s.name != name))
}

/// The one-shot prompt that designs a screen (`existing`: its current
/// HTML, to revise it). `others` are the workspace's other screens: links
/// to them make the screens a clickable prototype (Cosmo's full-screen
/// view follows `href="<name>.html"` and `data-screen="<name>"`).
pub fn prompt(description: &str, device: Device, context: &str, existing: Option<&str>, others: &[Screen]) -> String {
    let (w, h) = device.size();
    let task = match existing {
        Some(html) => format!("Revise this screen as requested. Keep everything else.\n\nRequest: {description}\n\nCurrent HTML:\n{html}"),
        None => format!("Design this screen: {description}"),
    };
    let links = if others.is_empty() {
        String::new()
    } else {
        let list: Vec<String> = others.iter().filter(|s| valid_name(&s.name)).take(40).map(|s| format!("  - `{}.html` — {} ({})", s.name, s.title, s.device.id())).collect();
        format!(
            "- The other screens of this product are below. Where this screen leads to one of them (navigation, a button \
that opens it, a form that submits to it), link it: `<a href=\"<name>.html\">` or `data-screen=\"<name>\"` on the \
clickable element. Reuse their design system (the same Tailwind config, colours, type, components) so they look like one product:\n{}\n",
            list.join("\n")
        )
    };
    format!(
        "{task}\n\nReturn ONE complete, self-contained HTML document (<!DOCTYPE html> … </html>), nothing else.\n\
- Target: {} — viewport {w}×{h} ({}).\n\
- `<title>` is the screen's short name (2–4 words, in the project's language).\n\
- Use Tailwind from https://cdn.tailwindcss.com; no other external files. Inline SVG for icons.\n\
- Realistic content from the project, working hover/focus states, simple interactions in plain JavaScript.\n\
- Everything clickable is a real `<a>` or `<button>` (or has `role=\"button\"`).\n\
- Clean, modern, accessible: real labels, good contrast, consistent spacing.\n{links}\n## Project context\n{context}\n",
        device.brief(),
        device.id()
    )
}

/// What an agent session is asked to design new screens (one per device)
/// when the request goes to it instead of a one-shot job.
pub fn agent_request_new(request: &str, devices: &[Device], others: &[Screen]) -> String {
    let targets: Vec<String> = devices
        .iter()
        .map(|d| {
            let (w, h) = d.size();
            format!("- `{}` ({w}×{h}): {}", d.id(), d.brief())
        })
        .collect();
    let existing: Vec<String> = others.iter().filter(|s| valid_name(&s.name)).take(40).map(file_line).collect();
    let existing = if existing.is_empty() { String::new() } else { format!("\n\nExisting screens (reuse their design system; link to them where this screen leads):\n{}", existing.join("\n")) };
    format!(
        "Design a new UI screen for this project (follow the `cosmo-ux` skill when it is available): {request}\n\n\
Make one screen per device:\n{}\n\n\
Each screen is one complete, self-contained HTML document at `.cosmo/ui/<name>.html` (`name`: kebab-case ASCII, unique; \
add the device to it when there are several), with Tailwind from https://cdn.tailwindcss.com and inline SVG icons, \
realistic content from the project, everything clickable a real `<a>` or `<button>`, and links to other screens as \
`<a href=\"<name>.html\">` or `data-screen=\"<name>\"`. Add each to `.cosmo/ui/screens.json` (a JSON array; keep the other \
entries): `{{\"name\", \"title\", \"prompt\": the request, \"device\", \"updated\": Unix seconds}}`. Cosmo shows them on its \
Screens canvas.{existing}",
        targets.join("\n")
    )
}

/// What an agent session is asked to change a screen.
pub fn agent_request_revise(screen: &Screen, request: &str) -> String {
    let (w, h) = screen.device.size();
    format!(
        "Change the UI screen `.cosmo/ui/{}.html` (\"{}\", {} {w}×{h}) as requested: {request}\n\n\
Edit that file in place and keep everything the request does not change (its design system, content and links). \
Then set its `updated` in `.cosmo/ui/screens.json` to the current Unix time (keep the other entries), so Cosmo shows the new version.",
        screen.name,
        screen.title,
        screen.device.id()
    )
}

/// Pull the HTML document out of a reply.
pub fn extract_html(reply: &str) -> Result<String> {
    let lower = reply.to_ascii_lowercase();
    let start = lower.find("<!doctype").or_else(|| lower.find("<html")).ok_or_else(|| anyhow!("no HTML document in the reply"))?;
    // The document's own end: a `</html>` before its start (in prose) is not it.
    let end = lower[start..].rfind("</html>").map(|i| start + i + "</html>".len()).unwrap_or(reply.len());
    Ok(reply[start..end].to_string())
}

/// A page showing every screen side by side, opened in the browser.
/// Move screens on the canvas: `(name, x, y)` each (under the index's lock,
/// one write).
pub fn set_positions(store: &Store, places: &[(String, f32, f32)]) -> Result<()> {
    if let Some((name, ..)) = places.iter().find(|(n, ..)| !valid_name(n)) {
        bail!("not a screen name: {name}");
    }
    store.update_json(INDEX, |all: &mut Vec<Screen>| {
        for (name, x, y) in places {
            if let Some(s) = all.iter_mut().find(|s| &s.name == name) {
                s.x = Some(*x);
                s.y = Some(*y);
            }
        }
    })
}

/// The canvas page: every screen live, at its device's size, on a canvas
/// that pans and zooms (`screens_canvas.html`). Screens load from the same
/// folder (`<name>.html`), so the page works served from `.cosmo/ui/` by the
/// app or opened as a file in a browser. `extra` is merged into the data
/// (theme colours, labels, the selection).
pub fn canvas_page(screens: &[Screen], extra: serde_json::Value) -> String {
    canvas_html(&canvas_data(screens, extra))
}

/// The canvas page showing `data` ([`canvas_data`]).
pub fn canvas_html(data: &serde_json::Value) -> String {
    // `</` cannot end the script it sits in.
    let json = data.to_string().replace("</", "<\\/");
    CANVAS.replace("/*COSMO_DATA*/null", &json)
}

/// What the canvas page shows (`cosmo.update(data)` in it): the screens
/// with their sizes and places, plus `extra`.
pub fn canvas_data(screens: &[Screen], extra: serde_json::Value) -> serde_json::Value {
    use crate::i18n::t;
    let mut data = serde_json::json!({
        "screens": screens.iter().filter(|s| valid_name(&s.name)).map(|s| {
            let (w, h) = s.device.size();
            serde_json::json!({
                "name": s.name, "title": s.title, "device": s.device, "deviceLabel": t(s.device.key()),
                "w": w, "h": h, "x": s.x, "y": s.y, "v": s.updated,
            })
        }).collect::<Vec<_>>(),
        // The full-screen view's viewport choice.
        "devices": Device::ALL.iter().map(|d| {
            let (w, h) = d.size();
            serde_json::json!({ "id": d.id(), "label": t(d.key()), "w": w, "h": h })
        }).collect::<Vec<_>>(),
        "labels": canvas_labels(),
    });
    if let (Some(d), serde_json::Value::Object(more)) = (data.as_object_mut(), extra) {
        d.extend(more);
    }
    data
}

/// The canvas page's words (also when it is opened in a browser).
fn canvas_labels() -> serde_json::Value {
    use crate::i18n::t;
    let keys = [
        ("hint", "screens.canvas_hint"),
        ("empty", "screens.empty"),
        ("zoomIn", "screens.zoom_in"),
        ("zoomOut", "screens.zoom_out"),
        ("fit", "screens.zoom_fit"),
        ("actual", "screens.zoom_actual"),
        ("fullscreen", "screens.fullscreen"),
        ("close", "screens.fullscreen_close"),
        ("hotspots", "screens.hotspots"),
        ("hotNav", "screens.hotspots_nav"),
        ("hotAction", "screens.hotspots_action"),
        ("back", "screens.back"),
        ("forward", "screens.forward"),
        ("reload", "screens.reload"),
        ("missing", "screens.missing_screen"),
        ("generating", "screens.generating"),
        ("revising", "screens.revising"),
    ];
    serde_json::Value::Object(keys.iter().map(|(k, key)| (k.to_string(), serde_json::Value::String(t(key)))).collect())
}

const CANVAS: &str = include_str!("screens_canvas.html");

/// Write the canvas page to `.cosmo/ui/canvas.html` to open in a browser.
pub fn write_canvas(store: &Store) -> Result<PathBuf> {
    let screens = list(store);
    if screens.is_empty() {
        bail!("no screens yet");
    }
    let path = dir(store).join("canvas.html");
    write_atomic(&path, canvas_page(&screens, serde_json::json!({})).as_bytes())?;
    Ok(path)
}

/// A file of `.cosmo/ui/` for the app's canvas: `canvas.html` is made from
/// `page`, a screen's `<name>.html` is read from the folder; anything else
/// (another path, a name that is not a screen) is `None`.
pub fn canvas_file(store: &Store, request_path: &str, page: impl FnOnce() -> String) -> Option<Vec<u8>> {
    let file = request_path.trim_start_matches('/').split(['?', '#']).next()?;
    if file == "canvas.html" {
        return Some(page().into_bytes());
    }
    let name = file.strip_suffix(".html")?;
    valid_name(name).then(|| fs::read(html_path(store, name)).ok())?
}

/// A Chromium-based browser that can take headless screenshots.
pub fn headless_browser() -> Option<PathBuf> {
    let candidates: &[&str] = if cfg!(windows) {
        &[
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ]
    } else if cfg!(target_os = "macos") {
        &[
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
    } else {
        &[]
    };
    candidates
        .iter()
        .map(PathBuf::from)
        .find(|p| p.exists())
        .or_else(|| ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"].iter().find_map(|b| crate::process::which(b)))
}

/// Render a thumbnail for a screen. Returns None when no browser is available.
pub fn render_thumb(store: &Store, s: &Screen) -> Option<PathBuf> {
    let browser = headless_browser()?;
    let out = thumb_path(store, s);
    let _ = fs::create_dir_all(out.parent()?);
    // Drop older thumbnails of this screen (not those of "home-page" when
    // this is "home").
    if let Ok(entries) = fs::read_dir(out.parent()?) {
        for e in entries.flatten() {
            if is_thumb_of(&e.file_name().to_string_lossy(), &s.name) && e.path() != out {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    let (w, h) = s.device.size();
    // Chromium keeps a window at least about 500 px wide, so a phone-sized
    // window lays the page out wider and the shot cuts its right side off.
    // A narrower device's page goes into an iframe of its exact size in a
    // wider window, and the shot is cropped back to the device.
    let page = html_path(store, &s.name);
    let frame = (w < MIN_WINDOW_W).then(|| out.with_extension("frame.html"));
    let (url, window_w) = match &frame {
        Some(f) => {
            fs::write(f, frame_html(&file_url(&page), w, h)).ok()?;
            (file_url(f), MIN_WINDOW_W)
        }
        None => (file_url(&page), w),
    };
    // A page that never settles, or a browser stuck on its first run, must
    // not hold the job (and its thread) for good: past the limit the
    // browser and everything it started are killed.
    let (size, shot) = (format!("--window-size={window_w},{h}"), format!("--screenshot={}", out.display()));
    let args = ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--virtual-time-budget=4000", size.as_str(), shot.as_str(), url.as_str()];
    let ok = crate::process::run_captured(&browser.to_string_lossy(), &args, out.parent()?, &[], None, THUMB_LIMIT).is_ok_and(|c| c.success);
    if let Some(f) = &frame {
        let _ = fs::remove_file(f);
        if ok {
            crop_to(&out, w, h);
        }
    }
    (ok && out.exists()).then_some(out)
}

/// How long a thumbnail's headless browser may take.
const THUMB_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Whether `file` is one of screen `name`'s thumbnails ([`thumb_path`]:
/// `<name>-<updated>.png`, or the frame page drawn beside it).
fn is_thumb_of(file: &str, name: &str) -> bool {
    let Some(rest) = file.strip_prefix(name).and_then(|r| r.strip_prefix('-')) else { return false };
    let stamp = rest.strip_suffix(".png").or_else(|| rest.strip_suffix(".frame.html")).unwrap_or("");
    let stamp = stamp.strip_prefix('-').unwrap_or(stamp);
    !stamp.is_empty() && stamp.bytes().all(|b| b.is_ascii_digit())
}

/// Narrower than this, a screen is drawn in an iframe (see [`render_thumb`]).
const MIN_WINDOW_W: u32 = 600;

/// A page that shows `url` in an iframe of exactly `w` × `h` at its top left.
fn frame_html(url: &str, w: u32, h: u32) -> String {
    format!(
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>html,body{{margin:0;background:#fff}}\
iframe{{display:block;border:0;width:{w}px;height:{h}px}}</style></head><body><iframe src=\"{url}\"></iframe></body></html>"
    )
}

/// Cut the shot down to the device's size (the window was wider).
fn crop_to(path: &Path, w: u32, h: u32) {
    #[cfg(feature = "terminal")]
    if let Ok(img) = image::open(path) {
        let _ = img.crop_imm(0, 0, w.min(img.width()), h.min(img.height())).save(path);
    }
    #[cfg(not(feature = "terminal"))]
    let _ = (path, w, h);
}

pub fn file_url(path: &Path) -> String {
    let p = path.to_string_lossy().replace('\\', "/");
    format!("file:///{}", p.trim_start_matches('/'))
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_screens_old_thumbnails_are_its_own() {
        assert!(super::is_thumb_of("home-1712000000.png", "home"));
        assert!(super::is_thumb_of("home-17.frame.html", "home"));
        assert!(!super::is_thumb_of("home-page-1712000000.png", "home"), "another screen's");
        assert!(!super::is_thumb_of("home-.png", "home"));
        assert!(!super::is_thumb_of("homepage-1.png", "home"));
    }
    use super::*;

    #[test]
    fn extracts_html_from_fenced_reply() {
        let r = "Here:\n```html\n<!DOCTYPE html><html><body>x</body></html>\n```";
        assert_eq!(extract_html(r).unwrap(), "<!DOCTYPE html><html><body>x</body></html>");
        assert!(extract_html("no html").is_err());
    }

    #[test]
    fn save_list_delete_and_canvas() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let s = save(&store, Screen { title: "Login page".into(), ..Default::default() }, "<!DOCTYPE html><html></html>").unwrap();
        assert_eq!(s.name, "login-page");
        assert_eq!(list(&store).len(), 1);
        let canvas = fs::read_to_string(write_canvas(&store).unwrap()).unwrap();
        assert!(canvas.contains("\"name\":\"login-page\""), "the canvas carries the screen");
        assert!(!canvas.contains("/*COSMO_DATA*/null"), "its data is filled in");
        delete(&store, "login-page").unwrap();
        assert!(list(&store).is_empty());
        fs::remove_dir_all(dir).ok();
    }

    /// Names come from `screens.json`, which arrives with the repository:
    /// only slugs are screens, so no name reaches outside `.cosmo/ui/`.
    #[test]
    fn only_slug_names_are_screens() {
        for ok in ["login-page", "cart", "step-2"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", "../secret", "a/b", "a\\b", "Cart", "x.html", "..", "c:x"] {
            assert!(!valid_name(bad), "{bad}");
        }
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        fs::create_dir_all(store.path("ui")).unwrap();
        // A crafted index lists a path; it is not a screen and cannot be deleted through it.
        fs::write(store.path(INDEX), r#"[{"name": "../../victim", "title": "x"}]"#).unwrap();
        fs::write(dir.join("victim.html"), "keep").unwrap();
        assert!(list(&store).is_empty());
        assert!(delete(&store, "../../victim").is_err());
        assert!(save(&store, Screen { name: "../x".into(), title: "x".into(), ..Default::default() }, "<html></html>").is_err());
        assert!(dir.join("victim.html").exists());
        fs::remove_dir_all(dir).ok();
    }

    /// The app's canvas serves its page and the screens' files, nothing else.
    #[test]
    fn the_canvas_serves_only_its_page_and_screens() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        save(&store, Screen { title: "Cart".into(), ..Default::default() }, "<html>cart</html>").unwrap();
        fs::write(dir.join("secret.html"), "no").unwrap();
        let page = || "PAGE".to_string();
        assert_eq!(canvas_file(&store, "/canvas.html", page).unwrap(), b"PAGE");
        assert_eq!(canvas_file(&store, "/cart.html?v=3", page).unwrap(), b"<html>cart</html>");
        for bad in ["/../secret.html", "/..%2Fsecret.html", "/sub/cart.html", "/screens.json", "/cart.png", "/missing.html"] {
            assert!(canvas_file(&store, bad, page).is_none(), "{bad}");
        }
        fs::remove_dir_all(dir).ok();
    }

    /// Places on the canvas are kept, and a title cannot close the page's script.
    #[test]
    fn canvas_places_and_data() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        save(&store, Screen { title: "Cart".into(), ..Default::default() }, "<html></html>").unwrap();
        save(&store, Screen { title: "Pay".into(), device: Device::Mobile, ..Default::default() }, "<html></html>").unwrap();
        set_positions(&store, &[("cart".into(), 10., 20.), ("pay".into(), 1500., 0.)]).unwrap();
        let all = list(&store);
        let cart = all.iter().find(|s| s.name == "cart").unwrap();
        assert_eq!((cart.x, cart.y), (Some(10.), Some(20.)));
        assert!(set_positions(&store, &[("../x".into(), 0., 0.)]).is_err());
        let data = canvas_data(&all, serde_json::json!({ "selected": "pay" }));
        let pay = data["screens"].as_array().unwrap().iter().find(|s| s["name"] == "pay").unwrap();
        assert_eq!((pay["w"].as_u64(), pay["h"].as_u64()), (Some(390), Some(844)));
        assert_eq!(data["selected"], "pay");
        let evil = Screen { name: "evil".into(), title: "</script><script>alert(1)</script>".into(), ..Default::default() };
        let html = canvas_page(&[evil], serde_json::json!({}));
        assert_eq!(html.matches("</script>").count(), 1, "only the page's own script end");
        fs::remove_dir_all(dir).ok();
    }

    /// Web is a device of its own (a browser page), and screens saved
    /// before it existed still read as desktop.
    #[test]
    fn web_screens_and_old_files() {
        assert_eq!(Device::from_id("web"), Some(Device::Web));
        assert_eq!(Device::Web.size(), (1440, 900));
        let old: Screen = serde_json::from_str(r#"{"name":"cart","title":"Cart"}"#).unwrap();
        assert_eq!(old.device, Device::Desktop);
        let p = prompt("A cart", Device::Web, "ctx", None, &[Screen { name: "pay".into(), title: "Pay".into(), ..Default::default() }]);
        assert!(p.contains("1440×900") && p.contains("browser"), "{p}");
        assert!(p.contains("`pay.html` — Pay") && p.contains("href=\"<name>.html\""), "links to the other screens: {p}");
        let data = canvas_data(&[], serde_json::json!({}));
        assert_eq!(data["devices"].as_array().unwrap().len(), 4);
        assert!(data["labels"]["hotspots"].as_str().is_some_and(|l| !l.is_empty()));
    }

    /// New screens start on the platform the manifest names.
    #[test]
    fn new_screens_follow_the_manifest() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        assert_eq!(default_device(&store), Device::Web, "nothing said: web");
        fs::write(store.path("manifest.json"), r#"{"presets":["desktop"]}"#).unwrap();
        assert_eq!(default_device(&store), Device::Desktop);
        fs::write(store.path("manifest.json"), r#"{"presets":["web"]}"#).unwrap();
        assert_eq!(default_device(&store), Device::Web);
        assert_eq!(device_for_preset("mobile"), Some(Device::Mobile));
        assert_eq!(device_for_preset("library"), None);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn names_and_titles() {
        assert_eq!(name_for("Giriş"), "giris");
        assert_eq!(name_for("Kiracı ve Yetki Yönetimi"), "kiraci-ve-yetki-yonetimi");
        assert_eq!(html_title("<html><head><TITLE>\n Sepet &amp; Ödeme </title>"), Some("Sepet & Ödeme".into()));
        assert_eq!(html_title("<html><title></title>"), None);
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        assert_eq!(unique_name(&store, "cart"), "cart");
        save(&store, Screen { title: "Cart".into(), ..Default::default() }, "<html></html>").unwrap();
        assert_eq!(unique_name(&store, "cart"), "cart-2", "a new screen never replaces one");
        fs::remove_dir_all(dir).ok();
    }

    /// An agent building UI gets the screens as its spec; other tasks do not.
    #[test]
    fn ui_tasks_get_the_screens_as_their_spec() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        assert!(agent_brief(&store, "Build the login page").is_none(), "no screens, nothing to say");
        save(&store, Screen { title: "Login".into(), device: Device::Web, ..Default::default() }, "<html></html>").unwrap();
        save(&store, Screen { title: "Orders".into(), ..Default::default() }, "<html></html>").unwrap();
        let b = agent_brief(&store, "Implement the screen. The approved design is `.cosmo/ui/login.html`").unwrap();
        assert!(b.contains("1:1"), "{b}");
        let (mine, rest) = b.split_once("Other screens").unwrap();
        assert!(mine.contains("`.cosmo/ui/login.html` — Login (web, 1440×900)") && rest.contains("orders.html"), "{b}");
        assert!(agent_brief(&store, "Add a dashboard page").is_some(), "about UI");
        assert!(agent_brief(&store, "Fix the database migration").is_none(), "not about UI");
        assert!(tasks_note(&store).contains("`.cosmo/ui/orders.html`"));
        fs::remove_dir_all(dir).ok();
    }

    /// A damaged index is kept aside, never replaced by a fresh one.
    #[test]
    fn a_damaged_index_is_not_overwritten() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-ui"));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        fs::create_dir_all(store.path("ui")).unwrap();
        fs::write(store.path(INDEX), "[{\"name\": ").unwrap();
        assert!(save(&store, Screen { title: "Login".into(), ..Default::default() }, "<html></html>").is_err());
        assert!(!store.path(INDEX).exists(), "the damaged index was moved aside, not rewritten");
        let kept = fs::read_dir(store.path("ui")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("screens.json.corrupt-")).count();
        assert_eq!(kept, 1);
        fs::remove_dir_all(dir).ok();
    }
}
