//! The app's side of `cosmo computer …` (computer use) and
//! `cosmo emulator …` (mobile emulator). Each request runs on its own
//! thread (UI Automation, adb and simctl block) and its answer is sent on a
//! later tick ([`finished`]).
//!
//! Computer use acts on the user's own desktop apps, so the app checks
//! before anything runs: the request must come from an agent session
//! (`COSMO_RUN_ID`) the user turned **Allow computer use** on for, in the
//! session's header ([`session_toggle`]); it is off for every session until
//! then. `capabilities` and `permissions` only describe the platform.
//!
//! This switch is the user's consent for a well-behaved agent, not a
//! security boundary: the session id comes from the caller, and agents run
//! as the same OS user with file access, so a hostile agent could name
//! another session, edit `computer-use.json`, or drive UI Automation itself.
//! (gate has the same nature: it guards the CLI path, not the OS.)

use crate::theme::pal;
use crate::ui::*;
use cosmo_core::control::{ErrorBody, Request, Response};
use gpui_kit::assets::IconName;
use gpui_kit::*;
use serde_json::Value;
use std::sync::Mutex;

static DONE: Mutex<Vec<Response>> = Mutex::new(Vec::new());

pub fn handles(method: &str) -> bool {
    method.starts_with("computer.") || method.starts_with("emulator.")
}

fn error(id: &str, code: &str, message: impl Into<String>) -> Response {
    Response { id: id.to_string(), result: None, error: Some(ErrorBody { code: code.into(), message: message.into() }) }
}

/// The gate: may this request use computer use?
pub fn gate(method: &str, params: &Value) -> Result<(), (String, String)> {
    let command = method.trim_start_matches("computer.");
    if matches!(command, "capabilities" | "permissions") {
        return Ok(());
    }
    let session = params.get("session").and_then(Value::as_str).unwrap_or_default();
    if session.is_empty() {
        return Err(("computer_use_not_allowed".into(), "computer use is only for agent sessions Cosmo started (COSMO_RUN_ID is not set)".into()));
    }
    if !cosmo_core::computer::session_allowed(session) {
        return Err((
            "computer_use_not_allowed".into(),
            "Allow computer use is off for this session; ask the user to turn it on in the session's header (the monitor button) and do not retry until they say so".into(),
        ));
    }
    Ok(())
}

/// Start a request; an immediate answer (refused) comes back at once.
pub fn start(req: &Request) -> Option<Response> {
    let (id, method, params) = (req.id.clone(), req.method.clone(), req.params.clone());
    if let Some(command) = method.strip_prefix("computer.") {
        if let Err((code, msg)) = gate(&method, &params) {
            return Some(error(&id, &code, msg));
        }
        let command = command.to_string();
        std::thread::spawn(move || {
            let mut res = cosmo_core::computer::execute(&command, &params);
            if command == "permissions"
                && let Ok(v) = res.as_mut()
            {
                let session = params.get("session").and_then(Value::as_str).unwrap_or_default();
                v["session"] = serde_json::json!({ "id": session, "allowed": cosmo_core::computer::session_allowed(session) });
            }
            push(match res {
                Ok(v) => Response::ok(&id, v),
                Err(e) => error(&id, &e.code, e.message),
            });
        });
        return None;
    }
    if let Some(command) = method.strip_prefix("emulator.") {
        let command = command.to_string();
        std::thread::spawn(move || {
            push(match cosmo_core::emulator::execute(&command, &params) {
                Ok(v) => Response::ok(&id, v),
                Err(e) => error(&id, &e.code, e.message),
            });
        });
        return None;
    }
    Some(error(&id, "unknown_method", format!("unknown method `{method}`")))
}

fn push(r: Response) {
    if let Ok(mut d) = DONE.lock() {
        d.push(r);
    }
}

/// Answers ready to send.
pub fn finished() -> Vec<Response> {
    DONE.lock().map(|mut d| std::mem::take(&mut *d)).unwrap_or_default()
}

/// The session header's Allow computer use switch (off by default).
pub fn session_toggle(run_id: &str, cx: &App) -> AnyElement {
    let on = cosmo_core::computer::session_allowed(run_id);
    let p = pal(cx);
    let tip = if on { t("computer.allowed_tip") } else { t("computer.allow_tip") };
    let id = run_id.to_string();
    icon_button_sized("s-computer-use", if on { IconName::MonitorCheck } else { IconName::MonitorOff }, tip, 28., 14., cx)
        .when(on, |b| b.text_color(p.accent_text))
        .on_click(move |_, window, _| {
            if let Err(e) = cosmo_core::computer::set_session_allowed(&id, !on) {
                cosmo_core::store::log_warn(&format!("computer use setting: {e:#}"));
            }
            window.refresh();
        })
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::{gate, handles, start};
    use cosmo_core::control::Request;
    use serde_json::json;

    #[test]
    fn computer_use_is_refused_unless_the_session_allows_it() {
        assert!(gate("computer.capabilities", &json!({})).is_ok());
        assert!(gate("computer.permissions", &json!({})).is_ok());
        assert_eq!(gate("computer.list-apps", &json!({})).unwrap_err().0, "computer_use_not_allowed");
        // (The allowed list itself is tested in cosmo_core::computer, against
        // a test config folder; this never writes the user's settings.)
        let run = cosmo_core::model::new_id("run");
        assert!(gate("computer.click", &json!({ "session": run })).is_err());
        // A refused request answers at once and nothing runs.
        let r = start(&Request { id: "1".into(), method: "computer.list-apps".into(), params: json!({ "session": run }), workspace: None }).unwrap();
        assert_eq!(r.error.unwrap().code, "computer_use_not_allowed");
        assert!(handles("emulator.list") && !handles("agent.list"));
    }
}
