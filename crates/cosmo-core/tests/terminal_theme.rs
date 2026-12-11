//! A new terminal starts in the app's theme: the program's very first colour
//! query is answered with the light background when the app is light (its
//! own process, since the app theme is process-wide).

use cosmo_core::vt::{self, Theme, Vt};

#[test]
fn new_terminals_answer_colour_queries_in_the_app_theme() {
    let light = Theme::light();
    vt::set_app_theme(&light);
    let mut t = Vt::new(40, 5);
    t.write(b"\x1b]11;?\x07\x1b]10;?\x07\x1b[?996n");
    let reply = String::from_utf8(t.take_replies()).unwrap();
    assert!(reply.contains("\x1b]11;rgb:fafa/fafa/f7f7"), "{reply:?}");
    assert!(reply.contains("\x1b]10;rgb:1f1f/2323/2828"), "{reply:?}");
    assert!(reply.ends_with("\x1b[?997;2n"), "{reply:?}");
    assert_eq!(vt::app_theme().colorfgbg(), "0;15");

    vt::set_app_theme(&Theme::dark());
    let mut t = Vt::new(40, 5);
    t.write(b"\x1b]11;?\x07");
    let reply = String::from_utf8(t.take_replies()).unwrap();
    assert!(reply.contains("\x1b]11;rgb:1616/1818/1d1d"), "{reply:?}");
}
