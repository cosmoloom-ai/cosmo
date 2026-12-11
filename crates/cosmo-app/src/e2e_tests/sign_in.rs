//! Signing an agent in from Settings (`overlays::agent_login`): the
//! status shows without a session, Sign in runs the agent's sign-in in
//! Cosmo's own terminal panel, the link and the device code it prints get
//! their buttons, and the status reads "Signed in as …" when it ends. The
//! agent is a fake script: no real sign-in ever runs.

use super::*;
use cosmo_core::agent_auth::{self, AuthState};

/// A fake CLI with Claude's `auth status` (JSON, exit 1 until signed in)
/// and an `auth login` that prints a link and a device code, waits for
/// Enter and then counts as signed in. Every call is recorded.
fn fake_auth_cli(dir: &Path) -> PathBuf {
    if cfg!(windows) {
        let script = dir.join("fake-auth.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n\
echo %*>> \"%~dp0auth-args.txt\"\r\n\
if \"%~1 %~2\"==\"auth status\" goto status\r\n\
if \"%~1 %~2\"==\"auth login\" goto login\r\n\
echo Not logged in\r\n\
exit /b 1\r\n\
:status\r\n\
if exist \"%~dp0signed-in\" goto yes\r\n\
echo {\"loggedIn\":false,\"authMethod\":\"none\"}\r\n\
exit /b 1\r\n\
:yes\r\n\
echo {\"loggedIn\":true,\"authMethod\":\"claude.ai\",\"email\":\"me@example.com\",\"subscriptionType\":\"max\"}\r\n\
exit /b 0\r\n\
:login\r\n\
echo To authenticate, visit https://example.com/device and enter code WXYZ-1234\r\n\
set /p ANSWER=Press Enter when done \r\n\
type nul > \"%~dp0signed-in\"\r\n\
echo Login successful\r\n\
exit /b 0\r\n",
        )
        .unwrap();
        script
    } else {
        let script = dir.join("fake-auth.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
D=\"$(dirname \"$0\")\"\n\
echo \"$*\" >> \"$D/auth-args.txt\"\n\
case \"$1 $2\" in\n\
\"auth status\")\n\
  if [ -f \"$D/signed-in\" ]; then echo '{\"loggedIn\":true,\"authMethod\":\"claude.ai\",\"email\":\"me@example.com\",\"subscriptionType\":\"max\"}'; exit 0; fi\n\
  echo '{\"loggedIn\":false,\"authMethod\":\"none\"}'; exit 1;;\n\
\"auth login\")\n\
  echo 'To authenticate, visit https://example.com/device and enter code WXYZ-1234'\n\
  printf 'Press Enter when done '\n\
  read -r A\n\
  : > \"$D/signed-in\"\n\
  echo 'Login successful'; exit 0;;\n\
esac\n\
echo 'Not logged in'; exit 1\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }
}

fn claude_status() -> Option<AuthState> {
    agent_auth::cached(AgentKind::CLAUDE_CODE, None).map(|s| s.state)
}

#[test]
fn agent_signs_in_from_settings_without_a_terminal() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-auth");
    let script = fake_auth_cli(&tools);
    let mut ui = Ui::open(config(&script, &temp("cosmo-ui-wt")), &root);

    ui.keys("ctrl-,");
    ui.click("settings.agents");
    // Read it now: a test before this one may have left an answer for
    // another script in the process-wide cache.
    ui.click("auth-check-claude_code");
    ui.wait("Claude's status, read without a session", 30, |ui| {
        ui.frame();
        claude_status() == Some(AuthState::SignedOut)
    });
    assert!(ui.bounds("auth-status-claude_code").is_some(), "the row shows the status");
    assert!(ui.bounds("auth-logout-claude_code").is_none(), "nothing to sign out of");

    // Sign in: the agent's own sign-in runs in the panel.
    ui.click("auth-login-claude_code");
    ui.wait("the sign-in panel with the link and the code", 30, |ui| ui.bounds("login-copy-code").is_some() && ui.bounds("login-open-url").is_some());
    assert!(ui.bounds("login-panel").is_some());
    ui.click("login-copy-code");
    let copied = ui.cx.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
    assert_eq!(copied, "WXYZ-1234", "Copy code copies the device code");
    ui.click("login-copy-url");
    let copied = ui.cx.read_from_clipboard().and_then(|c| c.text()).unwrap_or_default();
    assert_eq!(copied, "https://example.com/device", "the link, not the words around it");

    // Escape goes to the sign-in's terminal; it does not close Settings.
    ui.keys("escape");
    ui.frame();
    assert!(ui.bounds("login-panel").is_some() && ui.bounds("settings-resize-corner").is_some());

    // The sign-in finishes in the panel's terminal.
    ui.click("login-terminal");
    ui.keys("enter");
    ui.wait("the status to read signed in", 30, |ui| {
        ui.frame();
        agent_auth::cached(AgentKind::CLAUDE_CODE, None).is_some_and(|s| s.state == AuthState::SignedIn && s.who.as_deref() == Some("me@example.com"))
    });
    ui.click("login-done");
    assert!(ui.bounds("login-panel").is_none(), "Done closes the panel");
    assert!(ui.bounds("settings-resize-corner").is_some(), "Settings stays open");
    assert!(ui.bounds("auth-logout-claude_code").is_some(), "signed in: Sign out is offered");
    // The keyboard is Settings' again: Escape closes it.
    ui.keys("escape");
    assert!(ui.bounds("settings-resize-corner").is_none(), "Escape closes Settings after the panel");

    // Only sign-in commands ran: never an agent session.
    let calls = std::fs::read_to_string(tools.join("auth-args.txt")).unwrap_or_default();
    let allowed = ["auth status", "auth login", "login status", "status", "auth list", "whoami", "rovodev auth status", "models status --check", "--version"];
    for line in calls.lines().map(str::trim).filter(|l| !l.is_empty()) {
        assert!(allowed.contains(&line), "unexpected call `{line}` in\n{calls}");
    }
    assert!(calls.lines().any(|l| l.trim() == "auth login"));
    assert!(ui.close());
}

/// A screen that asks to sign in, in a session that ended: the chat offers
/// the same sign-in panel.
#[test]
fn chat_offers_sign_in_when_the_agent_asks_for_it() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-auth-chat");
    let script = if cfg!(windows) {
        let s = tools.join("fake-signed-out.cmd");
        std::fs::write(&s, "@echo off\r\nif \"%~1 %~2\"==\"auth status\" (echo {\"loggedIn\":false} & exit /b 1)\r\nif \"%~1 %~2\"==\"auth login\" (set /p A=wait & exit /b 0)\r\necho Invalid API key - Please run /login\r\nexit /b 1\r\n").unwrap();
        s
    } else {
        let s = tools.join("fake-signed-out.sh");
        std::fs::write(&s, "#!/bin/sh\ncase \"$1 $2\" in \"auth status\") echo '{\"loggedIn\":false}'; exit 1;; \"auth login\") read -r A; exit 0;; esac\necho 'Invalid API key - Please run /login'\nexit 1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&s, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        s
    };
    let mut ui = Ui::open(config(&script, &temp("cosmo-ui-wt")), &root);
    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session to end", 60, |ui| ui.runs().first().is_some_and(|r| !r.state.is_live()));
    ui.click("v-chat");
    ui.wait("the sign-in offer", 20, |ui| ui.bounds("chat-sign-in").is_some());
    ui.click("chat-sign-in");
    ui.wait("the sign-in panel", 20, |ui| ui.bounds("login-panel").is_some());
    ui.click("login-done");
    assert!(ui.bounds("login-panel").is_none());
    // The keyboard is the app's again: its shortcuts work.
    ui.keys("ctrl-k");
    ui.wait("the palette after the sign-in panel", 15, |ui| ui.bounds("palette").is_some());
    ui.keys("escape");
    assert!(ui.close());
}
