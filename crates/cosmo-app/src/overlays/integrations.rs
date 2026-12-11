//! Settings → Integrations: connect Linear (personal API token),
//! Jira sites (Cloud: site URL, optional Atlassian email, API token;
//! Server / Data Center: base URL, personal access token or username +
//! password), GitLab (a token, or the signed-in `glab`), Bitbucket Cloud
//! (email + API token, or an access token), Azure DevOps (personal access
//! token) and Gitea (base URL + token).
//!
//! **Test connection** verifies without saving; **Connect** verifies, then
//! keeps the token in the OS keychain (never in a file) and the rest in
//! `integrations.json`; **Disconnect** forgets both. See
//! `cosmo_core::integrations`.

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::integrations::{self as integ, Auth, Connection, Credential, Integrations, Keychain, Provider, Ureq};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::InputState;
use gpui_kit::*;

/// The icon of a provider.
pub fn provider_icon(p: Provider) -> IconName {
    match p {
        Provider::Linear => IconName::ListTodo,
        Provider::Jira => IconName::Layers,
        Provider::GitLab => IconName::GitMerge,
        Provider::Bitbucket => IconName::Box,
        Provider::AzureDevOps => IconName::Cloud,
        Provider::Gitea => IconName::Server,
    }
}

static OPEN_NEXT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// The next Settings opens on Integrations (a source's Connect button).
pub fn open_next() {
    OPEN_NEXT.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Was Integrations asked for (once)?
pub fn take_open_next() -> bool {
    OPEN_NEXT.swap(false, std::sync::atomic::Ordering::Relaxed)
}

/// Words Settings search finds this pane by.
const SEARCH_WORDS: &[&str] = &["Linear", "Jira", "GitLab", "Bitbucket", "Azure DevOps", "Gitea", "token", "integrations"];

#[derive(Clone, Debug, PartialEq, Eq)]
enum Outcome {
    Busy,
    Ok(String),
    Failed(String),
}

pub struct IntegrationsSettings {
    _state: Entity<AppState>,
    pub query: String,
    all: Integrations,
    /// The provider whose connect form is open.
    open: Option<Provider>,
    /// Jira: Server / Data Center instead of Cloud.
    jira_server: bool,
    /// GitLab: use the signed-in `glab` instead of a token.
    gitlab_cli: bool,
    url: Entity<InputState>,
    email: Entity<InputState>,
    token: Entity<InputState>,
    outcome: Option<(Provider, Outcome)>,
}

impl IntegrationsSettings {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self {
            _state: state,
            query: String::new(),
            all: Integrations::load(),
            open: None,
            jira_server: false,
            gitlab_cli: false,
            url: cx.new(|cx| InputState::new(window, cx)),
            email: cx.new(|cx| InputState::new(window, cx)),
            token: cx.new(|cx| InputState::new(window, cx).masked(true)),
            outcome: None,
        }
    }

    fn open_form(&mut self, p: Provider, window: &mut Window, cx: &mut Context<Self>) {
        self.open = Some(p);
        self.outcome = None;
        let (url_ph, email_ph, token_ph) = match p {
            Provider::Linear => (String::new(), String::new(), t("int.linear_token_ph")),
            Provider::Jira => (t("int.jira_url_ph"), t("int.jira_email_ph"), t("int.jira_token_ph")),
            Provider::GitLab => (t("int.gitlab_url_ph"), String::new(), t("int.gitlab_token_ph")),
            Provider::Bitbucket => (String::new(), t("int.bitbucket_email_ph"), t("int.bitbucket_token_ph")),
            Provider::AzureDevOps => (t("int.azure_url_ph"), String::new(), t("int.azure_token_ph")),
            Provider::Gitea => (t("int.gitea_url_ph"), String::new(), t("int.gitea_token_ph")),
        };
        for (input, ph) in [(&self.url, url_ph), (&self.email, email_ph), (&self.token, token_ph)] {
            input.update(cx, |s, cx| {
                s.set_value("", window, cx);
                s.set_placeholder(ph, window, cx);
            });
        }
        let h = if matches!(p, Provider::Linear | Provider::Bitbucket) { self.token.read(cx).focus_handle(cx) } else { self.url.read(cx).focus_handle(cx) };
        window.focus(&h, cx);
        cx.notify();
    }

    /// The form as a credential.
    fn credential(&self, p: Provider, cx: &App) -> Credential {
        let url = self.url.read(cx).value().trim().to_string();
        let email = self.email.read(cx).value().trim().to_string();
        let secret = self.token.read(cx).value().trim().to_string();
        let mut conn = Connection { provider: Some(p), ..Default::default() };
        match p {
            Provider::Linear => {}
            Provider::Jira => {
                conn.url = integ::normalize_url(&url).unwrap_or(url);
                conn.server = self.jira_server;
                conn.email = email;
                conn.auth = if conn.email.is_empty() { Auth::Token } else { Auth::Basic };
            }
            Provider::GitLab => {
                conn.url = integ::normalize_url(&url).filter(|u| u != "https://gitlab.com").unwrap_or_default();
                conn.auth = if self.gitlab_cli { Auth::Cli } else { Auth::Token };
            }
            Provider::Bitbucket => {
                conn.email = email;
                conn.auth = if conn.email.is_empty() { Auth::Token } else { Auth::Basic };
            }
            Provider::AzureDevOps => {
                // An organization URL only matters for Azure DevOps Server.
                conn.url = integ::normalize_url(&url).filter(|u| !u.contains("dev.azure.com") && !u.contains("visualstudio.com")).unwrap_or_default();
            }
            Provider::Gitea => conn.url = integ::normalize_url(&url).unwrap_or(url),
        }
        Credential { conn, secret }
    }

    fn ready(&self, p: Provider, cx: &App) -> bool {
        let c = self.credential(p, cx);
        let needs_url = matches!(p, Provider::Jira | Provider::Gitea);
        (c.conn.auth == Auth::Cli || !c.secret.is_empty()) && (!needs_url || integ::normalize_url(&c.conn.url).is_some())
    }

    /// Test (verify only) or Connect (verify, then save).
    fn run(&mut self, p: Provider, save: bool, window: &mut Window, cx: &mut Context<Self>) {
        if !self.ready(p, cx) || matches!(self.outcome, Some((_, Outcome::Busy))) {
            return;
        }
        let cred = self.credential(p, cx);
        self.outcome = Some((p, Outcome::Busy));
        cx.notify();
        let job = blocking(cx, move || if save { integ::connect(&Ureq, &Keychain, &cred).map(|c| c.account) } else { integ::verify(&Ureq, &cred).map(|(a, _)| a) });
        let token = self.token.clone();
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or(Err(integ::Error::Network("interrupted".into())));
            let _ = this.update_in(cx, |this, window, cx| {
                match res {
                    Ok(account) => {
                        let who = if account.is_empty() { p.label().to_string() } else { account };
                        this.outcome = Some((p, Outcome::Ok(if save { tf("int.connected_as", &[("account", &who)]) } else { tf("int.test_ok", &[("account", &who)]) })));
                        if save {
                            this.all = Integrations::load();
                            this.open = None;
                            token.update(cx, |s, cx| s.set_value("", window, cx));
                        }
                    }
                    Err(e) => this.outcome = Some((p, Outcome::Failed(e.message()))),
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn disconnect(&mut self, slot: String, cx: &mut Context<Self>) {
        let job = blocking(cx, move || integ::disconnect(&Keychain, &slot));
        cx.spawn(async move |this, cx| {
            let _ = job.await;
            let _ = this.update(cx, |this, cx| {
                this.all = Integrations::load();
                this.outcome = None;
                cx.notify();
            });
        })
        .detach();
    }

    fn visible(&self, p: Provider) -> bool {
        let q = self.query.trim().to_lowercase();
        q.is_empty() || p.label().to_lowercase().contains(&q) || t("settings.integrations").to_lowercase().contains(&q) || SEARCH_WORDS.iter().any(|w| w.to_lowercase().contains(&q))
    }

    fn form(&self, p: Provider, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let pp = pal(cx);
        let field_row = |label: String, input: &Entity<InputState>, window: &Window, cx: &App| {
            row().gap(px(12.)).child(div().w(px(150.)).flex_none().text_size(px(12.)).text_color(pal(cx).fg2).child(label)).child(div().flex_1().child(text_field(input, is_focused(input, window, cx), cx)))
        };
        let mut c = col().gap(px(10.)).p(px(12.)).rounded(px(8.)).border_1().border_color(pp.line).bg(pp.bg_side);
        match p {
            Provider::Jira => {
                let kind = segmented(cx)
                    .child(seg("jira-cloud", t("int.jira_cloud"), !self.jira_server, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.jira_server = false;
                        cx.notify();
                    })))
                    .child(seg("jira-server", t("int.jira_server"), self.jira_server, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.jira_server = true;
                        cx.notify();
                    })));
                c = c.child(kind);
                c = c.child(field_row(t(if self.jira_server { "int.jira_base_url" } else { "int.jira_site_url" }), &self.url, window, cx));
                c = c.child(field_row(t(if self.jira_server { "int.jira_username" } else { "int.jira_email" }), &self.email, window, cx));
                c = c.child(field_row(t(if self.jira_server { "int.jira_pat_or_password" } else { "int.jira_api_token" }), &self.token, window, cx));
                c = c.child(muted(t(if self.jira_server { "int.jira_server_hint" } else { "int.jira_cloud_hint" }), cx).text_size(px(12.)));
            }
            Provider::GitLab => {
                let kind = segmented(cx)
                    .child(seg("gl-token", t("int.gitlab_token"), !self.gitlab_cli, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.gitlab_cli = false;
                        cx.notify();
                    })))
                    .child(seg("gl-cli", t("int.gitlab_glab"), self.gitlab_cli, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.gitlab_cli = true;
                        cx.notify();
                    })));
                c = c.child(kind).child(field_row(t("int.gitlab_url"), &self.url, window, cx));
                if !self.gitlab_cli {
                    c = c.child(field_row(t("int.token"), &self.token, window, cx));
                }
                c = c.child(muted(t(if self.gitlab_cli { "int.gitlab_glab_hint" } else { "int.gitlab_hint" }), cx).text_size(px(12.)));
            }
            Provider::Linear => {
                c = c.child(field_row(t("int.api_key"), &self.token, window, cx)).child(muted(t("int.linear_hint"), cx).text_size(px(12.)));
            }
            Provider::Bitbucket => {
                c = c.child(field_row(t("int.bitbucket_email"), &self.email, window, cx)).child(field_row(t("int.token"), &self.token, window, cx)).child(muted(t("int.bitbucket_hint"), cx).text_size(px(12.)));
            }
            Provider::AzureDevOps => {
                c = c.child(field_row(t("int.azure_url"), &self.url, window, cx)).child(field_row(t("int.token"), &self.token, window, cx)).child(muted(t("int.azure_hint"), cx).text_size(px(12.)));
            }
            Provider::Gitea => {
                c = c.child(field_row(t("int.gitea_url"), &self.url, window, cx)).child(field_row(t("int.token"), &self.token, window, cx)).child(muted(t("int.gitea_hint"), cx).text_size(px(12.)));
            }
        }
        let ready = self.ready(p, cx);
        let busy_now = matches!(self.outcome, Some((q, Outcome::Busy)) if q == p);
        let id = p.id();
        let actions = row()
            .gap(px(8.))
            .children(match &self.outcome {
                Some((q, o)) if *q == p => Some(match o {
                    Outcome::Busy => busy(t("int.checking"), cx).into_any_element(),
                    Outcome::Ok(m) => row().gap(px(6.)).child(ico(IconName::CircleCheck, 13., pp.st_done)).child(div().text_size(px(12.)).text_color(pp.fg2).child(m.clone())).into_any_element(),
                    Outcome::Failed(m) => row().min_w_0().gap(px(6.)).child(ico(IconName::CircleAlert, 13., pp.st_err)).child(div().min_w_0().text_size(px(12.)).text_color(pp.st_err).whitespace_normal().child(m.clone())).into_any_element(),
                }),
                _ => None,
            })
            .child(div().flex_1())
            .child(btn(SharedString::from(format!("int-cancel-{id}")), t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                this.open = None;
                this.outcome = None;
                cx.notify();
            })))
            .child(btn(SharedString::from(format!("int-test-{id}")), t("int.test"), Btn::Secondary, true, cx).when(!ready || busy_now, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, window, cx| this.run(p, false, window, cx))))
            .child(btn(SharedString::from(format!("int-connect-{id}")), t("int.connect"), Btn::Primary, true, cx).when(!ready || busy_now, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, window, cx| this.run(p, true, window, cx))));
        c.child(actions).into_any_element()
    }

    fn provider_block(&self, p: Provider, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let pp = pal(cx);
        let conns: Vec<Connection> = self.all.all(p).into_iter().cloned().collect();
        let id = p.id();
        let mut c = col().px(px(24.)).py(px(14.)).gap(px(10.)).border_b_1().border_color(pp.line);
        let status = if conns.is_empty() { tag(t("int.not_connected"), Tone::Neutral, cx) } else { tag(t("int.connected"), Tone::Ok, cx) };
        let can_add = conns.is_empty() || p == Provider::Jira || p == Provider::GitLab || p == Provider::Gitea;
        c = c.child(
            row()
                .gap(px(10.))
                .child(ico(provider_icon(p), 16., pp.fg2))
                .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(pp.fg).child(p.label()))
                .child(status)
                .child(div().flex_1())
                .when(self.open != Some(p) && can_add, |d| {
                    d.child(btn(SharedString::from(format!("int-open-{id}")), t(if conns.is_empty() { "int.connect_ellipsis" } else { "int.add_another" }), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.open_form(p, window, cx))))
                }),
        );
        for (i, conn) in conns.iter().enumerate() {
            let slot = conn.slot();
            let place = if conn.url.is_empty() { String::new() } else { integ::host_of(&conn.url) };
            let how = match conn.auth {
                Auth::Cli => "glab".to_string(),
                _ if p == Provider::Jira && conn.server => t("int.jira_server"),
                _ if p == Provider::Jira => t("int.jira_cloud"),
                _ => String::new(),
            };
            let line = [conn.account.clone(), place, how].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
            c = c.child(
                row()
                    .gap(px(8.))
                    .pl(px(26.))
                    .child(ico(IconName::CircleCheck, 12., pp.st_done))
                    .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(pp.fg2).child(line))
                    .child(btn(SharedString::from(format!("int-off-{id}-{i}")), t("int.disconnect"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.disconnect(slot.clone(), cx)))),
            );
        }
        if self.open == Some(p) {
            c = c.child(self.form(p, window, cx));
        } else if let Some((q, Outcome::Ok(m))) = &self.outcome
            && *q == p
        {
            c = c.child(row().pl(px(26.)).gap(px(6.)).child(div().text_size(px(12.)).text_color(pp.fg3).child(m.clone())));
        }
        c.into_any_element()
    }
}

impl Render for IntegrationsSettings {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let blocks: Vec<AnyElement> = Provider::ALL.into_iter().filter(|pr| self.visible(*pr)).map(|pr| self.provider_block(pr, window, cx)).collect();
        col()
            .child(div().px(px(24.)).pt(px(14.)).pb(px(6.)).text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("int.intro")))
            .children(blocks)
    }
}
