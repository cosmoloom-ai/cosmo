//! Behaviour of the whole terminal, driven through its public API.

use super::*;

fn feed(vt: &mut Vt, s: &str) {
    vt.write(s.as_bytes());
}

#[test]
fn text_styles_and_colors_reach_the_cells() {
    let mut vt = Vt::new(20, 4);
    vt.set_theme(&Theme::light());
    feed(&mut vt, "plain \x1b[1;31mred\x1b[0m \x1b[7mrev\x1b[0m\r\n\x1b[38;2;1;2;3mrgb");
    let f = vt.frame();
    assert_eq!(f.text_rows()[0], "plain red rev");
    assert_eq!(f.text_rows()[1], "rgb");
    let red = &f.rows[0][6];
    assert_eq!((red.text.as_str(), red.bold, red.fg), ("r", true, Theme::light().palette16[1]));
    // Reverse video: the default background becomes the text colour.
    let rev = &f.rows[0][10];
    assert_eq!((rev.fg, rev.bg), (Theme::light().bg, Some(Theme::light().fg)));
    assert_eq!(f.rows[1][0].fg, Rgb(1, 2, 3));
    assert_eq!(f.bg, Theme::light().bg);
    assert_eq!(f.cursor.map(|c| (c.col, c.row)), Some((3, 1)));
}

#[test]
fn wide_characters_take_two_cells() {
    let mut vt = Vt::new(10, 2);
    feed(&mut vt, "a界b");
    let row = &vt.frame().rows[0];
    assert_eq!((row[1].text.as_str(), row[1].wide), ("界", true));
    assert_eq!(row[2].text, "");
    assert_eq!(row[3].text, "b");
    assert_eq!(vt.active_lines(), vec!["a界b".to_string()]);
    assert_eq!(vt.frame().text_rows()[0], "a界b");
}

#[test]
fn output_scrolls_into_history_and_the_viewport_follows_the_wheel() {
    let mut vt = Vt::new(10, 3);
    for i in 0..10 {
        feed(&mut vt, &format!("line{i}\r\n"));
    }
    let sb = vt.scrollbar();
    assert!(sb.at_bottom());
    assert_eq!(sb.len, 3);
    assert!(sb.total >= 10);
    assert_eq!(vt.frame().text_rows(), vec!["line8", "line9", ""]);
    vt.scroll(-2);
    assert!(!vt.scrollbar().at_bottom());
    assert_eq!(vt.frame().text_rows(), vec!["line6", "line7", "line8"]);
    // The active screen is what the program shows, wherever the user scrolled.
    assert_eq!(vt.active_lines(), vec!["line8", "line9"]);
    vt.scroll_to_bottom();
    assert_eq!(vt.frame().text_rows()[0], "line8");
}

#[test]
fn selection_marks_cells_and_copies_text() {
    let mut vt = Vt::new(20, 3);
    feed(&mut vt, "hello world\r\nsecond line");
    assert!(!vt.has_selection());
    vt.select_cells((6, 0), (5, 1));
    assert!(vt.has_selection());
    assert_eq!(vt.selection_text().as_deref(), Some("world\nsecond"));
    let f = vt.frame();
    assert!(f.rows[0][6].selected && !f.rows[0][5].selected);
    assert_eq!(f.rows[0][6].bg, Some(vt.theme().selection_bg));
    vt.clear_selection();
    assert_eq!(vt.selection_text(), None);

    // A mouse drag from cell 0 to cell 4 of the first row.
    vt.select(SelectStep::Press, 0, 0, 1.0, 5.0, 8.0, 48.0);
    vt.select(SelectStep::Drag, 4, 0, 4.0 * 8.0 + 7.0, 5.0, 8.0, 48.0);
    vt.select(SelectStep::Release, 4, 0, 4.0 * 8.0 + 7.0, 5.0, 8.0, 48.0);
    assert_eq!(vt.selection_text().as_deref(), Some("hello"));
}

#[test]
fn answers_queries_and_reads_titles_and_status() {
    let mut vt = Vt::new(20, 5);
    feed(&mut vt, "ab\x1b[6n\x1b[c");
    let replies = String::from_utf8(vt.take_replies()).unwrap();
    assert!(replies.contains("\x1b[1;3R"), "{replies:?}");
    assert!(replies.contains("\x1b[?62;22"), "{replies:?}");
    feed(&mut vt, "\x1b]0;\u{2733} Claude\x07");
    assert!(vt.take_title_changed());
    assert_eq!(vt.title(), "\u{2733} Claude");
    feed(&mut vt, "\x1b]7501;state=working\x1b\\");
    assert_eq!(vt.program_status(), Some(ProgramState::Working));
    feed(&mut vt, "\x1b]7501;state=blocked:id=sub/1\x07");
    assert_eq!(vt.program_status(), Some(ProgramState::Working), "a child record says nothing about the agent");
    feed(&mut vt, "\x1b]7501;state=clear\x07");
    assert_eq!(vt.program_status(), None);
}

#[test]
fn keys_paste_and_mouse_follow_the_program_modes() {
    let mut vt = Vt::new(20, 5);
    let none = Mods::default();
    let ctrl = Mods { ctrl: true, ..none };
    assert_eq!(vt.encode_key("enter", None, none), b"\r");
    assert_eq!(vt.encode_key("c", Some("c"), ctrl), vec![3]);
    assert_eq!(vt.encode_key("up", None, none), b"\x1b[A");
    feed(&mut vt, "\x1b[?1h");
    assert!(vt.app_cursor());
    assert_eq!(vt.encode_key("up", None, none), b"\x1bOA");

    assert_eq!(vt.encode_paste("a\nb"), b"a\rb");
    feed(&mut vt, "\x1b[?2004h");
    assert_eq!(vt.encode_paste("a\nb"), b"\x1b[200~a\nb\x1b[201~");

    assert!(vt.encode_mouse(MouseAction::Press, Some(MouseButton::Left), none, 4.0, 4.0, 8.0, 16.0, false).is_empty());
    feed(&mut vt, "\x1b[?1000h\x1b[?1006h");
    assert!(vt.mouse_tracking());
    assert_eq!(vt.encode_mouse(MouseAction::Press, Some(MouseButton::Left), none, 8.0 * 2.0 + 1.0, 16.0 + 1.0, 8.0, 16.0, false), b"\x1b[<0;3;2M");

    assert!(vt.encode_focus(true).is_empty());
    feed(&mut vt, "\x1b[?1004h");
    assert_eq!(vt.encode_focus(true), b"\x1b[I");
}

/// GPUI gives no control text for Ctrl+[ / Ctrl+I / Ctrl+M / Ctrl+-, and
/// Ghostty encodes nothing without it: the legacy aliases are sent, the
/// chord itself when the program asked for modifyOtherKeys or kitty keys.
#[test]
fn control_aliases_reach_the_program() {
    let mut vt = Vt::new(20, 5);
    let ctrl = Mods { ctrl: true, ..Mods::default() };
    assert_eq!(vt.encode_key("[", None, ctrl), b"\x1b");
    assert_eq!(vt.encode_key("i", None, ctrl), b"\t");
    assert_eq!(vt.encode_key("m", None, ctrl), b"\r");
    assert_eq!(vt.encode_key("-", None, ctrl), vec![0x1f]);
    assert_eq!(vt.encode_key("_", Some("_"), Mods { shift: true, ..ctrl }), vec![0x1f]);
    // Other control keys are Ghostty's as before.
    assert_eq!(vt.encode_key("c", None, ctrl), vec![3]);
    assert_eq!(vt.encode_key("space", None, ctrl), vec![0]);
    // modifyOtherKeys 2: the chord.
    feed(&mut vt, "\x1b[>4;2m");
    assert_eq!(vt.encode_key("[", None, ctrl), b"\x1b[27;5;91~");
    // The kitty protocol: the chord, never the alias.
    let mut vt = Vt::new(20, 5);
    feed(&mut vt, "\x1b[>1u");
    assert_eq!(vt.kitty_keyboard_flags(), 1);
    assert_eq!(vt.encode_key("i", None, ctrl), b"\x1b[105;5u");
}

/// ConPTY asks for win32-input-mode: Escape and modified Enter go as
/// win32 key events (press and release), everything else as before.
#[test]
fn win32_input_mode_carries_enter_modifiers_and_escape() {
    let none = Mods::default();
    let shift = Mods { shift: true, ..none };
    let mut vt = Vt::new(20, 5);
    assert!(!vt.win32_input());
    assert_eq!(vt.encode_key("escape", None, none), b"\x1b");
    assert_eq!(vt.encode_key("enter", None, shift), b"\x1b[27;2;13~");
    // ConPTY's start: a cursor query, then the request (here split
    // across two reads).
    feed(&mut vt, "\x1b[6n\x1b[?90");
    feed(&mut vt, "01h\x1b[?1004h");
    assert!(vt.win32_input());
    assert_eq!(vt.encode_key("enter", None, shift), b"\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_");
    assert_eq!(vt.encode_key("enter", None, Mods { ctrl: true, ..none }), b"\x1b[13;28;10;1;8;1_\x1b[13;28;10;0;8;1_");
    assert_eq!(vt.encode_key("escape", None, none), b"\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_");
    assert_eq!(vt.encode_key("[", None, Mods { ctrl: true, ..none }), b"\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_");
    assert_eq!(vt.encode_key("enter", None, none), b"\r");
    assert_eq!(vt.encode_key("a", Some("a"), none), b"a");
    // Turned off again (the last request wins).
    feed(&mut vt, "\x1b[?9001h\x1b[?9001l");
    assert!(!vt.win32_input());
    assert_eq!(vt.encode_key("escape", None, none), b"\x1b");
}

/// Alt that types a character (macOS' Option, a layout's Alt letters)
/// sends that character; an ASCII Alt letter elsewhere stays Meta.
#[test]
fn alt_text_is_typed_not_prefixed() {
    let mut vt = Vt::new(20, 5);
    let alt = Mods { alt: true, ..Mods::default() };
    assert_eq!(vt.encode_key("a", Some("\u{e4}"), alt), "\u{e4}".as_bytes());
    let b = vt.encode_key("b", Some("b"), alt);
    if cfg!(target_os = "macos") {
        assert_eq!(b, b"b");
    } else {
        assert_eq!(b, b"\x1bb");
    }
    assert_eq!(vt.encode_key("b", None, alt), b"\x1bb");
}

/// Reply text an agent coloured for a dark terminal (Claude Code's dark
/// theme: white text, grey secondary text; a pale grey; faint text) as it
/// resolves on the light and the dark terminal.
#[test]
fn agent_colours_for_the_other_theme_stay_readable_in_frames() {
    let sample = "\x1b[38;2;255;255;255m\u{23fa} Done, the tests pass.\x1b[39m\r\n\
                  \x1b[38;2;153;153;153m  \u{23bf}  Read 2 files\x1b[39m\r\n\
                  \x1b[38;2;205;214;244mgemini reply\x1b[0m\r\n\
                  \x1b[2;38;2;200;200;200mfaint hint\x1b[0m\r\n\
                  \x1b[38;2;250;250;250m\u{2500}\u{2500}\x1b[0m \x1b[33myellow\x1b[0m";
    for theme in [Theme::light(), Theme::dark()] {
        let mut vt = Vt::new(40, 6);
        vt.set_theme(&theme);
        feed(&mut vt, sample);
        let f = vt.frame();
        for (row, col) in [(0, 2), (1, 5), (2, 0)] {
            let c = &f.rows[row][col];
            assert!(contrast(c.fg, f.bg) >= MINIMUM_CONTRAST, "{:?} row {row}: {:?}", theme.bg, c.fg);
        }
        let faint = &f.rows[3][0];
        assert!(faint.faint && contrast(faint.fg.over(f.bg, FAINT_OPACITY), f.bg) >= MINIMUM_CONTRAST, "{:?}", faint.fg);
        // Box drawing keeps its colour; palette colours are left alone.
        assert_eq!(f.rows[4][0].fg, Rgb(250, 250, 250));
        assert_eq!(f.rows[4][3].fg, theme.palette16[3]);
    }
    // On the light terminal the grey secondary text already reads: kept.
    let mut vt = Vt::new(40, 6);
    vt.set_theme(&Theme::light());
    feed(&mut vt, sample);
    assert_eq!(vt.frame().rows[1][5].fg, Rgb(153, 153, 153));
}

#[test]
fn theme_changes_are_reported_to_programs_that_asked() {
    let mut vt = Vt::new(20, 4);
    vt.set_theme(&Theme::dark());
    feed(&mut vt, "\x1b[?996n");
    assert_eq!(vt.take_replies(), b"\x1b[?997;1n");
    // Not subscribed: nothing unsolicited.
    vt.set_theme(&Theme::light());
    assert!(vt.take_replies().is_empty());
    feed(&mut vt, "\x1b[?2031h");
    vt.set_theme(&Theme::dark());
    assert_eq!(vt.take_replies(), b"\x1b[?997;1n");
    // The new background answers OSC 11 by then.
    feed(&mut vt, "\x1b]11;?\x1b\\");
    let reply = String::from_utf8(vt.take_replies()).unwrap();
    assert!(reply.contains("rgb:1616/1818/1d1d"), "{reply:?}");
    // Same scheme again: no report.
    vt.set_theme(&Theme { cursor: Rgb(1, 2, 3), ..Theme::dark() });
    assert!(vt.take_replies().is_empty());
    assert_eq!((Theme::light().colorfgbg(), Theme::dark().colorfgbg()), ("0;15", "15;0"));
}

#[test]
fn resize_reflows_and_cursor_styles_are_reported() {
    let mut vt = Vt::new(10, 3);
    feed(&mut vt, "0123456789abcde");
    assert_eq!(vt.frame().text_rows()[..2], ["0123456789".to_string(), "abcde".to_string()]);
    vt.resize(20, 3, 8, 16);
    assert_eq!(vt.frame().text_rows()[0], "0123456789abcde");
    feed(&mut vt, "\x1b[6 q");
    assert_eq!(vt.frame().cursor.map(|c| c.shape), Some(CursorShape::Bar));
    feed(&mut vt, "\x1b[?25l");
    assert_eq!(vt.frame().cursor, None);
    assert!(vt.frame().cursor_cell.is_some());
}

/// Ghostty's search finds matches in the history too, highlights the
/// ones on screen and steps through them, newest first.
#[test]
fn search_finds_history_and_steps_through_matches() {
    let mut vt = Vt::new(20, 3);
    for i in 0..12 {
        feed(&mut vt, &format!("line {i} Needle\r\n"));
    }
    vt.set_search("needle");
    for _ in 0..1000 {
        if vt.search_progress().complete {
            break;
        }
        vt.progress_search();
    }
    let p = vt.search_progress();
    assert!(p.complete);
    assert_eq!(p.total, 12, "case-insensitive, history included");
    let spans = vt.frame().search_spans;
    assert_eq!(spans.len(), 2, "two matching rows on screen");
    assert_eq!((spans[0].start, spans[0].end), (8, 13));
    assert!(vt.search_navigate(false));
    assert_eq!(vt.search_progress().selected, Some(0));
    assert!(vt.frame().search_spans.iter().any(|s| s.selected));
    // Stepping on goes into the history and scrolls there.
    for _ in 0..5 {
        vt.search_navigate(false);
    }
    assert!(!vt.scrollbar().at_bottom());
    assert!(vt.frame().search_spans.iter().any(|s| s.selected));
    vt.set_search("");
    assert_eq!(vt.search_progress().total, 0);
    assert!(vt.frame().search_spans.is_empty());
}

/// URLs, OSC 8 links and paths are found under the pointer, across a
/// line the terminal wrapped.
#[test]
fn links_are_found_marked_wrapped_and_plain() {
    let mut vt = Vt::new(20, 5);
    feed(&mut vt, "see https://example.com/a/very/long/path ok\r\n");
    let hit = vt.link_at(6, 0, crate::links::find).unwrap();
    assert_eq!(hit.target, "https://example.com/a/very/long/path");
    assert_eq!(hit.spans, vec![(0, 4, 19), (1, 0, 19)], "both rows of the wrapped URL");
    assert!(!hit.marked);
    // The same URL from its second row.
    assert_eq!(vt.link_at(3, 1, crate::links::find).map(|h| h.target), Some("https://example.com/a/very/long/path".into()));
    assert_eq!(vt.link_at(2, 2, crate::links::find), None, "past the link");
    feed(&mut vt, "\x1b]8;;https://ghostty.org\x1b\\click\x1b]8;;\x1b\\ me\r\n");
    let hit = vt.link_at(2, 3, crate::links::find).unwrap();
    assert_eq!((hit.target.as_str(), hit.marked, hit.spans.clone()), ("https://ghostty.org", true, vec![(3, 0, 4)]));
    feed(&mut vt, "at src/main.rs:42 x");
    assert_eq!(vt.link_at(5, 4, crate::links::find).map(|h| h.target), Some("src/main.rs:42".into()));
}

/// OSC 52 writes reach the app (when allowed); reads are never answered.
#[test]
fn osc52_writes_are_taken_and_reads_ignored() {
    let mut vt = Vt::new(20, 3);
    vt.allow_clipboard_write(true);
    feed(&mut vt, "\x1b]52;c;aGVsbG8=\x07");
    assert_eq!(vt.take_clipboard()[0].as_deref(), Some("hello"));
    assert_eq!(vt.take_clipboard()[0], None, "taken once");
    feed(&mut vt, "\x1b]52;c;?\x07");
    assert!(vt.take_replies().is_empty(), "no read answer");
    vt.allow_clipboard_write(false);
    feed(&mut vt, "\x1b]52;c;aGVsbG8=\x07");
    assert_eq!(vt.take_clipboard()[0], None);
}

/// Underline styles and their own colour reach the cells.
#[test]
fn underline_styles_and_colours_reach_the_cells() {
    let mut vt = Vt::new(20, 2);
    feed(&mut vt, "\x1b[4ma\x1b[4:2mb\x1b[4:3mc\x1b[4:4md\x1b[4:5me\x1b[0mf\x1b[4:3;58:2::1:2:3mg\x1b[0m");
    let f = vt.frame();
    let styles: Vec<_> = f.rows[0][..7].iter().map(|c| c.underline).collect();
    assert_eq!(styles, [Some(Underline::Single), Some(Underline::Double), Some(Underline::Curly), Some(Underline::Dotted), Some(Underline::Dashed), None, Some(Underline::Curly)]);
    assert_eq!(f.rows[0][0].underline_color, None);
    assert_eq!(f.rows[0][6].underline_color, Some(Rgb(1, 2, 3)));
}

/// Clear pane keeps only the cursor's line; the history goes.
#[test]
fn clear_keeps_the_cursor_line_and_drops_history() {
    let mut vt = Vt::new(10, 4);
    for i in 0..8 {
        feed(&mut vt, &format!("out{i}\r\n"));
    }
    feed(&mut vt, "$ ls");
    assert!(vt.scrollbar().total > 4);
    assert!(vt.history_text().contains("out0"));
    assert!(vt.clear_keep_line());
    assert_eq!(vt.frame().text_rows(), ["$ ls", "", "", ""]);
    assert_eq!(vt.scrollbar().total, 4, "no history left");
    assert_eq!(vt.frame().cursor.map(|c| (c.col, c.row)), Some((4, 0)));
    // A full-screen program is left alone.
    feed(&mut vt, "\x1b[?1049h");
    assert!(!vt.clear_keep_line());
}

/// Copy mode selects by screen rows, history included; the cursor's
/// row is known in the same count.
#[test]
fn screen_rows_select_and_reset_modes() {
    let mut vt = Vt::new(10, 3);
    for i in 0..6 {
        feed(&mut vt, &format!("row{i}\r\n"));
    }
    let total = vt.screen_rows();
    assert!(total >= 7);
    assert_eq!(vt.screen_row(0).map(|(c, _)| c[..4].concat()), Some("row0".into()));
    assert_eq!(vt.cursor_screen().map(|c| c.1), Some(total - 1));
    vt.select_screen((0, 1), (3, 2), false);
    assert_eq!(vt.selection_text().as_deref(), Some("row1\nrow2"));
    vt.select_screen((2, 3), (0, 3), true);
    assert_eq!(vt.selection_text().as_deref(), Some("row3"));
    assert_eq!(vt.viewport_top(), Some(total - 3));
    // Reset Terminal: modes a program left on go.
    feed(&mut vt, "\x1b[?1000h\x1b[?2004h");
    assert!(vt.mouse_tracking() && vt.bracketed_paste());
    vt.reset_input_modes();
    assert!(!vt.mouse_tracking() && !vt.bracketed_paste());
}

/// A snapshot rebuilds the terminal in a fresh one: history, screen,
/// cursor, modes, title and status (a window attaching to a background
/// core, a restored screen history).
#[test]
fn snapshot_rebuilds_the_terminal() {
    let mut vt = Vt::new(20, 4);
    for i in 0..10 {
        feed(&mut vt, &format!("line{i}\r\n"));
    }
    feed(&mut vt, "\x1b[31mred\x1b[0m> \x1b[?2004h\x1b[?1h\x1b]0;my title\x07\x1b]7501;state=working\x07");
    let snap = vt.snapshot();
    let mut copy = Vt::new(20, 4);
    copy.write(&snap);
    assert_eq!(copy.active_lines(), vt.active_lines());
    assert_eq!(copy.history_text(), vt.history_text());
    assert_eq!(copy.cursor_screen(), vt.cursor_screen());
    assert!(copy.bracketed_paste() && copy.app_cursor());
    assert_eq!(copy.title(), "my title");
    assert_eq!(copy.program_status(), Some(ProgramState::Working));
    // A full-screen program: its screen comes back on the alternate screen.
    feed(&mut vt, "\x1b[?1049h\x1b[Hfull screen");
    let mut alt = Vt::new(20, 4);
    alt.write(&vt.snapshot());
    assert!(alt.alt_screen());
    assert_eq!(alt.active_lines().first().map(String::as_str), Some("full screen"));
}

mod images {
    use super::*;
    use std::ffi::c_void;
    use base64::Engine;

    fn b64(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(bytes)
    }

    /// 20×10 cells of 10×20 px.
    fn vt() -> Vt {
        let mut vt = Vt::with_images(20, 10, true);
        vt.resize(20, 10, 10, 20);
        vt
    }

    fn feed(vt: &mut Vt, s: &str) {
        vt.write(s.as_bytes());
    }

    fn rgb(w: u32, h: u32, px: [u8; 3]) -> String {
        b64(&px.repeat((w * h) as usize))
    }

    fn png(w: u32, h: u32, px: [u8; 4]) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(w, h, image::Rgba(px));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn queries_are_answered_so_programs_detect_support() {
        let mut vt = vt();
        feed(&mut vt, "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
        let replies = String::from_utf8(vt.take_replies()).unwrap();
        assert!(replies.contains("\x1b_Gi=31;OK\x1b\\"), "{replies:?}");
        assert!(replies.contains("\x1b[?62;22;4c"), "Sixel advertised: {replies:?}");
        let mut limit = 0u64;
        unsafe { ghostty_terminal_get(vt.term, GHOSTTY_TERMINAL_DATA_KITTY_IMAGE_STORAGE_LIMIT, &mut limit as *mut _ as *mut c_void) };
        assert_eq!(limit, crate::inline_images::STORAGE_LIMIT_BYTES);

        // Off: no answer, no Sixel, no storage.
        let mut off = Vt::with_images(20, 10, false);
        off.resize(20, 10, 10, 20);
        feed(&mut off, "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
        let replies = String::from_utf8(off.take_replies()).unwrap();
        assert!(!replies.contains("_G"), "{replies:?}");
        assert!(replies.contains("\x1b[?62;22c"), "{replies:?}");
        feed(&mut off, &format!("\x1b_Ga=T,f=24,s=2,v=2,q=2;{}\x1b\\", rgb(2, 2, [1, 2, 3])));
        assert!(off.placements().is_empty());
        let mut limit = 1u64;
        unsafe { ghostty_terminal_get(off.term, GHOSTTY_TERMINAL_DATA_KITTY_IMAGE_STORAGE_LIMIT, &mut limit as *mut _ as *mut c_void) };
        assert_eq!(limit, 0);
    }

    #[test]
    fn a_transmitted_image_shows_at_the_cursor_and_by_cells() {
        let mut vt = vt();
        feed(&mut vt, &format!("\x1b[3;4H\x1b_Ga=T,f=24,s=30,v=40,i=5,q=2;{}\x1b\\", rgb(30, 40, [10, 20, 30])));
        let p = vt.placements();
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].image, p[0].col, p[0].row, p[0].width, p[0].height, p[0].z), (5, 3, 2, 30, 40, 0));
        assert_eq!(p[0].source, [0, 0, 30, 40]);
        assert_eq!(p[0].layer(), ImageLayer::AboveText);
        // Device pixels: at 2x a 30 px image is 15 view pixels wide.
        assert_eq!(p[0].pixel_geometry(5.0, 10.0, 2.0), [15.0, 20.0, 15.0, 20.0]);
        let (w, h, bgra) = vt.image_bgra(5, p[0].source).unwrap();
        assert_eq!((w, h, bgra.len()), (30, 40, 30 * 40 * 4));
        assert_eq!(&bgra[..4], &[30, 20, 10, 255]);
        // The cursor moved past the image: 3 columns, 2 rows.
        assert_eq!(vt.frame().cursor_cell, Some((6, 3)));

        // A second placement of the same image, stretched over 4×1 cells.
        feed(&mut vt, "\x1b[1;1H\x1b_Ga=p,i=5,p=2,c=4,r=1,q=2\x1b\\");
        let p = vt.placements();
        assert_eq!(p.len(), 2);
        let cells = p.iter().find(|p| p.row == 0).unwrap();
        assert_eq!((cells.col, cells.width, cells.height), (0, 40, 20));
    }

    #[test]
    fn images_scroll_with_the_text_and_come_back_from_the_history() {
        let mut vt = vt();
        feed(&mut vt, &format!("\x1b[3;1H\x1b_Ga=T,f=24,s=10,v=20,i=1,q=2;{}\x1b\\", rgb(10, 20, [0, 0, 0])));
        assert_eq!(vt.placements()[0].row, 2);
        feed(&mut vt, "\x1b[10;1H\n\n");
        assert_eq!(vt.placements()[0].row, 0);
        feed(&mut vt, "\n\n\n");
        assert!(vt.placements().is_empty(), "scrolled out of view");
        vt.scroll(-4);
        assert_eq!(vt.placements()[0].row, 1, "back in view from the history");
    }

    #[test]
    fn deleting_removes_placements_and_images() {
        let mut vt = vt();
        feed(&mut vt, &format!("\x1b_Ga=T,f=24,s=1,v=1,i=5,q=2;{}\x1b\\", rgb(1, 1, [9, 9, 9])));
        feed(&mut vt, "\x1b_Ga=d,d=i,i=5,q=2\x1b\\");
        assert!(vt.placements().is_empty());
        assert!(vt.image_bgra(5, [0, 0, 1, 1]).is_some(), "lower-case d keeps the image");
        feed(&mut vt, "\x1b_Ga=d,d=I,i=5,q=2\x1b\\");
        assert!(vt.image_bgra(5, [0, 0, 1, 1]).is_none());
    }

    #[test]
    fn z_index_picks_the_layer_and_the_order() {
        let mut vt = vt();
        let px = rgb(1, 1, [1, 1, 1]);
        feed(&mut vt, &format!("\x1b_Ga=T,f=24,s=1,v=1,i=1,z=5,q=2;{px}\x1b\\"));
        feed(&mut vt, &format!("\x1b_Ga=T,f=24,s=1,v=1,i=2,z=-1,q=2;{px}\x1b\\"));
        feed(&mut vt, &format!("\x1b_Ga=T,f=24,s=1,v=1,i=3,z=-1073741825,q=2;{px}\x1b\\"));
        let p = vt.placements();
        assert_eq!(p.iter().map(|p| p.image).collect::<Vec<_>>(), vec![3, 2, 1], "bottom layer first");
        assert_eq!(p.iter().map(Placement::layer).collect::<Vec<_>>(), vec![ImageLayer::BelowBackground, ImageLayer::BelowText, ImageLayer::AboveText]);
    }

    #[test]
    fn png_rgba_and_animation_frames() {
        let mut vt = vt();
        feed(&mut vt, &format!("\x1b_Ga=T,f=100,i=4,q=2;{}\x1b\\", b64(&png(2, 3, [1, 2, 3, 128]))));
        let p = vt.placements();
        assert_eq!((p[0].width, p[0].height), (2, 3));
        assert_eq!(&vt.image_bgra(4, p[0].source).unwrap().2[..4], &[3, 2, 1, 128]);

        feed(&mut vt, &format!("\x1b_Ga=T,f=24,s=1,v=1,i=9,q=2;{}\x1b\\", rgb(1, 1, [255, 0, 0])));
        let before = vt.placements().into_iter().find(|p| p.image == 9).unwrap().generation;
        feed(&mut vt, &format!("\x1b_Ga=f,i=9,f=24,s=1,v=1,q=2;{}\x1b\\", rgb(1, 1, [0, 255, 0])));
        feed(&mut vt, "\x1b_Ga=a,i=9,c=2,q=2\x1b\\");
        let after = vt.placements().into_iter().find(|p| p.image == 9).unwrap();
        assert_ne!(after.generation, before, "a new frame is a new cache key");
        assert_eq!(&vt.image_bgra(9, after.source).unwrap().2[..4], &[0, 255, 0, 255]);
    }

    #[test]
    fn files_and_temporary_files_load_as_the_protocol_allows() {
        let dir = std::env::temp_dir();
        let pid = std::process::id();
        let mut vt = vt();
        // A file: read, left alone.
        let file = dir.join(format!("cosmo-kitty-file-{pid}.rgba"));
        std::fs::write(&file, [255, 0, 0, 255]).unwrap();
        feed(&mut vt, &format!("\x1b_Ga=T,f=32,s=1,v=1,t=f,i=1,q=2;{}\x1b\\", b64(file.to_string_lossy().as_bytes())));
        assert!(vt.image_bgra(1, [0, 0, 1, 1]).is_some());
        assert!(file.exists());
        std::fs::remove_file(&file).unwrap();
        // A temporary file: read and deleted.
        let temp = dir.join(format!("tty-graphics-protocol-cosmo-{pid}.rgba"));
        std::fs::write(&temp, [0, 255, 0, 255]).unwrap();
        feed(&mut vt, &format!("\x1b_Ga=T,f=32,s=1,v=1,t=t,i=2,q=2;{}\x1b\\", b64(temp.to_string_lossy().as_bytes())));
        assert!(vt.image_bgra(2, [0, 0, 1, 1]).is_some());
        assert!(!temp.exists(), "the protocol says the terminal deletes it");
        // A "temporary" file without the protocol's name: refused, kept.
        let other = dir.join(format!("cosmo-not-graphics-{pid}.rgba"));
        std::fs::write(&other, [0, 0, 255, 255]).unwrap();
        feed(&mut vt, &format!("\x1b_Ga=T,f=32,s=1,v=1,t=t,i=3,q=2;{}\x1b\\", b64(other.to_string_lossy().as_bytes())));
        assert!(vt.image_bgra(3, [0, 0, 1, 1]).is_none());
        assert!(other.exists());
        std::fs::remove_file(&other).unwrap();
    }

    #[test]
    fn unicode_placeholders_show_their_image_slices() {
        let mut vt = vt();
        feed(&mut vt, &format!("\x1b_Ga=T,U=1,i=7,f=24,s=20,v=20,c=2,r=2,q=2;{}\x1b\\", rgb(20, 20, [5, 6, 7])));
        // Two rows of two placeholder cells for image 7 (its id in the
        // foreground colour), at column 3.
        feed(&mut vt, "\x1b[2;4H\x1b[38;5;7m\u{10EEEE}\u{0305}\u{0305}\u{10EEEE}\u{0305}\u{030D}\x1b[3;4H\u{10EEEE}\u{030D}\u{0305}\u{10EEEE}\u{030D}\u{030D}\x1b[0m");
        let p = vt.placements();
        assert_eq!(p.len(), 1, "the rows join into one slice: {p:?}");
        let p = &p[0];
        assert_eq!((p.image, p.col, p.row, p.cell_pixels), (7, 3, 1, Some([10, 20])));
        assert_eq!(p.layer(), ImageLayer::AboveText);
        // 20×20 fitted, centred, into 2×2 cells of 10×20.
        assert_eq!((p.width, p.height, p.offset), (20, 20, [0, 10]));
        assert_eq!(p.source, [0, 0, 20, 20]);
        // The placeholder cells draw no text.
        assert!(vt.frame().rows[1][3].text.is_empty());
    }

    #[test]
    fn images_come_back_in_a_window_that_attaches() {
        let mut core = vt();
        feed(&mut core, &format!("line\r\n\x1b[3;5H\x1b_Ga=T,f=24,s=10,v=20,i=4,p=1,z=-3,q=2;{}\x1b\\", rgb(10, 20, [7, 8, 9])));
        feed(&mut core, &format!("\x1b_Ga=T,U=1,i=7,f=32,s=1,v=1,c=1,r=1,q=2;{}\x1b\\", b64(&[1, 2, 3, 4])));
        feed(&mut core, "\x1b[6;1H\x1b[38;5;7m\u{10EEEE}\u{0305}\u{0305}\x1b[0m");
        // A Sixel image (an implicit id) too.
        feed(&mut core, "\x1b[8;1H\x1bPq#1;2;0;0;100#1~~\x1b\\");
        let mut window = vt();
        window.write(&core.snapshot());
        window.write(&core.image_snapshot());
        let strip = |v: Vec<Placement>| v.into_iter().map(|p| (p.image, p.col, p.row, p.width, p.height, p.z, p.generation > 0)).collect::<Vec<_>>();
        let want = strip(core.placements());
        assert_eq!(want.len(), 3);
        assert_eq!(strip(window.placements()), want);
        assert_eq!(window.image_bgra(4, [0, 0, 1, 1]), core.image_bgra(4, [0, 0, 1, 1]));
        assert_eq!(window.frame().cursor_cell, core.frame().cursor_cell, "the cursor stays put");
        assert!(window.take_replies().is_empty(), "quiet (q=2)");
    }

    #[test]
    fn sixel_and_iterm2_images_become_kitty_images_at_the_cursor() {
        let mut vt = vt();
        // 4×12 red Sixel at row 2, col 1.
        feed(&mut vt, "\x1b[2;2H\x1bPq#1;2;100;0;0#1!4~-!4~\x1b\\after");
        let p = vt.placements();
        assert_eq!(p.len(), 1);
        assert_eq!((p[0].col, p[0].row, p[0].width, p[0].height), (1, 1, 4, 12));
        assert_eq!(&vt.image_bgra(p[0].image, p[0].source).unwrap().2[..4], &[0, 0, 255, 255]);
        // One row tall: the text goes on right after it on the same row,
        // where the image started (xterm.js' cursor rule).
        assert!(vt.active_lines()[1].contains("after"));

        let file = b64(&png(10, 45, [0, 0, 255, 255]));
        feed(&mut vt, &format!("\x1b[6;1H\x1b]1337;File=inline=1;width=10px:{file}\x07"));
        let p = vt.placements();
        assert_eq!(p.len(), 2);
        let i2 = p.iter().find(|p| p.row == 5).unwrap();
        assert_eq!((i2.width, i2.height), (10, 45));
        // Three rows tall: the cursor is on its last row.
        assert_eq!(vt.frame().cursor_cell, Some((0, 7)));
    }
}

/// While a program holds the screen (synchronized output, mode 2026) frames
/// show the last finished one, never a half-drawn one; the new one shows
/// when it lets go, and a hold never let go ends on its own.
#[test]
fn synchronized_output_shows_only_finished_frames() {
    let mut vt = Vt::new(20, 3);
    feed(&mut vt, "first");
    assert_eq!(vt.frame().text_rows()[0], "first");
    // The hold starts with the finished frame; what follows is half drawn.
    feed(&mut vt, "\x1b[?2026h\x1b[2J\x1b[Hhalf");
    let f = vt.frame();
    assert!(f.held);
    assert_eq!(f.text_rows()[0], "first");
    feed(&mut vt, " done\x1b[?2026l");
    let f = vt.frame();
    assert!(!f.held);
    assert_eq!(f.text_rows()[0], "half done");
    // Released and held again within one write: the frame in between is
    // the one shown, not the one before.
    feed(&mut vt, "\x1b[?2026h\x1b[2J\x1b[Hnext\x1b[?2026l\x1b[?2026h\x1b[2J\x1b[Hpart");
    let f = vt.frame();
    assert!(f.held);
    assert_eq!(f.text_rows()[0], "next");
    // A program that never lets go is let go of.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let f = vt.frame();
    assert!(!f.held);
    assert_eq!(f.text_rows()[0], "part");
}

/// A frame shares the rows that did not change with the frame before it;
/// a changed row, and every row after a new selection, theme or scroll, is
/// read again.
#[test]
fn frames_reuse_the_rows_that_did_not_change() {
    use std::sync::Arc;
    let changed = |a: &Frame, b: &Frame| (0..a.rows.len()).filter(|&y| !Arc::ptr_eq(&a.rows[y], &b.rows[y])).collect::<Vec<_>>();
    let mut vt = Vt::new(30, 6);
    feed(&mut vt, "one\r\ntwo\r\nthree");
    let a = vt.frame();
    let b = vt.frame();
    assert_eq!(changed(&a, &b), Vec::<usize>::new(), "nothing changed: every row shared");
    // One row written: it is read again (with the row the cursor left),
    // the others are shared.
    feed(&mut vt, "\x1b[2;1H\x1b[31mdos");
    let c = vt.frame();
    let again = changed(&b, &c);
    assert!(again.contains(&1) && again.iter().all(|y| [1, 2].contains(y)), "{again:?}");
    assert_eq!(c.text_rows()[1], "dos");
    assert_eq!(c.rows[1][0].fg, vt.theme().palette16[1]);
    // A selection paints its cells: those rows come again.
    vt.select_cells((0, 0), (2, 0));
    let d = vt.frame();
    assert!(changed(&c, &d).contains(&0));
    assert!(d.rows[0][0].selected && d.rows[0][0].bg == Some(vt.theme().selection_bg));
    vt.clear_selection();
    let e = vt.frame();
    assert!(!e.rows[0][0].selected && e.rows[0][0].bg.is_none());
    // A new theme repaints every row.
    vt.set_theme(&Theme::light());
    let f = vt.frame();
    assert_eq!(changed(&e, &f).len(), 6);
    assert_eq!(f.rows[1][0].fg, Theme::light().palette16[1]);
    // Scrolling back shows other rows.
    for i in 0..10 {
        feed(&mut vt, &format!("\r\nmore {i}"));
    }
    let g = vt.frame();
    vt.scroll(-3);
    let h = vt.frame();
    assert_eq!(changed(&g, &h).len(), 6);
    assert_eq!(h.text_rows()[5], "more 6");
}

/// Frames built from reused rows are the frames a terminal read whole
/// would give, whatever the program and the user do: output, erasing,
/// scrolling regions, wide text, links, reverse video, palette changes,
/// the alternate screen, synchronized output, selections, scrolling back,
/// themes, resizes and clearing.
#[test]
fn reused_rows_always_match_a_frame_read_whole() {
    let mut cached = Vt::new(40, 8);
    let mut whole = Vt::new(40, 8);
    let mut seed: u64 = 0x2545_f491_4f6c_dd1d;
    let mut next = |n: u64| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) % n
    };
    let ops: &[&str] = &[
        "plain line\r\n",
        "\x1b[1;33mbold yellow\x1b[0m ",
        "\x1b[3;5H\x1b[7mrev\x1b[0m",
        "\x1b[2K",
        "\x1b[2J",
        "\x1b[3J",
        "\x1b[2;6r\x1b[3S\x1b[r",
        "\x1b[2;6r\x1b[2T\x1b[r",
        "\x1b[4;1H\x1b[2L",
        "\x1b[2;1H\x1b[M",
        "\x1b[1;3H\x1b[4@",
        "\x1b[1;3H\x1b[2P",
        "\x1b[5;2H\x1b[3X",
        "界界 e\u{301} \u{2500}\u{2500}\r\n",
        "\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\ ",
        "\x1b[?5h",
        "\x1b[?5l",
        "\x1b]4;1;rgb:12/34/56\x1b\\\x1b[31mpal\x1b[0m",
        "\x1b]104\x1b\\",
        "\x1b[?1049h\x1b[Halt screen",
        "\x1b[?1049l",
        "\x1b[?2026h\x1b[2Jheld",
        "\x1b[?2026l",
        "\x1b#8",
        "\x1b[6;1H\x1b[4:3;58:2::200:10:10munder\x1b[0m\r\n",
        "\x1b[2mfaint\x1b[0m \x1b[8mhidden\x1b[0m \x1b[9mstruck\x1b[0m\r\n",
        "a\tb\x08c\r\n",
    ];
    let (mut shared, mut before) = (0, cached.frame());
    whole.frame();
    for step in 0..600 {
        let pick = next(ops.len() as u64 + 8);
        let label;
        match pick as usize {
            i if i < ops.len() => {
                label = format!("{:?}", ops[i]);
                feed(&mut cached, ops[i]);
                feed(&mut whole, ops[i]);
            }
            i => {
                label = format!("user action {}", i - ops.len());
                let (x, y) = (next(40) as u16, next(8) as u16);
                for vt in [&mut cached, &mut whole] {
                    match i - ops.len() {
                        0 => vt.select_cells((x, y), (39, 7)),
                        1 => vt.clear_selection(),
                        2 => vt.scroll(-(1 + (x % 5) as isize)),
                        3 => vt.scroll_to_bottom(),
                        4 => vt.set_theme(&if x % 2 == 0 { Theme::light() } else { Theme::dark() }),
                        5 => vt.resize(30 + x % 20, 5 + y % 5, 8, 16),
                        6 => vt.select_all(),
                        _ => {
                            vt.clear_keep_line();
                        }
                    }
                }
            }
        }
        whole.renderer.forget_rows();
        let (a, b) = (cached.frame(), whole.frame());
        let rows = |f: &Frame| f.rows.iter().map(|r| r.to_vec()).collect::<Vec<_>>();
        assert_eq!(rows(&a), rows(&b), "step {step}: {label}");
        assert_eq!((a.cursor, a.cursor_cell, a.held, a.fg, a.bg), (b.cursor, b.cursor_cell, b.held, b.fg, b.bg), "step {step}: {label}");
        shared += a.rows.iter().zip(&before.rows).filter(|(x, y)| std::sync::Arc::ptr_eq(x, y)).count();
        before = a;
    }
    assert!(shared > 1500, "rows were reused ({shared})");
}

/// A 200×60 screen as an agent leaves it: coloured, styled rows.
fn busy_screen() -> Vt {
    let mut vt = Vt::new(200, 60);
    for i in 0..120 {
        feed(&mut vt, &format!("\x1b[1;32m{i:>4}\x1b[0m \x1b[38;5;{}msrc/vt/frame.rs\x1b[0m:\x1b[33m{}\x1b[0m {} \x1b[7m rev \x1b[0m {}\r\n", i % 200, i * 7, "lorem ipsum dolor sit amet ".repeat(4), "界".repeat(10)));
    }
    vt
}

/// How long a frame takes (run with `cargo test -p cosmo-core --lib
/// frame_timings -- --ignored --nocapture`): a 200×60 screen unchanged, with
/// one changed row, and redrawn whole (a new theme).
#[test]
#[ignore]
fn frame_timings() {
    let mut vt = busy_screen();
    vt.frame();
    let time = |label: &str, vt: &mut Vt, n: u32, change: &dyn Fn(&mut Vt, u32)| {
        let mut total = std::time::Duration::ZERO;
        for i in 0..n {
            change(vt, i);
            let t = std::time::Instant::now();
            std::hint::black_box(vt.frame());
            total += t.elapsed();
        }
        println!("{label:<40} {:>8.3} ms/frame", total.as_secs_f64() * 1000.0 / n as f64);
    };
    time("200x60, nothing changed", &mut vt, 200, &|_, _| {});
    time("200x60, one row changed", &mut vt, 200, &|vt, i| feed(vt, &format!("\x1b[30;1H\x1b[2K\x1b[35mrow {i}\x1b[0m")));
    time("200x60, all rows (theme)", &mut vt, 50, &|vt, i| vt.set_theme(&if i % 2 == 0 { Theme::light() } else { Theme::dark() }));
}

/// Compressed history reads back as it was: the text, a search through
/// it, a selection and the viewport, and frames; reading it brings it back
/// whole (more memory) until the terminal is left alone again.
#[test]
fn compressed_history_reads_back_unchanged() {
    let mut vt = Vt::new(120, 20);
    for i in 0..6_000 {
        feed(&mut vt, &format!("\x1b[3{}mline {i:>5}\x1b[0m {}\r\n", i % 8, "the quick brown fox jumps over the lazy dog ".repeat(2)));
    }
    let text = vt.history_text();
    let top = { vt.scroll(-100_000); let f = vt.frame(); vt.scroll_to_bottom(); f.text_rows() };
    let before = vt.memory();
    let mut steps = 0;
    while vt.compress_step() {
        steps += 1;
        assert!(steps < 10_000, "compression never finishes");
    }
    let after = vt.memory();
    if !after.compressible {
        // Not on this system: nothing else to check.
        assert_eq!(after.resident, before.resident);
        return;
    }
    assert!(after.resident * 2 < before.resident, "{before:?} -> {after:?}");
    assert_eq!(vt.history_text(), text);
    vt.scroll(-100_000);
    assert_eq!(vt.frame().text_rows(), top);
    vt.select_cells((0, 0), (9, 0));
    assert_eq!(vt.selection_text().as_deref(), Some(top[0].get(..10).unwrap_or_default()));
    vt.clear_selection();
    vt.scroll_to_bottom();
    vt.set_search("line    17 ");
    for _ in 0..100_000 {
        if vt.search_progress().complete {
            break;
        }
        vt.progress_search();
    }
    assert_eq!(vt.search_progress().total, 1);
    // Idle compression waits for a quiet terminal, and a terminal it
    // compressed stays done until something happens.
    let mut idle = Vt::new(80, 10);
    for i in 0..3_000 {
        feed(&mut idle, &format!("{i} {}\r\n", "abc ".repeat(15)));
    }
    assert!(!idle.compress_when_idle(), "not yet idle");
    idle.squeeze.since -= COMPRESS_IDLE;
    let mut passes = 0;
    while idle.compress_when_idle() {
        passes += 1;
        assert!(passes < 10_000);
    }
    assert!(passes > 0 && idle.memory().compressed > 0);
    // Reading it all back (a save) brings it back whole: compressed again
    // after another quiet spell.
    let _ = idle.history_text();
    assert_eq!(idle.memory().compressed, 0);
    assert!(!idle.compress_when_idle(), "the wait starts again");
    idle.squeeze.since -= COMPRESS_IDLE;
    while idle.compress_when_idle() {}
    assert!(idle.memory().compressed > 0);
    feed(&mut idle, "more\r\n");
    assert!(!idle.compress_when_idle(), "output starts the wait again");
}

/// What a terminal with a full history takes (run with `cargo test -p
/// cosmo-core --lib history_memory -- --ignored --nocapture`): 12 000
/// lines into the default 10 000-line history, as the core and the app's
/// copy each hold it, then compressed (as when left alone), then a copy
/// that keeps 2 000 lines. Two kinds of output: this crate's source with
/// line numbers and colours (a build log, a diff), and a repeated line.
#[test]
#[ignore]
fn history_memory() {
    let mb = |b: u64| b as f64 / 1_048_576.;
    let source: Vec<&str> = [include_str!("frame.rs"), include_str!("mod.rs"), include_str!("../term.rs"), include_str!("../ptyd/server.rs"), include_str!("../shells.rs")].iter().flat_map(|f| f.lines()).collect();
    let code = |i: usize| format!("\x1b[2m{i:>6}\x1b[0m \x1b[3{}m{}\x1b[0m\r\n", i % 7 + 1, source[i % source.len()].chars().take(190).collect::<String>());
    let same = |i: usize| format!("\x1b[1;32m{i:>6}\x1b[0m \x1b[38;5;{}m{}\x1b[0m\r\n", i % 200, "lorem ipsum dolor sit amet, consectetur adipiscing ".repeat(4));
    for (name, line) in [("source listing", &code as &dyn Fn(usize) -> String), ("repeated line", &same)] {
        let fill = |vt: &mut Vt| (0..12_000).for_each(|i| feed(vt, &line(i)));
        let mut full = Vt::new(200, 60);
        fill(&mut full);
        let m = full.memory();
        while full.compress_step() {}
        let c = full.memory();
        let mut window = Vt::new(200, 60);
        unsafe { super::set_history_lines(window.term, 2_000) };
        fill(&mut window);
        let w = window.memory();
        println!("{name}: full history ({} rows) {:.1} MB, compressed {:.1} MB; a 2 000-line copy ({} rows) {:.1} MB", full.scrollbar().total, mb(m.resident), mb(c.resident), window.scrollbar().total, mb(w.resident));
    }
}
