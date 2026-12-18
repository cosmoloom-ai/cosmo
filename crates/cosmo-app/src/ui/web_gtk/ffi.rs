//! The few GTK 3, GDK, cairo and WebKitGTK (4.1) calls the off-screen web
//! view makes, looked up when it starts (`dlopen`): the app itself does not
//! link them, so it runs where WebKitGTK is not installed (the screens
//! canvas then shows previews) and an AppImage needs no copy of them.

use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void};

pub type Ptr = *mut c_void;
pub type Cb = *const c_void;

/// `GdkRGBA`.
#[repr(C)]
pub struct Rgba {
    pub r: f64,
    pub g: f64,
    pub b: f64,
    pub a: f64,
}

/// `GdkRectangle`.
#[repr(C)]
#[derive(Clone, Copy, Default, Debug)]
pub struct Rect {
    pub x: c_int,
    pub y: c_int,
    pub w: c_int,
    pub h: c_int,
}

/// `GdkKeymapKey`.
#[repr(C)]
pub struct KeymapKey {
    pub keycode: c_uint,
    pub group: c_int,
    pub level: c_int,
}

/// The start every `GdkEvent` shares (`GdkEventAny`).
#[repr(C)]
pub struct EventAny {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
}

/// `GdkEventButton`.
#[repr(C)]
pub struct EventButton {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
    pub time: u32,
    pub x: f64,
    pub y: f64,
    pub axes: *mut f64,
    pub state: c_uint,
    pub button: c_uint,
    pub device: Ptr,
    pub x_root: f64,
    pub y_root: f64,
}

/// `GdkEventMotion`.
#[repr(C)]
pub struct EventMotion {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
    pub time: u32,
    pub x: f64,
    pub y: f64,
    pub axes: *mut f64,
    pub state: c_uint,
    pub is_hint: i16,
    pub device: Ptr,
    pub x_root: f64,
    pub y_root: f64,
}

/// `GdkEventScroll`.
#[repr(C)]
pub struct EventScroll {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
    pub time: u32,
    pub x: f64,
    pub y: f64,
    pub state: c_uint,
    pub direction: c_int,
    pub device: Ptr,
    pub x_root: f64,
    pub y_root: f64,
    pub delta_x: f64,
    pub delta_y: f64,
    pub is_stop: c_uint,
}

/// `GdkEventKey`.
#[repr(C)]
pub struct EventKey {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
    pub time: u32,
    pub state: c_uint,
    pub keyval: c_uint,
    pub length: c_int,
    pub string: *mut c_char,
    pub hardware_keycode: u16,
    pub group: u8,
    pub is_modifier: c_uint,
}

/// `GdkEventCrossing`.
#[repr(C)]
pub struct EventCrossing {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
    pub subwindow: Ptr,
    pub time: u32,
    pub x: f64,
    pub y: f64,
    pub x_root: f64,
    pub y_root: f64,
    pub mode: c_int,
    pub detail: c_int,
    pub focus: c_int,
    pub state: c_uint,
}

/// `GdkEventFocus`.
#[repr(C)]
pub struct EventFocus {
    pub kind: c_int,
    pub window: Ptr,
    pub send_event: i8,
    pub in_: i16,
}

// GdkEventType
pub const MOTION_NOTIFY: c_int = 3;
pub const BUTTON_PRESS: c_int = 4;
pub const DOUBLE_BUTTON_PRESS: c_int = 5;
pub const TRIPLE_BUTTON_PRESS: c_int = 6;
pub const BUTTON_RELEASE: c_int = 7;
pub const KEY_PRESS: c_int = 8;
pub const KEY_RELEASE: c_int = 9;
pub const LEAVE_NOTIFY: c_int = 11;
pub const FOCUS_CHANGE: c_int = 12;
pub const SCROLL: c_int = 31;

// GdkModifierType
pub const SHIFT_MASK: c_uint = 1;
pub const CONTROL_MASK: c_uint = 1 << 2;
pub const MOD1_MASK: c_uint = 1 << 3;
pub const BUTTON1_MASK: c_uint = 1 << 8;
pub const BUTTON2_MASK: c_uint = 1 << 9;
pub const BUTTON3_MASK: c_uint = 1 << 10;
pub const SUPER_MASK: c_uint = 1 << 26;

/// `GDK_SCROLL_SMOOTH`.
pub const SCROLL_SMOOTH: c_int = 4;
/// `CAIRO_FORMAT_ARGB32`, `CAIRO_OPERATOR_SOURCE`.
pub const CAIRO_ARGB32: c_int = 0;
pub const CAIRO_SOURCE: c_int = 1;
/// `WEBKIT_POLICY_DECISION_TYPE_*`.
pub const DECIDE_NAVIGATION: c_int = 0;
pub const DECIDE_NEW_WINDOW: c_int = 1;
/// `WEBKIT_LOAD_STARTED`.
pub const LOAD_STARTED: c_int = 0;
/// `WEBKIT_USER_CONTENT_INJECT_ALL_FRAMES`, `…_TOP_FRAME`,
/// `WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START`.
pub const INJECT_ALL_FRAMES: c_int = 0;
pub const INJECT_TOP_FRAME: c_int = 1;
pub const AT_DOCUMENT_START: c_int = 0;
/// `G_PRIORITY_DEFAULT`.
pub const PRIORITY_DEFAULT: c_int = 0;

type SourceFn = unsafe extern "C" fn(Ptr) -> c_int;
type Notify = Option<unsafe extern "C" fn(Ptr)>;

macro_rules! api {
    ($( $lib:ident { $( $name:ident : fn($($arg:ty),*) $(-> $ret:ty)? ; )* } )*) => {
        /// The functions, looked up once.
        #[allow(non_snake_case)]
        pub struct Api {
            $( $( pub $name: unsafe extern "C" fn($($arg),*) $(-> $ret)?, )* )*
            pub g_object_new: unsafe extern "C" fn(usize, *const c_char, ...) -> Ptr,
            pub webkit_website_data_manager_new: unsafe extern "C" fn(*const c_char, ...) -> Ptr,
            /// Newer WebKitGTK (2.40) only; `run_javascript` otherwise.
            pub webkit_web_view_evaluate_javascript: Option<unsafe extern "C" fn(Ptr, *const c_char, isize, *const c_char, *const c_char, Ptr, Cb, Ptr)>,
            pub webkit_web_view_run_javascript: Option<unsafe extern "C" fn(Ptr, *const c_char, Ptr, Cb, Ptr)>,
            _libs: Vec<libloading::Library>,
        }

        impl Api {
            /// Load the libraries and look every function up; `Err` names the
            /// first one missing.
            pub fn load() -> Result<Self, String> {
                // SAFETY: system libraries, loaded the usual way; the symbols
                // are looked up with their C types as the headers declare them.
                unsafe {
                    let open = |names: &[&str]| -> Result<libloading::Library, String> {
                        let mut last = String::new();
                        for n in names {
                            match libloading::Library::new(n) {
                                Ok(l) => return Ok(l),
                                Err(e) => last = format!("{n}: {e}"),
                            }
                        }
                        Err(last)
                    };
                    let glib = open(&["libglib-2.0.so.0"])?;
                    let gobject = open(&["libgobject-2.0.so.0"])?;
                    let gio = open(&["libgio-2.0.so.0"])?;
                    let cairo = open(&["libcairo.so.2"])?;
                    let gdk = open(&["libgdk-3.so.0"])?;
                    let gtk = open(&["libgtk-3.so.0"])?;
                    let jsc = open(&["libjavascriptcoregtk-4.1.so.0"])?;
                    let webkit = open(&["libwebkit2gtk-4.1.so.0"])?;
                    let libs = [("glib", &glib), ("gobject", &gobject), ("gio", &gio), ("cairo", &cairo), ("gdk", &gdk), ("gtk", &gtk), ("jsc", &jsc), ("webkit", &webkit)];
                    let lib = |n: &str| libs.iter().find(|(k, _)| *k == n).map(|(_, l)| *l).ok_or_else(|| format!("no library {n}"));
                    macro_rules! sym {
                        ($l:expr, $n:expr) => {
                            *$l.get(format!("{}\0", $n).as_bytes()).map_err(|e| format!("{}: {e}", $n))?
                        };
                    }
                    let api = Api {
                        $( $( $name: sym!(lib(stringify!($lib))?, stringify!($name)), )* )*
                        g_object_new: sym!(gobject, "g_object_new"),
                        webkit_website_data_manager_new: sym!(webkit, "webkit_website_data_manager_new"),
                        webkit_web_view_evaluate_javascript: webkit.get(b"webkit_web_view_evaluate_javascript\0").ok().map(|s| *s),
                        webkit_web_view_run_javascript: webkit.get(b"webkit_web_view_run_javascript\0").ok().map(|s| *s),
                        _libs: vec![glib, gobject, gio, cairo, gdk, gtk, jsc, webkit],
                    };
                    Ok(api)
                }
            }
        }
    };
}

api! {
    glib {
        g_idle_add_full: fn(c_int, SourceFn, Ptr, Notify) -> c_uint;
        g_timeout_add_full: fn(c_int, c_uint, SourceFn, Ptr, Notify) -> c_uint;
        g_free: fn(Ptr);
        g_strdup: fn(*const c_char) -> *mut c_char;
    }
    gobject {
        g_signal_connect_data: fn(Ptr, *const c_char, Cb, Ptr, Cb, c_uint) -> c_ulong;
        g_object_ref: fn(Ptr) -> Ptr;
        g_object_unref: fn(Ptr);
    }
    gio {
        g_memory_input_stream_new_from_data: fn(*const c_void, isize, Notify) -> Ptr;
    }
    cairo {
        cairo_image_surface_create: fn(c_int, c_int, c_int) -> Ptr;
        cairo_create: fn(Ptr) -> Ptr;
        cairo_set_source_surface: fn(Ptr, Ptr, f64, f64);
        cairo_set_operator: fn(Ptr, c_int);
        cairo_paint: fn(Ptr);
        cairo_destroy: fn(Ptr);
        cairo_surface_flush: fn(Ptr);
        cairo_surface_destroy: fn(Ptr);
        cairo_surface_get_device_scale: fn(Ptr, *mut f64, *mut f64);
        cairo_surface_set_device_scale: fn(Ptr, f64, f64);
        cairo_image_surface_get_data: fn(Ptr) -> *mut u8;
        cairo_image_surface_get_stride: fn(Ptr) -> c_int;
    }
    gdk {
        gdk_event_new: fn(c_int) -> Ptr;
        gdk_event_free: fn(Ptr);
        gdk_event_set_device: fn(Ptr, Ptr);
        gdk_display_get_default: fn() -> Ptr;
        gdk_display_get_default_seat: fn(Ptr) -> Ptr;
        gdk_seat_get_pointer: fn(Ptr) -> Ptr;
        gdk_seat_get_keyboard: fn(Ptr) -> Ptr;
        gdk_unicode_to_keyval: fn(u32) -> c_uint;
        gdk_keymap_get_for_display: fn(Ptr) -> Ptr;
        gdk_keymap_get_entries_for_keyval: fn(Ptr, c_uint, *mut *mut KeymapKey, *mut c_int) -> c_int;
    }
    gtk {
        gtk_init_check: fn(*mut c_int, *mut *mut *mut c_char) -> c_int;
        gtk_main: fn();
        gtk_offscreen_window_new: fn() -> Ptr;
        gtk_offscreen_window_get_surface: fn(Ptr) -> Ptr;
        gtk_container_add: fn(Ptr, Ptr);
        gtk_widget_show_all: fn(Ptr);
        gtk_widget_set_size_request: fn(Ptr, c_int, c_int);
        gtk_window_resize: fn(Ptr, c_int, c_int);
        gtk_widget_get_window: fn(Ptr) -> Ptr;
        gtk_widget_get_scale_factor: fn(Ptr) -> c_int;
        gtk_widget_grab_focus: fn(Ptr);
        gtk_widget_event: fn(Ptr, Ptr) -> c_int;
        gtk_widget_destroy: fn(Ptr);
        gtk_window_set_focus: fn(Ptr, Ptr);
    }
    jsc {
        jsc_value_to_string: fn(Ptr) -> *mut c_char;
    }
    webkit {
        webkit_web_view_get_type: fn() -> usize;
        webkit_web_context_new_with_website_data_manager: fn(Ptr) -> Ptr;
        webkit_web_context_register_uri_scheme: fn(Ptr, *const c_char, Cb, Ptr, Notify);
        webkit_web_context_get_security_manager: fn(Ptr) -> Ptr;
        webkit_security_manager_register_uri_scheme_as_secure: fn(Ptr, *const c_char);
        webkit_security_manager_register_uri_scheme_as_cors_enabled: fn(Ptr, *const c_char);
        webkit_uri_scheme_request_get_path: fn(Ptr) -> *const c_char;
        webkit_uri_scheme_request_get_web_view: fn(Ptr) -> Ptr;
        webkit_uri_scheme_request_finish_with_response: fn(Ptr, Ptr);
        webkit_uri_scheme_response_new: fn(Ptr, i64) -> Ptr;
        webkit_uri_scheme_response_set_status: fn(Ptr, c_uint, *const c_char);
        webkit_uri_scheme_response_set_content_type: fn(Ptr, *const c_char);
        webkit_user_content_manager_new: fn() -> Ptr;
        webkit_user_content_manager_register_script_message_handler: fn(Ptr, *const c_char) -> c_int;
        webkit_user_content_manager_add_script: fn(Ptr, Ptr);
        webkit_user_script_new: fn(*const c_char, c_int, c_int, *const *const c_char, *const *const c_char) -> Ptr;
        webkit_user_script_unref: fn(Ptr);
        webkit_web_view_load_uri: fn(Ptr, *const c_char);
        webkit_web_view_get_uri: fn(Ptr) -> *const c_char;
        webkit_web_view_set_background_color: fn(Ptr, *const Rgba);
        webkit_web_view_set_zoom_level: fn(Ptr, f64);
        webkit_javascript_result_get_js_value: fn(Ptr) -> Ptr;
        webkit_navigation_policy_decision_get_navigation_action: fn(Ptr) -> Ptr;
        webkit_navigation_action_get_request: fn(Ptr) -> Ptr;
        webkit_navigation_action_is_user_gesture: fn(Ptr) -> c_int;
        webkit_uri_request_get_uri: fn(Ptr) -> *const c_char;
        webkit_policy_decision_ignore: fn(Ptr);
        webkit_policy_decision_use: fn(Ptr);
        webkit_hit_test_result_context_is_link: fn(Ptr) -> c_int;
        webkit_hit_test_result_context_is_editable: fn(Ptr) -> c_int;
        webkit_permission_request_deny: fn(Ptr);
        webkit_file_chooser_request_cancel: fn(Ptr);
        webkit_option_menu_get_n_items: fn(Ptr) -> c_uint;
        webkit_option_menu_get_item: fn(Ptr, c_uint) -> Ptr;
        webkit_option_menu_item_get_label: fn(Ptr) -> *const c_char;
        webkit_option_menu_item_is_group_label: fn(Ptr) -> c_int;
        webkit_option_menu_item_is_enabled: fn(Ptr) -> c_int;
        webkit_option_menu_item_is_selected: fn(Ptr) -> c_int;
        webkit_option_menu_activate_item: fn(Ptr, c_uint);
        webkit_option_menu_close: fn(Ptr);
    }
}

/// Text from C, or "".
///
/// # Safety
/// `s` is null or a valid NUL-terminated string.
pub unsafe fn text(s: *const c_char) -> String {
    if s.is_null() {
        return String::new();
    }
    // SAFETY: as the caller says.
    unsafe { std::ffi::CStr::from_ptr(s) }.to_string_lossy().into_owned()
}

/// A C string (text with a NUL in it is cut there).
pub fn cstr(s: &str) -> std::ffi::CString {
    let s = s.split('\0').next().unwrap_or("");
    std::ffi::CString::new(s).unwrap_or_default()
}
