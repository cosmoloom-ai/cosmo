//! Settings → MCP servers: this computer's servers ("Yours"), the ones set
//! up inside agents' own settings ("In your agents", Copy / Move to Cosmo),
//! and the open repository's own files (read-only). "Add a server" opens the
//! catalogue and Custom server (a pasted URL, command, `mcpServers` block or
//! `claude mcp add` lines). A server's page has a switch per agent, the
//! workspace checklist with "Workspaces added later", and its launch or
//! connection with saved values (kept in the keychain). Changes apply to new
//! sessions. See [`cosmo_core::mcp`].

use crate::pages::report;
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::mcp::{self, McpServer, McpStore, Problem, agent_configs::{self, Discovered}, catalog, workspace_key};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputState, Textarea, TextareaState};
use gpui_kit::*;
use std::collections::HashMap;
use std::path::PathBuf;

enum View {
    List,
    Add,
    Server(String),
}

/// The open server page's fields.
struct Page {
    name: Entity<InputState>,
    /// The command line, or the URL.
    target: Entity<InputState>,
    /// Saved values by name; an empty field keeps the saved value.
    values: Vec<(String, Entity<InputState>)>,
    new_key: Entity<InputState>,
    new_value: Entity<InputState>,
}

pub struct McpSettings {
    state: Entity<AppState>,
    store: McpStore,
    view: View,
    servers: Vec<McpServer>,
    problems: HashMap<String, Problem>,
    discovered: Vec<Discovered>,
    repo: Vec<Discovered>,
    paste: Entity<TextareaState>,
    page: Option<Page>,
    /// The "In your agents" row whose Move waits for a second click.
    confirm_move: Option<String>,
    busy: bool,
}

/// `Claude Code, Codex`.
fn agent_names(agents: &[&'static str]) -> String {
    agents.iter().map(|a| agent_configs::agent_label(a)).collect::<Vec<_>>().join(", ")
}

/// The URL without its scheme, or the command line.
fn line_of(s: &McpServer) -> String {
    let d = s.detail();
    if s.is_http() { d.trim_start_matches("https://").trim_start_matches("http://").to_string() } else { d }
}

fn short_path(key: &str) -> String {
    key.rsplit('/').find(|s| !s.is_empty()).unwrap_or(key).to_string()
}

impl McpSettings {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let paste = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 8).placeholder(t("mcp.custom_placeholder")));
        let mut this = Self { state, store: McpStore::user(), view: View::List, servers: vec![], problems: HashMap::new(), discovered: vec![], repo: vec![], paste, page: None, confirm_move: None, busy: false };
        this.reload(cx);
        this
    }

    /// The list now; problems and the agents' and repo's servers off the UI thread.
    fn reload(&mut self, cx: &mut Context<Self>) {
        self.servers = self.store.list();
        let store = self.store.clone();
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let job = blocking(cx, move || {
            let problems: HashMap<String, Problem> = store.list().into_iter().filter_map(|s| s.problem().map(|p| (s.id.clone(), p))).collect();
            let discovered = agent_configs::discover(&agent_configs::Homes::user(), &store);
            let repo = root.map(|r| agent_configs::repo_servers(&r)).unwrap_or_default();
            (problems, discovered, repo)
        });
        cx.spawn(async move |this, cx| {
            if let Some((problems, discovered, repo)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.problems = problems;
                    this.discovered = discovered;
                    this.repo = repo;
                    cx.notify();
                });
            }
        })
        .detach();
        cx.notify();
    }

    /// The workspaces a server's checklist names: open and recent ones.
    fn known_workspaces(&self, cx: &App) -> Vec<String> {
        let st = self.state.read(cx);
        let mut paths: Vec<PathBuf> = st.ws.iter().map(|w| w.root.clone()).collect();
        paths.extend(st.order.iter().cloned());
        paths.extend(st.config.recent.iter().cloned());
        let mut keys: Vec<String> = vec![];
        for p in paths {
            let k = workspace_key(&p);
            if !keys.contains(&k) {
                keys.push(k);
            }
        }
        keys
    }

    /// Run a store change off the UI thread (the keychain may block), then reload.
    fn apply<T: Send + 'static>(&mut self, f: impl FnOnce(&McpStore) -> anyhow::Result<T> + Send + 'static, ok: impl FnOnce(&T) -> Option<String> + 'static, cx: &mut Context<Self>) {
        let store = self.store.clone();
        let job = blocking(cx, move || f(&store));
        let state = self.state.clone();
        self.busy = true;
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                this.busy = false;
                let msg = res.as_ref().ok().and_then(ok);
                report(&state, res, msg, cx);
                this.reload(cx);
            });
        })
        .detach();
        cx.notify();
    }

    fn open(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(s) = self.servers.iter().find(|s| s.id == id).cloned() else { return };
        let input = |text: String, placeholder: String, masked: bool, window: &mut Window, cx: &mut Context<Self>| {
            cx.new(|cx| {
                let mut st = InputState::new(window, cx).placeholder(placeholder).masked(masked);
                st.set_value(text, window, cx);
                st
            })
        };
        let name = input(s.name.clone(), t("mcp.name"), false, window, cx);
        let target = input(s.detail(), if s.is_http() { t("mcp.url") } else { t("mcp.command") }, false, window, cx);
        let values = s.saved_keys().iter().map(|k| (k.clone(), input(String::new(), t("mcp.value_saved"), true, window, cx))).collect();
        let new_key = input(String::new(), t("mcp.new_key"), false, window, cx);
        let new_value = input(String::new(), t("mcp.new_value"), true, window, cx);
        self.page = Some(Page { name, target, values, new_key, new_value });
        self.view = View::Server(id);
        cx.notify();
    }

    fn back(&mut self, cx: &mut Context<Self>) {
        self.view = View::List;
        self.page = None;
        self.reload(cx);
    }

    // ---- Adding -------------------------------------------------------------

    fn add_pasted(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.paste.read(cx).value().to_string();
        let drafts = match mcp::paste::parse(&text) {
            Ok(d) => d,
            Err(e) => {
                report::<()>(&self.state, Err(e), None, cx);
                return;
            }
        };
        self.paste.update(cx, |s, cx| s.set_value("", window, cx));
        self.view = View::List;
        self.apply(
            move |store| {
                let mut names = vec![];
                for mut d in drafts {
                    d.name = store.free_name(&d.name);
                    names.push(store.add(&d)?.name);
                }
                Ok(names)
            },
            |names: &Vec<String>| Some(if names.len() == 1 { tf("mcp.added", &[("name", &names[0])]) } else { tf("mcp.added_n", &[("n", &names.len().to_string())]) }),
            cx,
        );
    }

    /// Add from the catalogue; one that takes a token opens its page to fill it in.
    fn add_entry(&mut self, entry: &'static catalog::Entry, window: &mut Window, cx: &mut Context<Self>) {
        let mut draft = entry.draft();
        draft.name = self.store.free_name(&draft.name);
        let res = self.store.add(&draft);
        let token = entry.token_header.is_some();
        let msg = res.as_ref().ok().map(|s| tf("mcp.added", &[("name", &catalog::title(&s.name))]));
        if let Some(s) = report(&self.state, res, msg, cx) {
            self.servers = self.store.list();
            if token {
                self.open(s.id, window, cx);
                return;
            }
        }
        self.reload(cx);
    }

    // ---- A server's page ----------------------------------------------------

    fn save(&mut self, id: String, cx: &mut Context<Self>) {
        let (Some(page), Some(s)) = (self.page.as_ref(), self.servers.iter().find(|s| s.id == id)) else { return };
        let name = page.name.read(cx).value().trim().to_string();
        let target = page.target.read(cx).value().trim().to_string();
        let values: Vec<(String, String)> = page.values.iter().map(|(k, v)| (k.clone(), v.read(cx).value().to_string())).collect();
        let kind = if s.is_http() {
            mcp::DraftKind::Http { url: target, headers: values }
        } else {
            match cosmo_core::editor_settings::tokenize(&target) {
                Ok(words) if !words.is_empty() => mcp::DraftKind::Command { command: words[0].clone(), args: words[1..].to_vec(), env: values },
                Ok(_) => mcp::DraftKind::Command { command: String::new(), args: vec![], env: values },
                Err(e) => {
                    report::<()>(&self.state, Err(e), None, cx);
                    return;
                }
            }
        };
        let draft = mcp::Draft { name, kind };
        self.apply(move |store| store.update(&id, &draft), |s: &McpServer| Some(tf("mcp.saved", &[("name", &catalog::title(&s.name))])), cx);
    }

    fn add_value(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(page) = self.page.as_mut() else { return };
        let key = page.new_key.read(cx).value().trim().to_string();
        let value = page.new_value.read(cx).value().to_string();
        if key.is_empty() {
            return;
        }
        page.values.retain(|(k, _)| *k != key);
        let field = cx.new(|cx| {
            let mut st = InputState::new(window, cx).masked(true).placeholder(t("mcp.value_saved"));
            st.set_value(value, window, cx);
            st
        });
        page.values.push((key, field));
        page.new_key.update(cx, |s, cx| s.set_value("", window, cx));
        page.new_value.update(cx, |s, cx| s.set_value("", window, cx));
        cx.notify();
    }

    fn server_page(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(s) = self.servers.iter().find(|s| s.id == id).cloned() else {
            return self.list_view(window, cx);
        };
        let Some(page) = self.page.as_ref() else { return self.list_view(window, cx) };
        let group = |title: String, hint: Option<String>, body: Vec<AnyElement>, cx: &App| {
            col().gap(px(8.)).child(section_label(title, cx)).when_some(hint, |c, h| c.child(muted(h, cx))).child(card(cx).p(px(12.)).gap(px(8.)).children(body))
        };
        // Agents.
        let mut agents: Vec<AnyElement> = vec![];
        for kind in mcp::agents() {
            let Some(key) = mcp::agent_key(kind) else { continue };
            let on = s.is_on_for_agent(key);
            let sid = s.id.clone();
            agents.push(
                row()
                    .gap(px(10.))
                    .child(agent_glyph(kind, 16., cx))
                    .child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(kind.label()))
                    .child(switch(SharedString::from(format!("mcp-agent-{key}")), on, cx).on_click(cx.listener(move |this, _, _, cx| {
                        let sid = sid.clone();
                        this.apply(move |st| st.set_agent(&sid, key, !on), |_| None, cx);
                    })))
                    .into_any_element(),
            );
        }
        // Workspaces.
        let known = self.known_workspaces(cx);
        let mut spaces: Vec<AnyElement> = vec![];
        if known.is_empty() {
            spaces.push(muted(t("mcp.no_workspaces"), cx).into_any_element());
        }
        for (i, k) in known.iter().enumerate() {
            let on = s.workspaces.is_on(Some(k));
            let (sid, key) = (s.id.clone(), k.clone());
            spaces.push(
                row()
                    .gap(px(10.))
                    .child(ico(IconName::Folder, 14., p.fg3))
                    .child(col().flex_1().min_w_0().child(div().text_size(px(13.)).text_color(p.fg).child(short_path(k))).child(div().text_size(px(11.5)).text_color(p.fg3).truncate().child(k.clone())))
                    .child(switch(("mcp-ws", i), on, cx).on_click(cx.listener(move |this, _, _, cx| {
                        let (sid, key) = (sid.clone(), key.clone());
                        this.apply(move |st| st.set_workspace(&sid, &key, !on), |_| None, cx);
                    })))
                    .into_any_element(),
            );
        }
        let later = s.workspaces.default_on;
        let sid = s.id.clone();
        spaces.push(
            row()
                .gap(px(10.))
                .child(ico(IconName::FolderPlus, 14., p.fg3))
                .child(div().flex_1().text_size(px(13.)).text_color(p.fg).child(t("mcp.later")))
                .child(switch("mcp-ws-later", later, cx).on_click(cx.listener(move |this, _, _, cx| {
                    let (sid, known) = (sid.clone(), this.known_workspaces(cx));
                    this.apply(move |st| st.set_later(&sid, !later, &known), |_| None, cx);
                })))
                .into_any_element(),
        );
        // Launch or connection.
        let field_row = |label: String, el: AnyElement, cx: &App| row().gap(px(10.)).child(div().w(px(110.)).flex_none().text_size(px(12.5)).text_color(pal(cx).fg2).child(label)).child(div().flex_1().min_w_0().child(el)).into_any_element();
        let mut launch: Vec<AnyElement> = vec![
            field_row(t("mcp.name"), text_field(&page.name, is_focused(&page.name, window, cx), cx).into_any_element(), cx),
            field_row(if s.is_http() { t("mcp.url") } else { t("mcp.command") }, text_field(&page.target, is_focused(&page.target, window, cx), cx).into_any_element(), cx),
            div().pt(px(4.)).text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(if s.is_http() { t("mcp.headers") } else { t("mcp.env") }).into_any_element(),
        ];
        for (i, (k, field)) in page.values.iter().enumerate() {
            let key = k.clone();
            launch.push(
                row()
                    .gap(px(10.))
                    .child(div().w(px(110.)).flex_none().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(k.clone()))
                    .child(div().flex_1().min_w_0().child(text_field(field, is_focused(field, window, cx), cx)))
                    .child(icon_button(("mcp-val-x", i), IconName::X, t("common.remove"), cx).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(pg) = this.page.as_mut() {
                            pg.values.retain(|(kk, _)| *kk != key);
                        }
                        cx.notify();
                    })))
                    .into_any_element(),
            );
        }
        launch.push(
            row()
                .gap(px(10.))
                .child(div().w(px(110.)).flex_none().child(text_field(&page.new_key, is_focused(&page.new_key, window, cx), cx)))
                .child(div().flex_1().min_w_0().child(text_field(&page.new_value, is_focused(&page.new_value, window, cx), cx)))
                .child(btn("mcp-val-add", t("mcp.add_value"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, w, cx| this.add_value(w, cx))))
                .into_any_element(),
        );
        launch.push(muted(t("mcp.values_hint"), cx).into_any_element());
        let (save_id, cancel_id, remove_id) = (s.id.clone(), s.id.clone(), s.id.clone());
        launch.push(
            row()
                .gap(px(8.))
                .child(div().flex_1())
                .child(btn("mcp-cancel", t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, w, cx| this.open(cancel_id.clone(), w, cx))))
                .child(btn("mcp-save", t("mcp.save"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.save(save_id.clone(), cx))))
                .into_any_element(),
        );
        let title = catalog::title(&s.name);
        let remote = s.is_http() && s.saved_keys().is_empty();
        col()
            .p(px(24.))
            .gap(px(18.))
            .child(
                row()
                    .gap(px(8.))
                    .child(btn_icon("mcp-back", IconName::ChevronLeft, t("settings.mcp"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.back(cx))))
                    .child(div().flex_1())
                    .child(btn("mcp-remove", t("mcp.remove"), Btn::Danger, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        let id = remove_id.clone();
                        this.view = View::List;
                        this.page = None;
                        this.apply(move |st| st.remove(&id), |s: &McpServer| Some(tf("mcp.removed", &[("name", &catalog::title(&s.name))])), cx);
                    }))),
            )
            .child(
                col()
                    .gap(px(2.))
                    .child(row().gap(px(8.)).child(ico(IconName::Server, 16., p.accent)).child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title)))
                    .child(div().text_size(px(12.)).text_color(p.fg3).truncate().child(line_of(&s)))
                    .when(remote, |c| c.child(muted(t("mcp.agent_signs_in"), cx))),
            )
            .child(group(t("mcp.agents"), Some(t("mcp.agents_hint")), agents, cx))
            .child(group(t("mcp.workspaces"), None, spaces, cx))
            .child(group(if s.is_http() { t("mcp.connection") } else { t("mcp.launch") }, None, launch, cx))
            .into_any_element()
    }

    // ---- Add page -------------------------------------------------------------

    fn add_view(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let have: Vec<String> = self.servers.iter().map(|s| s.merge_key()).collect();
        let mut sections: Vec<AnyElement> = vec![];
        for cat in catalog::Category::ALL {
            let entries: Vec<&'static catalog::Entry> = catalog::CATALOG.iter().filter(|e| e.category == cat).collect();
            if entries.is_empty() {
                continue;
            }
            let rows: Vec<AnyElement> = entries
                .into_iter()
                .map(|e| {
                    let added = have.contains(&mcp::merge_key(&e.draft().endpoint()));
                    row()
                        .py(px(8.))
                        .gap(px(10.))
                        .child(col().flex_1().min_w_0().child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(e.name)).child(div().text_size(px(12.)).text_color(p.fg3).truncate().child(if e.token_header.is_some() {
                            format!("{} · {}", e.line, t("mcp.token_note"))
                        } else {
                            e.line.to_string()
                        })))
                        .child(if added {
                            tag(t("mcp.in_list"), Tone::Ok, cx).into_any_element()
                        } else {
                            btn(SharedString::from(format!("mcp-cat-{}", e.id)), t("mcp.add"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, w, cx| this.add_entry(e, w, cx))).into_any_element()
                        })
                        .into_any_element()
                })
                .collect();
            sections.push(col().gap(px(4.)).child(section_label(t(cat.key()), cx)).child(card(cx).px(px(12.)).py(px(4.)).children(rows)).into_any_element());
        }
        col()
            .p(px(24.))
            .gap(px(16.))
            .child(row().child(btn_icon("mcp-add-back", IconName::ChevronLeft, t("settings.mcp"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.back(cx)))))
            .child(
                col()
                    .gap(px(8.))
                    .child(section_label(t("mcp.custom"), cx))
                    .child(muted(t("mcp.custom_hint"), cx))
                    .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.paste)))
                    .child(row().child(div().flex_1()).child(button("mcp-add-custom", t("mcp.add"), Some(IconName::Plus), true, cx).on_click(cx.listener(|this, _, w, cx| this.add_pasted(w, cx))))),
            )
            .child(col().gap(px(4.)).child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("mcp.catalog"))).child(muted(t("mcp.sign_in_note"), cx)))
            .children(sections)
            .into_any_element()
    }

    // ---- The list ---------------------------------------------------------------

    fn summary(&self, s: &McpServer) -> String {
        let all = mcp::agents();
        let on: Vec<&'static str> = all.iter().filter_map(|k| mcp::agent_key(*k)).filter(|k| s.is_on_for_agent(k)).collect();
        let agents = if on.len() == all.len() {
            t("mcp.all_agents")
        } else if on.is_empty() {
            t("mcp.no_agents")
        } else {
            agent_names(&on)
        };
        let w = &s.workspaces;
        if w.is_all() {
            agents
        } else {
            let list = w.except.iter().map(|k| short_path(k)).collect::<Vec<_>>().join(", ");
            format!("{agents} · {}", tf(if w.default_on { "mcp.ws_all_but" } else { "mcp.ws_only" }, &[("list", &list)]))
        }
    }

    fn discovered_row(&self, i: usize, d: &Discovered, repo: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let confirming = self.confirm_move.as_deref() == Some(d.key.as_str());
        let mut where_ = tf("mcp.in_files", &[("agents", &agent_names(&d.agents))]);
        if !d.project_names.is_empty() {
            where_ = format!("{where_} · {}", tf("mcp.ws_only", &[("list", &d.project_names.iter().map(|k| short_path(k)).collect::<Vec<_>>().join(", "))]));
        }
        let info = col()
            .flex_1()
            .min_w_0()
            .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(d.name.clone()))
            .child(div().text_size(px(12.)).text_color(p.fg3).truncate().child(d.detail.clone()))
            .when(!repo, |c| c.child(div().text_size(px(11.5)).text_color(p.fg3).truncate().child(where_)));
        let mut r = row().gap(px(8.)).py(px(6.)).child(ico(IconName::Server, 14., p.fg3)).child(info);
        if !repo {
            let copy_row = d.clone();
            r = r.child(btn(("mcp-copy", i), t("mcp.copy"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                let d = copy_row.clone();
                this.confirm_move = None;
                this.apply(move |st| agent_configs::copy(st, &d), |s: &McpServer| Some(tf("mcp.copied", &[("name", &catalog::title(&s.name))])), cx);
            })));
            if !d.removes_from.is_empty() {
                let key = d.key.clone();
                r = r.child(btn(("mcp-move", i), t("mcp.move"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.confirm_move = Some(key.clone());
                    cx.notify();
                })));
            }
        }
        let mut c = col().child(r);
        if confirming {
            let d2 = d.clone();
            c = c.child(
                col()
                    .gap(px(8.))
                    .p(px(10.))
                    .mb(px(6.))
                    .rounded(px(8.))
                    .bg(p.st_wait_soft)
                    .child(div().text_size(px(12.)).line_height(px(18.)).text_color(p.st_wait_text).whitespace_normal().child(tf("mcp.move_confirm", &[("name", &d.name), ("agents", &agent_names(&d.removes_from))])))
                    .child(
                        row()
                            .gap(px(8.))
                            .child(div().flex_1())
                            .child(btn(("mcp-move-no", i), t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                                this.confirm_move = None;
                                cx.notify();
                            })))
                            .child(btn(("mcp-move-yes", i), t("mcp.move"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                                let d = d2.clone();
                                this.confirm_move = None;
                                this.apply(move |st| agent_configs::move_to(st, &d), |(s, _): &(McpServer, Vec<PathBuf>)| Some(tf("mcp.moved", &[("name", &catalog::title(&s.name))])), cx);
                            }))),
                    ),
            );
        }
        c.into_any_element()
    }

    fn list_view(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut yours: Vec<AnyElement> = vec![];
        for s in &self.servers {
            let id = s.id.clone();
            let problem = self.problems.get(&s.id).copied();
            yours.push(
                clickable(SharedString::from(format!("mcp-row-{}", s.id)), false, cx)
                    .px(px(10.))
                    .py(px(8.))
                    .gap(px(10.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .child(ico(IconName::Server, 14., if problem.is_some() { p.warn } else { p.accent }))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(row().gap(px(8.)).child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(catalog::title(&s.name))).when(problem == Some(Problem::CommandNotFound), |r| r.child(tag(t("mcp.command_not_found"), Tone::Err, cx))))
                            .child(div().text_size(px(12.)).text_color(p.fg3).truncate().child(line_of(s)))
                            .child(div().text_size(px(11.5)).text_color(p.fg3).truncate().child(self.summary(s))),
                    )
                    .child(ico(IconName::ChevronRight, 14., p.fg3))
                    .on_click(cx.listener(move |this, _, w, cx| this.open(id.clone(), w, cx)))
                    .into_any_element(),
            );
        }
        let discovered: Vec<AnyElement> = self.discovered.clone().iter().enumerate().map(|(i, d)| self.discovered_row(i, d, false, cx)).collect();
        let repo: Vec<AnyElement> = self.repo.clone().iter().enumerate().map(|(i, d)| self.discovered_row(1000 + i, d, true, cx)).collect();
        col()
            .p(px(24.))
            .gap(px(16.))
            .child(div().text_size(px(13.)).text_color(p.fg2).whitespace_normal().child(t("mcp.intro")))
            .child(
                row()
                    .gap(px(8.))
                    .child(button("mcp-add", t("mcp.add_server"), Some(IconName::Plus), true, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.view = View::Add;
                        cx.notify();
                    })))
                    .child(div().flex_1())
                    .when(self.busy, |r| r.child(busy(t("mcp.working"), cx)))
                    .child(icon_button("mcp-refresh", IconName::RefreshCw, t("mcp.refresh"), cx).on_click(cx.listener(|this, _, _, cx| this.reload(cx)))),
            )
            .child(
                col()
                    .gap(px(6.))
                    .child(section_label(t("mcp.yours"), cx))
                    .child(if yours.is_empty() { muted(t("mcp.none"), cx).into_any_element() } else { card(cx).p(px(4.)).children(yours).into_any_element() }),
            )
            .when(!discovered.is_empty(), |c| c.child(col().gap(px(6.)).child(section_label(t("mcp.in_agents"), cx)).child(muted(t("mcp.in_agents_hint"), cx)).child(card(cx).px(px(12.)).py(px(4.)).children(discovered))))
            .when(!repo.is_empty(), |c| c.child(col().gap(px(6.)).child(section_label(t("mcp.from_repo"), cx)).child(muted(t("mcp.from_repo_hint"), cx)).child(card(cx).px(px(12.)).py(px(4.)).children(repo))))
            .into_any_element()
    }
}

impl Render for McpSettings {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        match &self.view {
            View::List => self.list_view(window, cx),
            View::Add => self.add_view(cx),
            View::Server(id) => {
                let id = id.clone();
                self.server_page(&id, window, cx)
            }
        }
    }
}
