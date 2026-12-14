//! Settings → Agents → Accounts: AI Provider Accounts for Claude Code,
//! Codex and Antigravity ([`cosmo_core::accounts`]).
//!
//! Each provider lists **System default** (the normal login) and the saved
//! accounts; **Use** makes one active for new sessions (running ones keep
//! theirs). **Add account** makes an isolated account and opens the
//! sign-in panel (`agent_login`) where the agent's own login runs in that
//! account's folder; **Sign in** does that again later. **Switch accounts automatically** moves a session
//! that hits a usage limit to the next eligible account (off by default;
//! turning it on asks first).
//!
//! The Rust half of the Accounts block in `ui/settings/agents.js`.

use super::settings::tone;
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::accounts::{self, Account, Provider};
use gpui_kit::*;
use serde::Deserialize;
use serde_json::{Value, json};

pub struct AccountsSettings {
    state: Entity<AppState>,
    /// "Switch accounts automatically" waits for the user's yes.
    confirm_auto: bool,
    /// An account waiting for Remove to be confirmed.
    removing: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum AccountsOp {
    Add { provider: String },
    Use { provider: String, id: Option<String> },
    SignIn { id: String },
    SignOut { id: String },
    AskRemove { id: String },
    Remove { id: String },
    Auto,
    AutoYes,
    AutoCancel,
}

impl AccountsSettings {
    pub fn new(state: Entity<AppState>) -> Self {
        Self { state, confirm_auto: false, removing: None }
    }

    fn update(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut accounts::Accounts)) {
        if let Err(e) = accounts::update(f) {
            self.state.update(cx, |s, _| s.toast(format!("{e:#}"), true));
        }
        cx.notify();
    }

    fn add(&mut self, provider: Provider, cx: &mut Context<Self>) {
        match accounts::update(|a| a.add(provider, "")) {
            Ok(account) => self.sign_in(&account, cosmo_core::agent_auth::Action::Login, cx),
            Err(e) => self.state.update(cx, |s, _| s.toast(format!("{e:#}"), true)),
        }
        cx.notify();
    }

    /// The agent's own login in Cosmo's sign-in panel, in the account's
    /// folder (`agent_login`).
    fn sign_in(&mut self, account: &Account, action: cosmo_core::agent_auth::Action, cx: &mut Context<Self>) {
        let settings = self.state.read(cx).config.provider(account.provider.agent());
        super::agent_login::open(
            super::agent_login::LoginRequest {
                kind: account.provider.agent(),
                account: Some(account.id.clone()),
                account_label: Some(account.label.clone()),
                action,
                settings,
            },
            cx,
        );
    }

    fn remove(&mut self, id: &str, cx: &mut Context<Self>) {
        self.removing = None;
        let all = accounts::get();
        let Some(account) = all.get(id).cloned() else { return };
        let home = accounts::home(&account);
        self.update(cx, |a| {
            a.remove(&account.id);
        });
        if let Err(e) = accounts::delete_home(&home) {
            self.state.update(cx, |s, _| s.toast(format!("{e:#}"), true));
        }
    }

    fn provider_snapshot(&self, provider: Provider, all: &accounts::Accounts) -> Value {
        let now = cosmo_core::model::now();
        let active = all.active(provider).map(|a| a.id.clone());
        let lane = |id: Option<&str>, label: String| {
            let cooling = all.cooldowns.get(&accounts::lane_key(provider, id)).copied().filter(|u| *u > now);
            json!({
                "ix": id.unwrap_or("system"),
                "id": id,
                "label": label,
                "active": active.as_deref() == id,
                "cooling": cooling.map(|u| tf("accounts.on_limit", &[("time", &cosmo_core::session::limits::clock(u))])),
            })
        };
        let mut lanes = vec![lane(None, t("accounts.system_default"))];
        // The System default shows its folder.
        let folder = match provider {
            Provider::Antigravity => provider.system_home().join(".gemini"),
            _ => provider.system_home(),
        };
        lanes[0]["folder"] = json!(home_short(&folder));
        for a in all.of(provider) {
            let home = accounts::home(a);
            let signed = accounts::signed_in(a, &home);
            let email = match provider {
                Provider::Claude => accounts::claude_email(&home),
                // Antigravity's status check names the account.
                Provider::Antigravity => cosmo_core::agent_auth::cached(provider.agent(), Some(&a.id)).and_then(|s| s.who),
                Provider::Codex => None,
            };
            let label = match email {
                Some(e) if e != a.label => format!("{} · {e}", a.label),
                _ => a.label.clone(),
            };
            let mut l = lane(Some(&a.id), label);
            l["account"] = json!(true);
            l["signed_in"] = json!(signed);
            l["status"] = json!(if signed { t("accounts.signed_in") } else { t("accounts.not_signed_in") });
            l["status_tone"] = json!(tone(if signed { Tone::Ok } else { Tone::Neutral }));
            l["removing"] = json!(self.removing.as_deref() == Some(a.id.as_str()));
            lanes.push(l);
        }
        json!({
            "key": provider.key(),
            "agent": provider.agent().id(),
            "title": tf("accounts.title", &[("agent", provider.agent().label())]),
            "lanes": lanes,
        })
    }

    pub fn snapshot(&self, cx: &App) -> Value {
        let all = accounts::get();
        self.check_antigravity(&all, cx);
        json!({
            "auto": all.auto_switch,
            "confirm_auto": self.confirm_auto,
            "providers": Provider::here().map(|p| self.provider_snapshot(p, &all)).collect::<Vec<_>>(),
        })
    }

    /// Antigravity names no sign-in file: its saved accounts are checked
    /// with `agy login --status` in their homes, once each (the sign-in
    /// panel checks again when it closes).
    fn check_antigravity(&self, all: &accounts::Accounts, cx: &App) {
        use cosmo_core::agent_auth::{self as auth, Probe};
        let kind = Provider::Antigravity.agent();
        let settings = self.state.read(cx).config.provider(kind);
        for a in all.of(Provider::Antigravity) {
            if auth::cached(kind, Some(&a.id)).is_none() && !auth::checking(kind, Some(&a.id)) {
                let home = accounts::home(a);
                if let Err(e) = accounts::prepare_home(a, &home, &Provider::Antigravity.system_home()) {
                    cosmo_core::store::log_warn(&format!("account {}: {e:#}", a.label));
                    continue;
                }
                auth::refresh(Probe::new(kind, &settings, Some(&a.id), false));
            }
        }
    }

    pub fn act(&mut self, op: AccountsOp, cx: &mut Context<Self>) {
        use cosmo_core::agent_auth::Action;
        let provider = |key: &str| Provider::here().find(|p| p.key() == key);
        let account = |id: &str| accounts::get().get(id).cloned();
        match op {
            AccountsOp::Add { provider: p } => {
                if let Some(p) = provider(&p) {
                    self.add(p, cx);
                }
            }
            AccountsOp::Use { provider: p, id } => {
                if let Some(p) = provider(&p) {
                    self.update(cx, |a| a.set_active(p, id.as_deref()));
                }
            }
            AccountsOp::SignIn { id } => {
                if let Some(a) = account(&id) {
                    self.sign_in(&a, Action::Login, cx);
                }
            }
            AccountsOp::SignOut { id } => {
                if let Some(a) = account(&id) {
                    self.sign_in(&a, Action::Logout, cx);
                }
            }
            AccountsOp::AskRemove { id } => self.removing = Some(id),
            AccountsOp::Remove { id } => self.remove(&id, cx),
            AccountsOp::Auto => {
                if accounts::get().auto_switch {
                    self.update(cx, |a| a.auto_switch = false);
                } else {
                    // Ask before switching accounts automatically.
                    self.confirm_auto = true;
                }
            }
            AccountsOp::AutoYes => {
                self.confirm_auto = false;
                self.update(cx, |a| a.auto_switch = true);
            }
            AccountsOp::AutoCancel => self.confirm_auto = false,
        }
        cx.notify();
    }
}

/// `~/…` for a folder under the home folder.
fn home_short(path: &std::path::Path) -> String {
    match dirs_home().and_then(|h| path.strip_prefix(&h).ok().map(|r| r.to_path_buf())) {
        Some(rest) => format!("~/{}", rest.display().to_string().replace('\\', "/")),
        None => path.display().to_string(),
    }
}

fn dirs_home() -> Option<std::path::PathBuf> {
    cosmo_core::home::dir()
}
