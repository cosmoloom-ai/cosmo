//! What every Chromium (CEF) process of Cosmo agrees on: the app's own page
//! scheme and the switches Chromium starts with. The app (`ui::web_engine`)
//! and its helper program (`bin/cosmo-web-helper.rs`, Chromium's renderer,
//! GPU and network processes) both build their CEF app from [`app`], so a
//! page from `cosmo://localhost/` is treated the same in each.

use cef::*;

/// The scheme of the app's own pages (`cosmo://localhost/<page>`).
pub const SCHEME: &str = "cosmo";

wrap_app! {
    pub struct WebApp {
        browser: Option<BrowserProcessHandler>,
    }

    impl App {
        fn on_before_command_line_processing(&self, _process_type: Option<&CefString>, command_line: Option<&mut CommandLine>) {
            let Some(line) = command_line else { return };
            // Debug builds are signed anew at every build, so the macOS
            // keychain would ask for "Chromium Safe Storage" each time:
            // cookies use a fixed key there. Release builds keep theirs in
            // the keychain (`keychain_service_name`).
            if cfg!(all(target_os = "macos", debug_assertions)) {
                line.append_switch(Some(&CefString::from("use-mock-keychain")));
            }
        }

        fn on_register_custom_schemes(&self, registrar: Option<&mut SchemeRegistrar>) {
            use sys::cef_scheme_options_t as O;
            let Some(registrar) = registrar else { return };
            // A standard, secure origin whose pages may fetch from it
            // (`window.ipc.postMessage` posts to `cosmo://localhost/__ipc`).
            let options = O::CEF_SCHEME_OPTION_STANDARD as i32 | O::CEF_SCHEME_OPTION_SECURE as i32 | O::CEF_SCHEME_OPTION_CORS_ENABLED as i32 | O::CEF_SCHEME_OPTION_FETCH_ENABLED as i32;
            registrar.add_custom_scheme(Some(&CefString::from(SCHEME)), options);
        }

        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            self.browser.clone()
        }
    }
}

/// The CEF app of a Cosmo process; only the app's own process passes a
/// `browser` handler (the helper processes have none).
pub fn app(browser: Option<BrowserProcessHandler>) -> App {
    WebApp::new(browser)
}
