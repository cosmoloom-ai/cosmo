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
//!
//! The Rust half of `ui/settings/integrations.js`: the form's fields (the
//! token never enters the script), the checks, a `snapshot` and an `act`.

use crate::state::AppState;
use crate::ui::*;
use cosmo_core::integrations::{self as integ, Auth, Connection, Credential, Integrations, Keychain, Provider, Ureq};
use gpui_kit::assets::IconName;
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};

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

/// The same icon as the script names it.
fn icon_name(p: Provider) -> &'static str {
    match p {
        Provider::Linear => "list-todo",
        Provider::Jira => "layers",
        Provider::GitLab => "git-merge",
        Provider::Bitbucket => "box",
        Provider::AzureDevOps => "cloud",
        Provider::Gitea => "server",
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

#[derive(Clone, Debug, PartialEq, Eq)]
enum Outcome {
    Busy,
    Ok(String),
    Failed(String),
}

pub struct IntegrationsSettings {
    all: Integrations,
    /// The provider whose connect form is open.
    open: Option<Provider>,
    /// Jira: Server / Data Center instead of Cloud.
    jira_server: bool,
    /// GitLab: use the signed-in `glab` instead of a token.
    gitlab_cli: bool,
    /// The form's text as typed (it comes from the script on each change).
    url: String,
    email: String,
    token: String,
    /// Bumped when the form's fields clear (and the first takes the keyboard).
    rev: u64,
    outcome: Option<(Provider, Outcome)>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum IntegrationsOp {
    Open { p: String },
    Cancel,
    JiraServer { on: bool },
    GitlabCli { on: bool },
    Test { p: String },
    Connect { p: String },
    Disconnect { slot: String },
    /// The form's fields as typed: `field` = url | email | token.
    Text { field: String, text: String },
}

impl IntegrationsSettings {
    pub fn new(_state: Entity<AppState>) -> Self {
        Self { all: Integrations::load(), open: None, jira_server: false, gitlab_cli: false, url: String::new(), email: String::new(), token: String::new(), rev: 0, outcome: None }
    }

    fn open_form(&mut self, p: Provider, cx: &mut Context<Self>) {
        self.open = Some(p);
        self.outcome = None;
        self.url.clear();
        self.email.clear();
        self.token.clear();
        self.rev += 1;
        cx.notify();
    }

    /// The placeholders of the form's fields (url, email, token).
    fn placeholders(p: Provider) -> (String, String, String) {
        match p {
            Provider::Linear => (String::new(), String::new(), t("int.linear_token_ph")),
            Provider::Jira => (t("int.jira_url_ph"), t("int.jira_email_ph"), t("int.jira_token_ph")),
            Provider::GitLab => (t("int.gitlab_url_ph"), String::new(), t("int.gitlab_token_ph")),
            Provider::Bitbucket => (String::new(), t("int.bitbucket_email_ph"), t("int.bitbucket_token_ph")),
            Provider::AzureDevOps => (t("int.azure_url_ph"), String::new(), t("int.azure_token_ph")),
            Provider::Gitea => (t("int.gitea_url_ph"), String::new(), t("int.gitea_token_ph")),
        }
    }

    /// The form as a credential.
    fn credential(&self, p: Provider) -> Credential {
        let url = self.url.trim().to_string();
        let email = self.email.trim().to_string();
        let secret = self.token.trim().to_string();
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

    fn ready(&self, p: Provider) -> bool {
        let c = self.credential(p);
        let needs_url = matches!(p, Provider::Jira | Provider::Gitea);
        (c.conn.auth == Auth::Cli || !c.secret.is_empty()) && (!needs_url || integ::normalize_url(&c.conn.url).is_some())
    }

    /// Test (verify only) or Connect (verify, then save).
    fn run(&mut self, p: Provider, save: bool, cx: &mut Context<Self>) {
        if !self.ready(p) || matches!(self.outcome, Some((_, Outcome::Busy))) {
            return;
        }
        let cred = self.credential(p);
        self.outcome = Some((p, Outcome::Busy));
        cx.notify();
        let job = blocking(cx, move || if save { integ::connect(&Ureq, &Keychain, &cred).map(|c| c.account) } else { integ::verify(&Ureq, &cred).map(|(a, _)| a) });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or(Err(integ::Error::Network("interrupted".into())));
            let _ = this.update(cx, |this, cx| {
                match res {
                    Ok(account) => {
                        let who = if account.is_empty() { p.label().to_string() } else { account };
                        this.outcome = Some((p, Outcome::Ok(if save { tf("int.connected_as", &[("account", &who)]) } else { tf("int.test_ok", &[("account", &who)]) })));
                        if save {
                            this.all = Integrations::load();
                            this.open = None;
                            this.token.clear();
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

    /// The open form: its kind switch, its fields (by name), the hint, and
    /// how far a check got.
    fn form_snapshot(&self, p: Provider) -> Value {
        let (url_ph, email_ph, token_ph) = Self::placeholders(p);
        let row = |label: &str, field: &str| {
            let placeholder = match field {
                "url" => &url_ph,
                "email" => &email_ph,
                _ => &token_ph,
            };
            json!({ "label": t(label), "field": field, "placeholder": placeholder })
        };
        let server = self.jira_server;
        let (rows, hint) = match p {
            Provider::Jira => (
                vec![
                    row(if server { "int.jira_base_url" } else { "int.jira_site_url" }, "url"),
                    row(if server { "int.jira_username" } else { "int.jira_email" }, "email"),
                    row(if server { "int.jira_pat_or_password" } else { "int.jira_api_token" }, "token"),
                ],
                if server { "int.jira_server_hint" } else { "int.jira_cloud_hint" },
            ),
            Provider::GitLab => {
                let mut rows = vec![row("int.gitlab_url", "url")];
                if !self.gitlab_cli {
                    rows.push(row("int.token", "token"));
                }
                (rows, if self.gitlab_cli { "int.gitlab_glab_hint" } else { "int.gitlab_hint" })
            }
            Provider::Linear => (vec![row("int.api_key", "token")], "int.linear_hint"),
            Provider::Bitbucket => (vec![row("int.bitbucket_email", "email"), row("int.token", "token")], "int.bitbucket_hint"),
            Provider::AzureDevOps => (vec![row("int.azure_url", "url"), row("int.token", "token")], "int.azure_hint"),
            Provider::Gitea => (vec![row("int.gitea_url", "url"), row("int.token", "token")], "int.gitea_hint"),
        };
        let outcome = match &self.outcome {
            Some((q, o)) if *q == p => Some(match o {
                Outcome::Busy => json!({ "kind": "busy", "text": t("int.checking") }),
                Outcome::Ok(m) => json!({ "kind": "ok", "text": m }),
                Outcome::Failed(m) => json!({ "kind": "err", "text": m }),
            }),
            _ => None,
        };
        json!({
            "jira_server": server,
            "gitlab_cli": self.gitlab_cli,
            "rows": rows,
            "hint": t(hint),
            "ready": self.ready(p),
            "rev": self.rev,
            "first": if matches!(p, Provider::Linear | Provider::Bitbucket) { "token" } else { "url" },
            "busy": matches!(self.outcome, Some((q, Outcome::Busy)) if q == p),
            "outcome": outcome,
        })
    }

    pub fn snapshot(&self, _cx: &App) -> Value {
        let providers: Vec<Value> = Provider::ALL
            .into_iter()
            .map(|p| {
                let conns: Vec<&Connection> = self.all.all(p).into_iter().collect();
                let lines: Vec<Value> = conns
                    .iter()
                    .map(|conn| {
                        let place = if conn.url.is_empty() { String::new() } else { integ::host_of(&conn.url) };
                        let how = match conn.auth {
                            Auth::Cli => "glab".to_string(),
                            _ if p == Provider::Jira && conn.server => t("int.jira_server"),
                            _ if p == Provider::Jira => t("int.jira_cloud"),
                            _ => String::new(),
                        };
                        json!({ "line": vec![conn.account.clone(), place, how].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · "), "slot": conn.slot() })
                    })
                    .collect();
                let open = self.open == Some(p);
                let note = match &self.outcome {
                    Some((q, Outcome::Ok(m))) if *q == p && !open => Some(m.clone()),
                    _ => None,
                };
                json!({
                    "id": p.id(),
                    "label": p.label(),
                    "icon": icon_name(p),
                    "connected": !conns.is_empty(),
                    "add": if conns.is_empty() { Some(t("int.connect_ellipsis")) } else if matches!(p, Provider::Jira | Provider::GitLab | Provider::Gitea) { Some(t("int.add_another")) } else { None },
                    "conns": lines,
                    "form": open.then(|| self.form_snapshot(p)),
                    "note": note,
                })
            })
            .collect();
        json!({ "providers": providers })
    }

    pub fn act(&mut self, op: IntegrationsOp, cx: &mut Context<Self>) {
        let provider = |id: &str| Provider::ALL.into_iter().find(|p| p.id() == id);
        match op {
            IntegrationsOp::Open { p } => {
                if let Some(p) = provider(&p) {
                    self.open_form(p, cx);
                }
            }
            IntegrationsOp::Cancel => {
                self.open = None;
                self.outcome = None;
            }
            IntegrationsOp::JiraServer { on } => self.jira_server = on,
            IntegrationsOp::GitlabCli { on } => self.gitlab_cli = on,
            IntegrationsOp::Test { p } => {
                if let Some(p) = provider(&p) {
                    self.run(p, false, cx);
                }
            }
            IntegrationsOp::Connect { p } => {
                if let Some(p) = provider(&p) {
                    self.run(p, true, cx);
                }
            }
            IntegrationsOp::Disconnect { slot } => self.disconnect(slot, cx),
            IntegrationsOp::Text { field, text } => match field.as_str() {
                "url" => self.url = text,
                "email" => self.email = text,
                "token" => self.token = text,
                _ => {}
            },
        }
        cx.notify();
    }
}
