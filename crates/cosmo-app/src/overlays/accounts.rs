//! Settings → Agents → Accounts: AI Provider Accounts for Claude Code
//! and Codex ([`cosmo_core::accounts`]).
//!
//! Each provider lists **System default** (the normal login) and the saved
//! accounts; **Use** makes one active for new sessions (running ones keep
//! theirs). **Add account** makes an isolated account and opens the
//! sign-in panel (`agent_login`) where the agent's own login runs in that
//! account's folder; **Sign in** does that again later. **Switch accounts automatically** moves a session
//! that hits a usage limit to the next eligible account (off by default;
//! turning it on asks first).

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::accounts::{self, Account, Provider};
use gpui_kit::assets::IconName;
use gpui_kit::*;

pub struct AccountsSettings {
    state: Entity<AppState>,
    pub query: String,
    /// "Switch accounts automatically" waits for the user's yes.
    confirm_auto: bool,
    /// An account waiting for Remove to be confirmed.
    removing: Option<String>,
}

impl AccountsSettings {
    pub fn new(state: Entity<AppState>) -> Self {
        Self { state, query: String::new(), confirm_auto: false, removing: None }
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

    fn provider_block(&self, provider: Provider, all: &accounts::Accounts, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let now = cosmo_core::model::now();
        let active = all.active(provider).map(|a| a.id.clone());
        let key = provider.key();
        let lane = |id: Option<&str>, label: String, detail: Option<(String, Tone)>, account: Option<Account>, cx: &mut Context<Self>| {
            let on = active.as_deref() == id;
            let ix = id.unwrap_or("system").to_string();
            let cooling = all.cooldowns.get(&accounts::lane_key(provider, id)).copied().filter(|u| *u > now);
            let target = id.map(str::to_string);
            let mut r = row()
                .h(px(40.))
                .px(px(12.))
                .gap(px(10.))
                .rounded(px(8.))
                .when(on, |d| d.bg(p.active))
                .child(ico(if id.is_some() { IconName::UserRound } else { IconName::CircleUser }, 14., p.fg3))
                .child(div().flex_none().max_w(px(300.)).truncate().text_size(px(13.)).text_color(p.fg).child(label))
                // The System default shows its folder; a saved account its sign-in.
                .map(|d| match (id, detail) {
                    (None, Some((folder, _))) => d.child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_size(px(11.)).text_color(p.fg3).child(folder)),
                    (_, Some((text, tone))) => d.child(div().flex_1()).child(tag(text, tone, cx)),
                    (_, None) => d.child(div().flex_1()),
                })
                .children(cooling.map(|u| tag(tf("accounts.on_limit", &[("time", &cosmo_core::session::limits::clock(u))]), Tone::Err, cx)));
            if on {
                r = r.child(tag(t("accounts.active"), Tone::Accent, cx));
            } else {
                r = r.child(btn(SharedString::from(format!("acct-use-{key}-{ix}")), t("accounts.use"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    let target = target.clone();
                    this.update(cx, |a| a.set_active(provider, target.as_deref()));
                })));
            }
            if let Some(acc) = account {
                let (acc2, id2) = (acc.clone(), acc.id.clone());
                r = r.child(icon_button_sized(SharedString::from(format!("acct-login-{ix}")), IconName::LogIn, t("accounts.sign_in"), 26., 13., cx).on_click(cx.listener(move |this, _, _, cx| this.sign_in(&acc2, cosmo_core::agent_auth::Action::Login, cx))));
                if accounts::signed_in(&acc, &accounts::home(&acc)) {
                    let acc4 = acc.clone();
                    r = r.child(icon_button_sized(SharedString::from(format!("acct-logout-{ix}")), IconName::LogOut, t("login.sign_out"), 26., 13., cx).on_click(cx.listener(move |this, _, _, cx| this.sign_in(&acc4, cosmo_core::agent_auth::Action::Logout, cx))));
                }
                if self.removing.as_deref() == Some(acc.id.as_str()) {
                    r = r.child(btn(SharedString::from(format!("acct-rm-yes-{ix}")), t("accounts.remove_confirm"), Btn::Danger, true, cx).on_click(cx.listener(move |this, _, _, cx| this.remove(&id2, cx))));
                } else {
                    let id3 = acc.id.clone();
                    r = r.child(icon_button_sized(SharedString::from(format!("acct-rm-{ix}")), IconName::Trash, t("accounts.remove"), 26., 13., cx).on_click(cx.listener(move |this, _, _, cx| {
                        this.removing = Some(id3.clone());
                        cx.notify();
                    })));
                }
            }
            r.into_any_element()
        };
        let mut rows = vec![lane(None, t("accounts.system_default"), Some((home_short(&provider.system_home()), Tone::Neutral)), None, cx)];
        for a in all.of(provider) {
            let home = accounts::home(a);
            let signed = accounts::signed_in(a, &home);
            let email = (provider == Provider::Claude).then(|| accounts::claude_email(&home)).flatten();
            let label = match email {
                Some(e) if e != a.label => format!("{} · {e}", a.label),
                _ => a.label.clone(),
            };
            let detail = if signed { (t("accounts.signed_in"), Tone::Ok) } else { (t("accounts.not_signed_in"), Tone::Neutral) };
            rows.push(lane(Some(&a.id), label, Some(detail), Some(a.clone()), cx));
        }
        col()
            .px(px(24.))
            .py(px(14.))
            .gap(px(6.))
            .border_b_1()
            .border_color(p.line)
            .child(
                row()
                    .gap(px(10.))
                    .pb(px(4.))
                    .child(agent_glyph(provider.agent(), 18., cx))
                    .child(div().flex_1().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).child(tf("accounts.title", &[("agent", provider.agent().label())])))
                    .child(btn_icon(SharedString::from(format!("acct-add-{key}")), IconName::Plus, t("accounts.add"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.add(provider, cx)))),
            )
            .children(rows)
            .into_any_element()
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
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(std::path::PathBuf::from)
}

impl Render for AccountsSettings {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let q = self.query.trim().to_lowercase();
        if !q.is_empty() && ![t("accounts.section"), t("accounts.auto_switch"), "claude".into(), "codex".into(), "account".into()].iter().any(|w| w.to_lowercase().contains(&q)) {
            return div().into_any_element();
        }
        let all = accounts::get();
        let auto = all.auto_switch;
        let confirm = self.confirm_auto;
        let switch_row = row()
            .min_h(px(56.))
            .px(px(24.))
            .gap(px(16.))
            .border_b_1()
            .border_color(p.line)
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .py(px(8.))
                    .gap(px(2.))
                    .child(div().text_size(px(13.)).text_color(p.fg).child(t("accounts.auto_switch")))
                    .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("accounts.auto_switch_detail"))),
            )
            .when(confirm, |d| {
                d.child(btn("acct-auto-cancel", t("common.cancel"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.confirm_auto = false;
                    cx.notify();
                })))
                .child(btn("acct-auto-yes", t("accounts.turn_on"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.confirm_auto = false;
                    this.update(cx, |a| a.auto_switch = true);
                })))
            })
            .when(!confirm, |d| {
                d.child(switch("sw-acct-auto", auto, cx).on_click(cx.listener(move |this, _, _, cx| {
                    if auto {
                        this.update(cx, |a| a.auto_switch = false);
                    } else {
                        // Ask before switching accounts automatically.
                        this.confirm_auto = true;
                        cx.notify();
                    }
                })))
            });
        col()
            .child(
                col()
                    .px(px(24.))
                    .pt(px(18.))
                    .pb(px(10.))
                    .gap(px(4.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("accounts.section")))
                    .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("accounts.section_detail"))),
            )
            .children(Provider::ALL.map(|pr| self.provider_block(pr, &all, cx)))
            .child(switch_row)
            .into_any_element()
    }
}
