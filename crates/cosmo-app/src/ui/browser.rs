//! Cosmo's built-in browser: web pages in tabs of the Tabs place, as many
//! as wanted, beside terminals, sessions and files. Each has back,
//! forward, reload (stop while loading), a loading line, an address bar
//! that takes an address or words to search the web for (DuckDuckGo), and
//! "Open in system browser"; the tab shows the page's title and icon (a
//! spinner while it loads). A link asking for a new window opens a tab of
//! its own.
//!
//! A tab opens from Mod+Shift+B (New browser tab), the palette ("Open URL
//! in browser pane", or an address typed there), the Tabs place's New
//! menu, the Ports panel (Open in Cosmo, for a localhost port) and links:
//! a terminal's link with Shift held too (or every web link, with the
//! terminal setting on), a chat message's links and a selected address
//! (the right-click menu).
//!
//! The page is the system's own web view ([`WebPane::browse`]: WKWebView on
//! macOS, WebView2 on Windows), placed over the pane's area like the
//! Screens canvas and hidden whenever anything is drawn over the window. Where there is
//! none ([`webview::supported`]; the headless UI tests) the pane shows the
//! address with a button to open it in the system's browser. Only web pages
//! load in it ([`webview::web_page`]); other links go to the system.

use crate::i18n::t;
use crate::theme::pal;
use crate::ui::webview::{self, WebEvent, WebPane};
use crate::ui::{col, icon_button_sized, ico, row, text_field};
use cosmo_core::tabs::TabKind;
use futures::StreamExt as _;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use std::rc::Rc;
use std::sync::Arc;

/// Whether this app has a web view for the pane (the headless tests count
/// as having one: the tab opens, its page just does not load).
pub fn can_browse() -> bool {
    cfg!(test) || webview::supported()
}

/// Open `url` in a browser tab of the active workspace (the address goes
/// through [`normalize`]). Without a workspace, or where there is no web
/// view, the system's browser opens it.
pub fn open(url: &str, cx: &mut App) {
    let url = normalize(url).unwrap_or_default();
    let state = crate::places::tabs::app_state(cx).filter(|s| s.read(cx).ws.is_some());
    match state {
        Some(state) if can_browse() => crate::places::tabs::open_in_tabs(&state, None, Some(TabKind::Browser { url }), cx),
        _ if !url.is_empty() => cx.open_url(&url),
        _ => {}
    }
}

/// A link from elsewhere in the app (a terminal): in the browser pane when
/// `in_cosmo` and it is a web page, else the system's browser.
pub fn open_link(url: &str, in_cosmo: bool, cx: &mut App) {
    if in_cosmo && webview::web_page(url) {
        open(url, cx);
    } else {
        cx.open_url(url);
    }
}

/// What the address bar's text means: an address as typed (`http://…`,
/// `about:blank`), a host (`localhost:3000`, `example.com/docs`: local
/// hosts over `http`, others `https`), else words to search the web for.
/// `None`: nothing typed.
pub fn normalize(text: &str) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let lower = text.to_ascii_lowercase();
    if webview::web_page(text) {
        return Some(text.to_string());
    }
    let host = lower.split(['/', '?', '#']).next().unwrap_or_default();
    let name = host.rsplit_once(':').filter(|(_, port)| !port.is_empty() && port.chars().all(|c| c.is_ascii_digit())).map_or(host, |(h, _)| h);
    let local = name == "localhost" || name.ends_with(".localhost") || name == "[::1]" || name.starts_with("127.") || name == "0.0.0.0";
    let hostlike = !text.contains(char::is_whitespace) && (local || (name.contains('.') && !name.starts_with('.') && !name.ends_with('.')));
    if hostlike {
        let scheme = if local || name.chars().all(|c| c.is_ascii_digit() || c == '.') { "http" } else { "https" };
        return Some(format!("{scheme}://{text}"));
    }
    Some(format!("https://duckduckgo.com/?q={}", query_escape(text)))
}

/// The web addresses in `text`, in order, each once (trailing punctuation
/// and a Markdown link's closing bracket left off).
pub fn web_links(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in text.split(|c: char| c.is_whitespace() || matches!(c, '<' | '>' | '"' | '\'' | '`' | '(' | '[')) {
        let lower = word.to_ascii_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            continue;
        }
        let url = word.trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']', '}', '*', '_']);
        if url.len() > "https://".len() && !out.iter().any(|u| u == url) {
            out.push(url.to_string());
        }
    }
    out
}

/// A web address short enough for a menu row: no scheme, at most 48
/// characters.
pub fn short_url(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r).trim_end_matches('/');
    if rest.chars().count() <= 48 {
        return rest.to_string();
    }
    let mut s: String = rest.chars().take(47).collect();
    s.push('\u{2026}');
    s
}

/// The host of a web address (`example.com:8080`), lower case.
fn host_of(url: &str) -> String {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split(['/', '?', '#']).next().unwrap_or_default().to_ascii_lowercase()
}

/// An image from the web: at most 512 KB, in a format GPUI draws (told by
/// its first bytes, as servers often send icons with the wrong type).
fn fetch_image(url: &str) -> Option<Image> {
    use std::io::Read as _;
    const MAX: u64 = 512 * 1024;
    let response = ureq::get(url).timeout(std::time::Duration::from_secs(8)).call().ok()?;
    let mut bytes = Vec::new();
    response.into_reader().take(MAX + 1).read_to_end(&mut bytes).ok()?;
    if bytes.is_empty() || bytes.len() as u64 > MAX {
        return None;
    }
    Some(Image::from_bytes(image_format(&bytes)?, bytes))
}

fn image_format(b: &[u8]) -> Option<ImageFormat> {
    let head = String::from_utf8_lossy(&b[..b.len().min(256)]).to_ascii_lowercase();
    Some(if b.starts_with(b"\x89PNG") {
        ImageFormat::Png
    } else if b.starts_with(&[0, 0, 1, 0]) {
        ImageFormat::Ico
    } else if b.starts_with(b"GIF8") {
        ImageFormat::Gif
    } else if b.starts_with(&[0xFF, 0xD8]) {
        ImageFormat::Jpeg
    } else if b.len() > 12 && b.starts_with(b"RIFF") && &b[8..12] == b"WEBP" {
        ImageFormat::Webp
    } else if b.starts_with(b"BM") {
        ImageFormat::Bmp
    } else if head.contains("<svg") {
        ImageFormat::Svg
    } else {
        return None;
    })
}

/// `text` as a URL query value.
fn query_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// What a tab names a page by: its title, else its host, else "New tab".
pub fn tab_title(title: &str, url: &str) -> String {
    if !title.trim().is_empty() {
        return title.trim().to_string();
    }
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if host.is_empty() { t("browser.new_tab") } else { host.to_string() }
}

pub enum BrowserEvent {
    /// The page's address changed (the tab keeps it).
    Navigated(String),
    /// What the tab shows changed: the title, the icon, loading or not.
    Changed,
}

impl EventEmitter<BrowserEvent> for BrowserView {}

pub struct BrowserView {
    /// The page's address (empty: none yet).
    url: String,
    title: String,
    loading: bool,
    /// There is a page back / forward in the tab's history.
    can_back: bool,
    can_forward: bool,
    /// A page's ask to open an app is on screen (one at a time).
    asking: bool,
    /// The last download said (a web view may tell of a finished one more than once).
    downloaded: String,
    /// The page's icon (its site's), for the tab.
    favicon: Option<Arc<Image>>,
    /// Where it came from (asked again only when the page names another).
    favicon_url: String,
    address: Entity<InputState>,
    /// The web view, made when first laid out with an address.
    pane: Option<Rc<WebPane>>,
    making: bool,
    failed: bool,
    events: futures::channel::mpsc::UnboundedSender<WebEvent>,
    focus: FocusHandle,
    _subs: Vec<Subscription>,
}

impl BrowserView {
    pub fn new(url: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let address = cx.new(|cx| InputState::new(window, cx).placeholder(t("browser.address_placeholder")).default_value(url.clone()));
        let subs = vec![cx.subscribe_in(&address, window, |this, input, ev: &InputEvent, window, cx| {
            if let InputEvent::PressEnter { .. } = ev {
                let text = input.read(cx).value().to_string();
                this.go_to(&text, window, cx);
            }
        })];
        let (events, mut rx) = futures::channel::mpsc::unbounded::<WebEvent>();
        cx.spawn_in(window, async move |this, cx| {
            while let Some(ev) = rx.next().await {
                if this.update_in(cx, |this, window, cx| this.on_web(ev, window, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
        Self { url, title: String::new(), loading: false, can_back: false, can_forward: false, asking: false, downloaded: String::new(), favicon: None, favicon_url: String::new(), address, pane: None, making: false, failed: false, events, focus: cx.focus_handle(), _subs: subs }
    }

    /// What the tab shows as its name.
    pub fn tab_title(&self) -> String {
        tab_title(&self.title, &self.url)
    }

    /// The page's icon, once it has come.
    pub fn favicon(&self) -> Option<Arc<Image>> {
        self.favicon.clone()
    }

    pub fn loading(&self) -> bool {
        self.loading
    }

    /// Load what was typed in the address bar.
    pub fn go_to(&mut self, text: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(url) = normalize(text) else { return };
        if !webview::web_page(&url) {
            cx.open_url(&url);
            return;
        }
        self.set_url(url.clone(), window, cx);
        self.title.clear();
        if let Some(pane) = &self.pane {
            pane.load(&url);
        }
        // The page takes the keys once it is there (a click into it); the
        // bar shows the address as loaded, not as typed.
        window.focus(&self.focus, cx);
        self.address.update(cx, |a, cx| a.set_value(url, window, cx));
        cx.notify();
    }

    fn set_url(&mut self, url: String, window: &mut Window, cx: &mut Context<Self>) {
        // A page's source says it is at the page's own address: the tab
        // still shows the source.
        if self.url == url || self.url.strip_prefix(webview::VIEW_SOURCE) == Some(url.as_str()) {
            return;
        }
        self.url = url.clone();
        // What is being typed stays.
        if !self.address.read(cx).focus_handle(cx).is_focused(window) {
            self.address.update(cx, |a, cx| a.set_value(url.clone(), window, cx));
        }
        cx.emit(BrowserEvent::Navigated(url));
    }

    /// The address bar takes the keys (⌘L, Ctrl+L), its text selected. The
    /// page lets go of the window's keys first: else what is typed would
    /// still go to it.
    fn focus_address(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = &self.pane {
            pane.release_keys();
        }
        self.address.update(cx, |a, cx| {
            a.focus(window, cx);
            a.select_all(window, cx);
        });
        cx.notify();
    }

    fn on_web(&mut self, ev: WebEvent, window: &mut Window, cx: &mut Context<Self>) {
        match ev {
            WebEvent::Started(url) => {
                self.loading = true;
                // Another site: its icon is not this one's.
                if host_of(&url) != host_of(&self.url) {
                    self.favicon = None;
                    self.favicon_url.clear();
                }
                self.set_url(url, window, cx);
                cx.emit(BrowserEvent::Changed);
            }
            WebEvent::Finished(url) => {
                self.loading = false;
                self.set_url(url, window, cx);
                cx.emit(BrowserEvent::Changed);
            }
            WebEvent::Address(url) => {
                self.set_url(url, window, cx);
                cx.emit(BrowserEvent::Changed);
            }
            WebEvent::Title(title) => {
                self.title = title;
                cx.emit(BrowserEvent::Changed);
            }
            WebEvent::Icon(href) => self.fetch_favicon(href, cx),
            WebEvent::External(url) => cx.open_url(&url),
            WebEvent::Launch(url) => self.ask_launch(url, window, cx),
            WebEvent::Loading { loading, back, forward } => {
                self.loading = loading;
                (self.can_back, self.can_forward) = (back, forward);
                cx.emit(BrowserEvent::Changed);
            }
            WebEvent::Crashed => {
                self.loading = false;
                toast(t("browser.crashed"), true, cx);
                cx.emit(BrowserEvent::Changed);
            }
            WebEvent::Downloaded(path) => {
                if path != self.downloaded {
                    let name = std::path::Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    toast(crate::i18n::tf("browser.downloaded", &[("name", &name)]), false, cx);
                    self.downloaded = path;
                }
            }
            // A link to a new window: a tab of its own, as browsers do.
            WebEvent::Popup(url) if webview::web_page(&url) => open(&url, cx),
            WebEvent::Popup(url) => cx.open_url(&url),
            WebEvent::ToAddress => self.focus_address(window, cx),
            // A click into the page: the address bar lets go.
            WebEvent::Focused => {
                window.focus(&self.focus, cx);
                if let Some(pane) = &self.pane {
                    pane.took_focus();
                }
            }
        }
        cx.notify();
    }

    /// A page sent itself to an app's address without a click: open it
    /// only if the user says so.
    fn ask_launch(&mut self, url: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.asking {
            return;
        }
        self.asking = true;
        let scheme = url.split(':').next().unwrap_or_default().to_string();
        let open = t("browser.launch_open");
        let cancel = t("nb.cancel");
        let answer = window.prompt(gpui_kit::PromptLevel::Info, &crate::i18n::tf("browser.launch", &[("app", &scheme)]), Some(&url), &[open.as_str(), cancel.as_str()], cx);
        cx.spawn(async move |this, cx| {
            let yes = answer.await.ok() == Some(0);
            let _ = this.update(cx, |this, cx| {
                this.asking = false;
                if yes {
                    cx.open_url(&url);
                }
            });
        })
        .detach();
    }

    /// Fetch the page's icon (off the UI thread) and show it in the tab.
    fn fetch_favicon(&mut self, href: String, cx: &mut Context<Self>) {
        if href == self.favicon_url {
            return;
        }
        self.favicon_url = href.clone();
        let asked = href.clone();
        let fetch = cx.background_spawn(async move { fetch_image(&href) });
        cx.spawn(async move |this, cx| {
            let Some(image) = fetch.await else { return };
            let _ = this.update(cx, |this, cx| {
                // Another page's icon was asked for since: this one is old.
                if this.favicon_url != asked {
                    return;
                }
                this.favicon = Some(Arc::new(image));
                cx.emit(BrowserEvent::Changed);
                cx.notify();
            });
        })
        .detach();
    }

    fn back(&mut self, step: i32) {
        if let Some(pane) = &self.pane {
            pane.go(step);
        }
    }

    fn reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match &self.pane {
            // Loading: the button stops it.
            Some(pane) if self.loading => {
                pane.stop();
                self.loading = false;
                cx.emit(BrowserEvent::Changed);
                cx.notify();
            }
            Some(pane) => pane.reload(),
            None => {
                let url = self.url.clone();
                self.go_to(&url, window, cx);
            }
        }
    }

    /// The page's area was laid out at `bounds`: make the web view the first
    /// time, then move it there.
    fn place(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        if self.url.is_empty() || self.failed {
            return;
        }
        if self.pane.is_none() && !self.making {
            self.make_pane(window, cx);
        }
        if let Some(pane) = &self.pane {
            pane.place(bounds, window, cx);
        }
    }

    /// Make the web view in a task of its own: WebView2 runs the Windows
    /// message loop while it starts, which must not happen inside an update
    /// (see [`webview::Parent`]). The next frame places it.
    fn make_pane(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(parent) = webview::parent_of(window) else {
            self.failed = true;
            return;
        };
        self.making = true;
        let (url, tx) = (self.url.clone(), self.events.clone());
        cx.spawn(async move |this, cx| {
            let made = WebPane::browse(parent, &url, move |ev| { let _ = tx.unbounded_send(ev); });
            let _ = this.update(cx, |this, cx| {
                this.making = false;
                match made {
                    Ok(pane) => {
                        pane.register(cx);
                        pane.set_focus_handle(this.focus.clone());
                        this.pane = Some(pane);
                    }
                    Err(e) => {
                        cosmo_core::store::log_warn(&format!("browser pane: no web view: {e:#}"));
                        this.failed = true;
                    }
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn toolbar(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let has_page = !self.url.is_empty();
        let focused = self.address.read(cx).focus_handle(cx).is_focused(window);
        let button = |id: &'static str, icon: IconName, tip: String, on: bool, cx: &App| icon_button_sized(id, icon, tip, 28., 14., cx).when(!on, |d| d.opacity(0.4));
        let live = has_page && self.pane.is_some();
        row()
            .relative()
            .h(px(44.))
            .flex_none()
            .px(px(8.))
            .gap(px(4.))
            .border_b_1()
            .border_color(p.line)
            .bg(p.sheet)
            .child(button("br-back", IconName::ArrowLeft, t("browser.back"), live && self.can_back, cx).on_click(cx.listener(|this, _, _, _| this.back(-1))))
            .child(button("br-forward", IconName::ArrowRight, t("browser.forward"), live && self.can_forward, cx).on_click(cx.listener(|this, _, _, _| this.back(1))))
            .child(if self.loading && live {
                button("br-stop", IconName::X, t("browser.stop"), true, cx).on_click(cx.listener(|this, _, window, cx| this.reload(window, cx)))
            } else {
                button("br-reload", IconName::RotateCw, t("browser.reload"), has_page, cx).on_click(cx.listener(|this, _, window, cx| this.reload(window, cx)))
            })
            .child(div().flex_1().min_w_0().px(px(4.)).child(text_field(&self.address, focused, cx)))
            .child(button("br-external", IconName::ExternalLink, t("browser.open_external"), has_page, cx).on_click(cx.listener(|this, _, _, cx| {
                if !this.url.is_empty() {
                    cx.open_url(&this.url);
                }
            })))
            // Loading: a thin accent line along the bottom edge.
            .when(self.loading, |d| d.child(div().absolute().left_0().right_0().bottom_0().h(px(2.)).bg(p.accent)))
    }

    /// The pane without a page in it: nothing typed yet, or no web view here.
    fn notice(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let none = self.url.is_empty();
        let text = if none { t("browser.empty") } else { t("browser.unsupported") };
        col()
            .flex_1()
            .min_h_0()
            .items_center()
            .justify_center()
            .gap(px(12.))
            .child(ico(IconName::Globe, 28., p.fg4))
            .child(div().max_w(px(420.)).text_center().text_size(px(13.)).line_height(px(20.)).text_color(p.fg3).child(text))
            .when(!none, |d| {
                d.child(
                    crate::ui::hit("br-open-system")
                        .px(px(12.))
                        .h(px(30.))
                        .flex()
                        .items_center()
                        .rounded(px(6.))
                        .cursor_pointer()
                        .bg(p.accent)
                        .text_color(p.accent_fg)
                        .text_size(px(13.))
                        .child(t("browser.open_external"))
                        .on_click(cx.listener(|this, _, _, cx| cx.open_url(&this.url))),
                )
            })
            .into_any_element()
    }
}

impl Focusable for BrowserView {
    /// With no page yet, the address bar takes the keys.
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        if self.url.is_empty() { self.address.read(cx).focus_handle(cx) } else { self.focus.clone() }
    }
}

impl Render for BrowserView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let page = !self.url.is_empty() && webview::supported() && !self.failed;
        let me = cx.entity().downgrade();
        let body = if page {
            let painter = me.clone();
            canvas(
                move |bounds, window, cx| {
                    let _ = me.update(cx, |this, cx| this.place(bounds, window, cx));
                },
                move |_, _, window, cx| {
                    if let Some(pane) = painter.upgrade().and_then(|v| v.read(cx).pane.clone()) {
                        pane.paint(window, cx);
                    }
                },
            )
            .flex_1()
            .min_h_0()
            .w_full()
            .into_any_element()
        } else {
            self.notice(cx)
        };
        col()
            .id("browser")
            .debug_selector(|| "browser".into())
            .size_full()
            .bg(p.sheet)
            .track_focus(&self.focus)
            // Ctrl+L (Cmd+L): the address bar.
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                let m = ev.keystroke.modifiers;
                if ev.keystroke.key == "l" && (if cfg!(target_os = "macos") { m.platform } else { m.control }) {
                    this.focus_address(window, cx);
                    cx.stop_propagation();
                }
            }))
            .child(self.toolbar(window, cx))
            .child(body)
    }
}

/// A note in the app's toasts.
fn toast(text: String, error: bool, cx: &mut App) {
    if let Some(state) = crate::places::tabs::app_state(cx) {
        state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{normalize, tab_title};

    #[test]
    fn typed_addresses_become_urls() {
        assert_eq!(normalize("  "), None);
        assert_eq!(normalize("https://example.com/a").as_deref(), Some("https://example.com/a"));
        assert_eq!(normalize("about:blank").as_deref(), Some("about:blank"));
        assert_eq!(normalize("localhost:3000/login").as_deref(), Some("http://localhost:3000/login"));
        assert_eq!(normalize("127.0.0.1:8080").as_deref(), Some("http://127.0.0.1:8080"));
        assert_eq!(normalize("app.localhost").as_deref(), Some("http://app.localhost"));
        assert_eq!(normalize("example.com/docs?a=1").as_deref(), Some("https://example.com/docs?a=1"));
        assert_eq!(normalize("rust borrow checker").as_deref(), Some("https://duckduckgo.com/?q=rust+borrow+checker"));
        assert_eq!(normalize("c++ & go").as_deref(), Some("https://duckduckgo.com/?q=c%2B%2B+%26+go"));
        assert_eq!(normalize("readme").as_deref(), Some("https://duckduckgo.com/?q=readme"));
        assert_eq!(normalize("view-source:https://example.com/").as_deref(), Some("view-source:https://example.com/"));
    }

    #[test]
    fn icons_are_told_by_their_first_bytes() {
        use gpui_kit::ImageFormat;
        assert_eq!(super::image_format(b"\x89PNG\r\n\x1a\n...."), Some(ImageFormat::Png));
        assert_eq!(super::image_format(&[0, 0, 1, 0, 1, 0]), Some(ImageFormat::Ico));
        assert_eq!(super::image_format(b"<?xml version='1.0'?><svg xmlns='http://www.w3.org/2000/svg'/>"), Some(ImageFormat::Svg));
        assert_eq!(super::image_format(b"<!doctype html><html>"), None, "an error page is no icon");
        assert_eq!(super::host_of("https://Example.com:8080/a?b"), "example.com:8080");
    }

    #[test]
    fn links_are_found_in_messages() {
        let text = "Running at http://localhost:5173/. See [the docs](https://example.com/docs), or <https://example.com/docs>. ftp://x is not one.";
        assert_eq!(super::web_links(text), ["http://localhost:5173/", "https://example.com/docs"]);
        assert_eq!(super::short_url("https://example.com/"), "example.com");
        assert_eq!(super::short_url(&format!("https://example.com/{}", "a".repeat(60))).chars().count(), 48);
    }

    #[test]
    fn a_tab_is_named_by_title_then_host() {
        assert_eq!(tab_title("Docs", "https://example.com/x"), "Docs");
        assert_eq!(tab_title("", "http://localhost:3000/login"), "localhost:3000");
    }
}
