//! UI design canvas (optional): screens generated as single, self-contained
//! HTML files in `.cosmo/ui/`, runnable in any browser, like an artifact.
//! Thumbnails come from a headless Chrome/Edge when one is installed.

use crate::model::{now, slug};
use crate::store::{Store, write_atomic};
use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Device {
    #[default]
    Desktop,
    Tablet,
    Mobile,
}

impl Device {
    pub const ALL: [Device; 3] = [Device::Desktop, Device::Tablet, Device::Mobile];
    pub fn key(self) -> &'static str {
        match self {
            Device::Desktop => "screens.desktop",
            Device::Tablet => "screens.tablet",
            Device::Mobile => "screens.mobile",
        }
    }
    pub fn size(self) -> (u32, u32) {
        match self {
            Device::Desktop => (1280, 800),
            Device::Tablet => (834, 1112),
            Device::Mobile => (390, 844),
        }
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

pub fn save(store: &Store, mut screen: Screen, html: &str) -> Result<Screen> {
    if screen.name.is_empty() {
        screen.name = slug(&screen.title);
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

pub fn prompt(description: &str, device: Device, context: &str, existing: Option<&str>) -> String {
    let (w, h) = device.size();
    let task = match existing {
        Some(html) => format!("Revise this screen as requested. Keep everything else.\n\nRequest: {description}\n\nCurrent HTML:\n{html}"),
        None => format!("Design this screen: {description}"),
    };
    format!(
        "{task}\n\nReturn ONE complete, self-contained HTML document (<!DOCTYPE html> … </html>), nothing else.\n\
- Target viewport: {w}×{h} ({device:?}).\n\
- Use Tailwind from https://cdn.tailwindcss.com; no other external files. Inline SVG for icons.\n\
- Realistic content from the project, working hover/focus states, simple interactions in plain JavaScript.\n\
- Clean, modern, accessible: real labels, good contrast, consistent spacing.\n\n## Project context\n{context}\n"
    )
}

/// Pull the HTML document out of a reply.
pub fn extract_html(reply: &str) -> Result<String> {
    let lower = reply.to_ascii_lowercase();
    let start = lower.find("<!doctype").or_else(|| lower.find("<html")).ok_or_else(|| anyhow!("no HTML document in the reply"))?;
    let end = lower.rfind("</html>").map(|i| i + "</html>".len()).unwrap_or(reply.len());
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
    let mut data = serde_json::json!({
        "screens": screens.iter().filter(|s| valid_name(&s.name)).map(|s| {
            let (w, h) = s.device.size();
            serde_json::json!({
                "name": s.name, "title": s.title, "device": s.device, "deviceLabel": crate::i18n::t(s.device.key()),
                "w": w, "h": h, "x": s.x, "y": s.y, "v": s.updated,
            })
        }).collect::<Vec<_>>(),
    });
    if let (Some(d), serde_json::Value::Object(more)) = (data.as_object_mut(), extra) {
        d.extend(more);
    }
    data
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
    // Drop older thumbnails of this screen.
    if let Ok(entries) = fs::read_dir(out.parent()?) {
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            if n.starts_with(&format!("{}-", s.name)) && e.path() != out {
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
    let status = crate::process::command(&browser.to_string_lossy())
        .args([
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-first-run",
            "--virtual-time-budget=4000",
            &format!("--window-size={window_w},{h}"),
            &format!("--screenshot={}", out.display()),
            &url,
        ])
        .status()
        .ok()?;
    if let Some(f) = &frame {
        let _ = fs::remove_file(f);
        if status.success() {
            crop_to(&out, w, h);
        }
    }
    (status.success() && out.exists()).then_some(out)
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
