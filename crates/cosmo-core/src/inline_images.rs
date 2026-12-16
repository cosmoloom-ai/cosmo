//! Inline images in terminals, around what Ghostty's emulator already does.
//!
//! Kitty graphics (transmit, display, delete, direct / file / temporary-file
//! / shared-memory transmission, PNG and raw RGB(A), placement by cursor or
//! cells, Unicode placeholders, z-index, animation frames, queries) are
//! Ghostty's own ([`crate::vt`] switches them on with the limits). This module
//! adds what an embedder must:
//!
//! - **PNG decoding** for Ghostty (libghostty-vt leaves it to the host; as
//!   `decode_png`), bounded.
//! - **Sixel** (`DCS … q … ST`) and **iTerm2 inline images**
//!   (`OSC 1337 ; File=…:<base64> BEL`), with the limits of xterm.js' image
//!   addon (8 MB per sequence, the cursor left on the image's last row at its
//!   first column). Each is decoded here and handed to Ghostty as a Kitty
//!   image placed at the cursor ([`StreamImages`]), so all images share one
//!   store, one memory cap and one renderer.
//! - **The background core's relay** ([`KittyRelay`]): the core's emulator
//!   reads a temporary-file (or Linux shared-memory) image and deletes it, as
//!   the protocol says, before the window's emulator sees the same command.
//!   The core hands the window its own copy (server likewise reads
//!   the file and forwards the pixels to its client).

use base64::Engine;
use std::path::{Path, PathBuf};

/// Most bytes one Sixel or iTerm2 sequence may carry; a longer one is dropped.
pub const MAX_SEQUENCE_BYTES: usize = 8 * 1024 * 1024;
/// Most pixels one decoded image may have (32 MB of RGBA).
pub const MAX_PIXELS: u64 = 8_000_000;
/// Ghostty's own bound on an image's width and height.
pub const MAX_DIMENSION: u32 = 10_000;
/// Most pixel writes one Sixel image may make. Painting the same rows
/// again (one pass per colour, `$` back to the left edge) allocates
/// nothing new, so [`MAX_PIXELS`] alone would let a short sequence keep
/// the decoder (and the session's lock) busy for minutes; an honest image
/// sets each pixel about once.
const MAX_SIXEL_WORK: u64 = 4 * MAX_PIXELS;
/// Image memory a terminal may hold (Cosmo's limit, handed to Ghostty).
pub const STORAGE_LIMIT_BYTES: u64 = 64 * 1024 * 1024;
/// Largest escape sequence Ghostty buffers (`APC_MAX_BYTES`).
pub const APC_MAX_BYTES: usize = 16 * 1024 * 1024;

const B64: base64::engine::GeneralPurpose = base64::engine::GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    base64::engine::GeneralPurposeConfig::new().with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
);

/// An image as 8-bit RGBA, row by row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rgba {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

/// The terminal's size, for iTerm2's cell and percent sizes and for moving
/// the cursor past an image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geometry {
    pub cols: u16,
    pub rows: u16,
    pub cell_w: u32,
    pub cell_h: u32,
}

// ---- decoding ----------------------------------------------------------------

fn limits() -> image::Limits {
    let mut l = image::Limits::default();
    l.max_image_width = Some(MAX_DIMENSION);
    l.max_image_height = Some(MAX_DIMENSION);
    l.max_alloc = Some(MAX_PIXELS * 4 * 2);
    l
}

/// A PNG, JPEG or GIF (its first frame) as RGBA, within the limits.
pub fn decode_image(bytes: &[u8]) -> Option<Rgba> {
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?;
    reader.limits(limits());
    let img = reader.decode().ok()?;
    if u64::from(img.width()) * u64::from(img.height()) > MAX_PIXELS {
        return None;
    }
    let rgba = img.into_rgba8();
    Some(Rgba { width: rgba.width(), height: rgba.height(), data: rgba.into_raw() })
}

/// A PNG as RGBA (Ghostty's decode callback for Kitty `f=100`).
pub fn decode_png(bytes: &[u8]) -> Option<Rgba> {
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), image::ImageFormat::Png);
    reader.limits(limits());
    let img = reader.decode().ok()?;
    let rgba = img.into_rgba8();
    Some(Rgba { width: rgba.width(), height: rgba.height(), data: rgba.into_raw() })
}

// ---- Sixel --------------------------------------------------------------------

/// The VT340's 16 colours (xterm's sixel defaults), in percent.
const VT340: [(u8, u8, u8); 16] = [
    (0, 0, 0),
    (20, 20, 80),
    (80, 13, 13),
    (20, 80, 20),
    (80, 20, 80),
    (20, 80, 80),
    (80, 80, 20),
    (53, 53, 53),
    (26, 26, 26),
    (33, 33, 60),
    (60, 26, 26),
    (33, 60, 33),
    (60, 33, 60),
    (33, 60, 60),
    (60, 60, 33),
    (80, 80, 80),
];

fn pct(v: u32) -> u8 {
    ((v.min(100) * 255 + 50) / 100) as u8
}

fn rgba(r: u8, g: u8, b: u8) -> u32 {
    u32::from_le_bytes([r, g, b, 255])
}

/// DEC's HLS (hue 0 = blue, 120 = red, 240 = green) as RGB.
fn hls(h: u32, l: u32, s: u32) -> u32 {
    let h = ((h % 360) + 240) % 360;
    let (l, s) = (l.min(100) as f32 / 100.0, s.min(100) as f32 / 100.0);
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let hp = h as f32 / 60.0;
    let x = c * (1.0 - (hp % 2.0 - 1.0).abs());
    let (r, g, b) = match hp as u32 {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let m = l - c / 2.0;
    let to = |v: f32| ((v + m).clamp(0.0, 1.0) * 255.0).round() as u8;
    rgba(to(r), to(g), to(b))
}

/// A Sixel image: `body` is everything after `ESC P` up to the string
/// terminator (parameters, `q`, the data). Unset pixels are transparent when
/// the second parameter is 1, else colour register 0 (the VT340's
/// background).
pub fn decode_sixel(body: &[u8]) -> Option<Rgba> {
    let q = body.iter().position(|b| *b == b'q')?;
    let params: Vec<u32> = std::str::from_utf8(&body[..q]).ok()?.split(';').map(|p| p.parse().unwrap_or(0)).collect();
    let transparent = params.get(1) == Some(&1);
    let data = &body[q + 1..];

    let mut palette = [rgba(0, 0, 0); 256];
    for (i, (r, g, b)) in VT340.iter().enumerate() {
        palette[i] = rgba(pct(u32::from(*r)), pct(u32::from(*g)), pct(u32::from(*b)));
    }
    let mut color = palette[0];
    // 0 = never drawn.
    let mut rows: Vec<Vec<u32>> = Vec::new();
    let mut pixels: u64 = 0;
    // Pixel writes so far (repaints included): see `MAX_SIXEL_WORK`.
    let mut work: u64 = 0;
    let (mut x, mut band) = (0u32, 0u32);
    let (mut raster_w, mut raster_h) = (0u32, 0u32);
    let mut drawn = false;

    let mut i = 0;
    let number = |i: &mut usize| -> u32 {
        let mut n: u32 = 0;
        while *i < data.len() && data[*i].is_ascii_digit() {
            n = n.saturating_mul(10).saturating_add(u32::from(data[*i] - b'0'));
            *i += 1;
        }
        n
    };
    let numbers = |i: &mut usize| -> Vec<u32> {
        let mut out = vec![number(i)];
        while *i < data.len() && data[*i] == b';' {
            *i += 1;
            out.push(number(i));
        }
        out
    };
    while i < data.len() {
        let c = data[i];
        match c {
            b'"' => {
                i += 1;
                let n = numbers(&mut i);
                if !drawn {
                    raster_w = n.get(2).copied().unwrap_or(0).min(MAX_DIMENSION);
                    raster_h = n.get(3).copied().unwrap_or(0).min(MAX_DIMENSION);
                }
            }
            b'#' => {
                i += 1;
                let n = numbers(&mut i);
                let reg = (n[0] as usize) % palette.len();
                if n.len() >= 5 {
                    palette[reg] = match n[1] {
                        1 => hls(n[2], n[3], n[4]),
                        2 => rgba(pct(n[2]), pct(n[3]), pct(n[4])),
                        _ => palette[reg],
                    };
                }
                color = palette[reg];
            }
            b'$' => {
                x = 0;
                i += 1;
            }
            b'-' => {
                x = 0;
                band += 1;
                i += 1;
            }
            b'!' | b'?'..=b'~' => {
                let repeat = if c == b'!' {
                    i += 1;
                    let n = number(&mut i).max(1);
                    if i >= data.len() || !(b'?'..=b'~').contains(&data[i]) {
                        continue;
                    }
                    n
                } else {
                    1
                };
                let bits = data[i] - b'?';
                i += 1;
                drawn = true;
                let top = band.saturating_mul(6);
                let end = x.saturating_add(repeat).min(MAX_DIMENSION);
                if bits != 0 && x < end {
                    for bit in 0..6u32 {
                        if bits & (1 << bit) == 0 {
                            continue;
                        }
                        let y = top + bit;
                        if y >= MAX_DIMENSION {
                            break;
                        }
                        let y = y as usize;
                        if rows.len() <= y {
                            rows.resize_with(y + 1, Vec::new);
                        }
                        work += u64::from(end - x);
                        if work > MAX_SIXEL_WORK {
                            return None;
                        }
                        let row = &mut rows[y];
                        if row.len() < end as usize {
                            pixels += end as u64 - row.len() as u64;
                            if pixels > MAX_PIXELS {
                                return None;
                            }
                            row.resize(end as usize, 0);
                        }
                        row[x as usize..end as usize].fill(color);
                    }
                }
                x = end;
            }
            _ => i += 1,
        }
    }
    let width = rows.iter().map(Vec::len).max().unwrap_or(0).max(raster_w as usize) as u32;
    let height = (rows.len() as u32).max(raster_h);
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return None;
    }
    let background = if transparent { 0 } else { palette[0] };
    let mut out = Vec::with_capacity(width as usize * height as usize * 4);
    for y in 0..height as usize {
        let row = rows.get(y).map(Vec::as_slice).unwrap_or(&[]);
        for x in 0..width as usize {
            let p = row.get(x).copied().filter(|p| *p != 0).unwrap_or(background);
            out.extend_from_slice(&p.to_le_bytes());
        }
    }
    Some(Rgba { width, height, data: out })
}

// ---- iTerm2 ------------------------------------------------------------------

/// A width or height of iTerm2's inline image protocol.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Dim {
    Auto,
    Cells(f64),
    Px(f64),
    Percent(f64),
}

fn dim(v: Option<&str>) -> Dim {
    let Some(v) = v.map(str::trim).filter(|v| !v.is_empty() && *v != "auto") else { return Dim::Auto };
    let num = |s: &str| s.trim().parse::<f64>().ok().filter(|n| n.is_finite() && *n > 0.0);
    if let Some(n) = v.strip_suffix("px").and_then(num) {
        Dim::Px(n)
    } else if let Some(n) = v.strip_suffix('%').and_then(num) {
        Dim::Percent(n)
    } else {
        num(v).map_or(Dim::Auto, Dim::Cells)
    }
}

impl Dim {
    fn px(self, cell: u32, area: f64) -> Option<f64> {
        match self {
            Dim::Auto => None,
            Dim::Cells(n) => Some(n * f64::from(cell)),
            Dim::Px(n) => Some(n),
            Dim::Percent(n) => Some(area * n / 100.0),
        }
    }
}

/// The size an iTerm2 image is shown at, in pixels (its `width`, `height`
/// and `preserveAspectRatio`; an image without a size fits the terminal's
/// width).
fn iterm2_size(image: (u32, u32), w: Dim, h: Dim, keep_ratio: bool, g: Geometry) -> (u32, u32) {
    let (iw, ih) = (f64::from(image.0.max(1)), f64::from(image.1.max(1)));
    let (area_w, area_h) = (f64::from(g.cols) * f64::from(g.cell_w), f64::from(g.rows) * f64::from(g.cell_h));
    let (tw, th) = match (w.px(g.cell_w, area_w), h.px(g.cell_h, area_h)) {
        (None, None) => {
            let s = if iw > area_w && area_w > 0.0 { area_w / iw } else { 1.0 };
            (iw * s, ih * s)
        }
        (Some(w), None) => (w, if keep_ratio { ih * w / iw } else { ih }),
        (None, Some(h)) => (if keep_ratio { iw * h / ih } else { iw }, h),
        (Some(w), Some(h)) if keep_ratio => {
            let s = (w / iw).min(h / ih);
            (iw * s, ih * s)
        }
        (Some(w), Some(h)) => (w, h),
    };
    let (mut tw, mut th) = (tw.round().clamp(1.0, f64::from(MAX_DIMENSION)), th.round().clamp(1.0, f64::from(MAX_DIMENSION)));
    if tw * th > MAX_PIXELS as f64 {
        let s = (MAX_PIXELS as f64 / (tw * th)).sqrt();
        tw = (tw * s).floor().max(1.0);
        th = (th * s).floor().max(1.0);
    }
    (tw as u32, th as u32)
}

/// An iTerm2 inline image: `body` is the OSC's text after `ESC ]`
/// (`1337;File=<args>:<base64>`). Only `inline=1` files show (others are
/// downloads, which Cosmo doesn't take).
pub fn decode_iterm2(body: &[u8], g: Geometry) -> Option<Rgba> {
    let rest = body.strip_prefix(b"1337;File=")?;
    let colon = rest.iter().position(|b| *b == b':')?;
    let args = std::str::from_utf8(&rest[..colon]).ok()?;
    let arg = |k: &str| args.split(';').find_map(|kv| kv.split_once('=').filter(|(key, _)| key.trim() == k).map(|(_, v)| v.trim()));
    if arg("inline") != Some("1") {
        return None;
    }
    if arg("size").and_then(|s| s.parse::<usize>().ok()).is_some_and(|s| s > MAX_SEQUENCE_BYTES) {
        return None;
    }
    let payload: Vec<u8> = rest[colon + 1..].iter().copied().filter(|b| !b.is_ascii_whitespace()).collect();
    let bytes = B64.decode(payload).ok()?;
    let img = decode_image(&bytes)?;
    let keep = arg("preserveAspectRatio") != Some("0");
    let (tw, th) = iterm2_size((img.width, img.height), dim(arg("width")), dim(arg("height")), keep, g);
    if (tw, th) == (img.width, img.height) {
        return Some(img);
    }
    let buf = image::RgbaImage::from_raw(img.width, img.height, img.data)?;
    let scaled = image::imageops::resize(&buf, tw, th, image::imageops::FilterType::Triangle);
    Some(Rgba { width: tw, height: th, data: scaled.into_raw() })
}

// ---- handing images to Ghostty -------------------------------------------------

/// Base64 per Kitty chunk (the protocol's limit is 4096).
const CHUNK: usize = 4096;

/// A Kitty command with `data` as its payload in base64 chunks: the
/// first carries `control`, the rest only `m` (the protocol's chunking).
pub fn kitty_chunked(control: &str, data: &[u8]) -> Vec<u8> {
    let b64 = base64::engine::general_purpose::STANDARD.encode(data);
    let mut out = Vec::with_capacity(b64.len() + b64.len() / CHUNK * 16 + control.len() + 16);
    let chunks: Vec<&[u8]> = b64.as_bytes().chunks(CHUNK).collect();
    let n = chunks.len().max(1);
    for i in 0..n {
        let more = u8::from(i + 1 < n);
        if i == 0 {
            out.extend_from_slice(format!("\x1b_G{control},m={more};").as_bytes());
        } else {
            out.extend_from_slice(format!("\x1b_Gm={more};").as_bytes());
        }
        out.extend_from_slice(chunks.get(i).copied().unwrap_or(&[]));
        out.extend_from_slice(b"\x1b\\");
    }
    out
}

/// Kitty commands that show `img` at the cursor without moving it
/// (`a=T,f=32,C=1,q=2`, in chunks), then line feeds that leave the cursor
/// on the image's last row at its first column (xterm.js' image addon).
pub fn kitty_place(img: &Rgba, cell_h: u32) -> Vec<u8> {
    let mut out = kitty_chunked(&format!("a=T,f=32,s={},v={},C=1,q=2", img.width, img.height), &img.data);
    let rows = img.height.div_ceil(cell_h.max(1)).max(1);
    out.extend(std::iter::repeat_n(b'\n', rows as usize - 1));
    out
}

// ---- pulling sequences out of a stream ---------------------------------------

/// An escape string's introducer: `ESC _` (APC), `ESC P` (DCS), `ESC ]` (OSC).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Intro {
    Apc,
    Dcs,
    Osc,
}

/// What to do with a string whose first bytes (after the introducer) are known.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Want {
    /// Not sure yet: keep the bytes back.
    More,
    /// Take the whole string out of the stream.
    Take,
    /// Leave it in the stream.
    Pass,
}

/// One piece of a stream, in order: bytes to pass on, or a string taken out
/// (its bytes after the introducer, without the terminator).
#[derive(Debug, PartialEq, Eq)]
pub enum Piece<'a> {
    Pass(&'a [u8]),
    Seq(Intro, &'a [u8]),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum State {
    #[default]
    Ground,
    Esc,
    Head(Intro),
    Body(Intro),
    BodyEsc(Intro),
    /// Too long: dropped up to its end.
    Skip(Intro),
    SkipEsc(Intro),
}

/// Takes chosen escape strings out of a byte stream that arrives in pieces
/// (a string may be split anywhere). Everything else passes on unchanged
/// and in order; bytes are held back only while a string's start is
/// undecided. A taken string longer than `limit` is dropped.
pub struct Capture {
    state: State,
    held: Vec<u8>,
    decide: fn(Intro, &[u8]) -> Want,
    limit: usize,
    /// Undecided heads longer than this pass.
    head_limit: usize,
}

const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;

impl Capture {
    pub fn new(decide: fn(Intro, &[u8]) -> Want, limit: usize, head_limit: usize) -> Self {
        Capture { state: State::Ground, held: Vec::new(), decide, limit, head_limit }
    }

    /// Nothing held back, no string open.
    pub fn idle(&self) -> bool {
        self.state == State::Ground
    }

    /// Forget a half-seen string (its held bytes are dropped).
    pub fn reset(&mut self) {
        self.state = State::Ground;
        self.held.clear();
    }

    pub fn feed(&mut self, bytes: &[u8], out: &mut dyn FnMut(Piece)) {
        let mut start = 0;
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            match self.state {
                State::Ground => match bytes[i..].iter().position(|c| *c == ESC) {
                    None => i = bytes.len(),
                    Some(k) => {
                        i += k;
                        if i > start {
                            out(Piece::Pass(&bytes[start..i]));
                        }
                        self.held.clear();
                        self.held.push(ESC);
                        self.state = State::Esc;
                        i += 1;
                        start = i;
                    }
                },
                State::Esc => {
                    let intro = match b {
                        b'_' => Some(Intro::Apc),
                        b'P' => Some(Intro::Dcs),
                        b']' => Some(Intro::Osc),
                        _ => None,
                    };
                    match intro {
                        Some(x) => {
                            self.held.push(b);
                            self.state = State::Head(x);
                            i += 1;
                        }
                        None => {
                            // Not a string: the ESC goes on, `b` is looked at again.
                            out(Piece::Pass(&self.held));
                            self.held.clear();
                            self.state = State::Ground;
                        }
                    }
                    start = i;
                }
                State::Head(x) => {
                    if b == ESC || b == CAN || b == SUB || (b == BEL && x == Intro::Osc) {
                        // Ended before it was decided: not ours.
                        out(Piece::Pass(&self.held));
                        self.held.clear();
                        self.state = State::Ground;
                        start = i;
                        continue;
                    }
                    self.held.push(b);
                    i += 1;
                    start = i;
                    match (self.decide)(x, &self.held[2..]) {
                        Want::Take => self.state = State::Body(x),
                        Want::More if self.held.len() <= self.head_limit => {}
                        _ => {
                            out(Piece::Pass(&self.held));
                            self.held.clear();
                            self.state = State::Ground;
                        }
                    }
                }
                State::Body(x) | State::Skip(x) => {
                    let skip = matches!(self.state, State::Skip(_));
                    let end = bytes[i..].iter().position(|c| *c == ESC || *c == CAN || *c == SUB || (*c == BEL && x == Intro::Osc));
                    let run = &bytes[i..i + end.unwrap_or(bytes.len() - i)];
                    if !skip {
                        if self.held.len() + run.len() > self.limit {
                            self.held.clear();
                            self.state = State::Skip(x);
                        } else {
                            self.held.extend_from_slice(run);
                        }
                    }
                    i += run.len();
                    if end.is_some() {
                        let c = bytes[i];
                        i += 1;
                        let skip = matches!(self.state, State::Skip(_));
                        match c {
                            ESC => self.state = if skip { State::SkipEsc(x) } else { State::BodyEsc(x) },
                            BEL => {
                                if !skip {
                                    out(Piece::Seq(x, &self.held[2..]));
                                }
                                self.held.clear();
                                self.state = State::Ground;
                            }
                            // CAN / SUB cancel the string.
                            _ => {
                                self.held.clear();
                                self.state = State::Ground;
                            }
                        }
                    }
                    start = i;
                }
                State::BodyEsc(x) | State::SkipEsc(x) => {
                    if matches!(self.state, State::BodyEsc(_)) {
                        out(Piece::Seq(x, &self.held[2..]));
                    }
                    self.held.clear();
                    if b == b'\\' {
                        self.state = State::Ground;
                        i += 1;
                    } else {
                        // An ESC that starts something else ends the string.
                        self.held.push(ESC);
                        self.state = State::Esc;
                    }
                    start = i;
                }
            }
        }
        if self.state == State::Ground && start < bytes.len() {
            out(Piece::Pass(&bytes[start..]));
        }
    }
}

/// Sixel (`DCS [P1;P2;P3] q`) and iTerm2 files (`OSC 1337;File=`).
fn wants_inline_image(intro: Intro, head: &[u8]) -> Want {
    match intro {
        Intro::Dcs => match head.last() {
            Some(b'q') if head[..head.len() - 1].iter().all(|c| c.is_ascii_digit() || *c == b';') => Want::Take,
            Some(c) if c.is_ascii_digit() || *c == b';' => Want::More,
            _ => Want::Pass,
        },
        Intro::Osc => {
            const FILE: &[u8] = b"1337;File=";
            if !FILE.starts_with(&head[..head.len().min(FILE.len())]) {
                Want::Pass
            } else if head.len() >= FILE.len() {
                Want::Take
            } else {
                Want::More
            }
        }
        Intro::Apc => Want::Pass,
    }
}

/// Sixel and iTerm2 images in a terminal's output, turned into Kitty images
/// for Ghostty (see the module docs).
pub struct StreamImages {
    capture: Capture,
}

impl Default for StreamImages {
    fn default() -> Self {
        StreamImages { capture: Capture::new(wants_inline_image, MAX_SEQUENCE_BYTES, 64) }
    }
}

impl StreamImages {
    /// Feed program output; `write` gets what the emulator should see, in
    /// order (images as Kitty commands).
    pub fn feed(&mut self, bytes: &[u8], g: Geometry, write: &mut dyn FnMut(&[u8])) {
        self.capture.feed(bytes, &mut |piece| match piece {
            Piece::Pass(b) => write(b),
            Piece::Seq(Intro::Dcs, body) => {
                if let Some(img) = decode_sixel(body) {
                    write(&kitty_place(&img, g.cell_h));
                }
            }
            Piece::Seq(Intro::Osc, body) => {
                if let Some(img) = decode_iterm2(body, g) {
                    write(&kitty_place(&img, g.cell_h));
                }
            }
            Piece::Seq(Intro::Apc, _) => {}
        });
    }
}

// ---- the background core's relay ----------------------------------------------

/// Kitty commands sent through a file the terminal deletes: `t=t`, and on
/// Linux `t=s` (a shared-memory object is a file in `/dev/shm` there).
fn wants_kitty_temp(intro: Intro, head: &[u8]) -> Want {
    if intro != Intro::Apc || head.first().is_some_and(|c| *c != b'G') {
        return Want::Pass;
    }
    if head.last() != Some(&b';') {
        return Want::More;
    }
    let control = &head[1..head.len() - 1];
    let medium = control.split(|c| *c == b',').find_map(|kv| kv.strip_prefix(b"t="));
    match medium {
        Some(b"t") => Want::Take,
        Some(b"s") if cfg!(target_os = "linux") => Want::Take,
        _ => Want::Pass,
    }
}

/// Hard-to-guess hex (std's per-instance random SipHash keys, from the OS).
fn random_hex() -> String {
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let word = || {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(N.fetch_add(1, Ordering::Relaxed));
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        h.finish()
    };
    format!("{:016x}{:016x}", word(), word())
}

/// A folder this process made and only its user can enter: a real folder
/// (not a link), owned by us, mode 0700 on Unix.
fn private_dir_ok(dir: &Path) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(dir) else { return false };
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // SAFETY: geteuid has no preconditions.
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return false;
        }
    }
    true
}

/// Make a new private folder at `dir` (fails if anything is there already).
fn make_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    let b = {
        use std::os::unix::fs::DirBuilderExt;
        let mut b = std::fs::DirBuilder::new();
        b.mode(0o700);
        b
    };
    #[cfg(not(unix))]
    let b = std::fs::DirBuilder::new();
    b.create(dir)?;
    if private_dir_ok(dir) { Ok(()) } else { Err(std::io::Error::other("not a private folder")) }
}

const RELAY_PREFIX: &str = "cosmo-tty-graphics-protocol-";

/// Leftover copies in a folder of ours.
fn sweep_files(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > RELAY_STALE);
        if old {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

/// Relay folders that ended processes left: ours only (private, owned by
/// us), their stale copies, then the folder if that left it empty.
fn sweep_relay_dirs() {
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else { return };
    for e in entries.flatten() {
        let path = e.path();
        if !e.file_name().to_string_lossy().starts_with(RELAY_PREFIX) || !private_dir_ok(&path) {
            continue;
        }
        let idle = std::fs::symlink_metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > RELAY_STALE);
        if idle {
            sweep_files(&path);
            let _ = std::fs::remove_dir(&path);
        }
    }
}

/// The folder for the window's copies: this process's own folder with a
/// random name inside the system's temporary folder (where the protocol
/// lets the window's emulator read and delete a `t=t` file; its name says
/// `tty-graphics-protocol`). Made fresh with mode 0700, never one that was
/// already there, and checked before each use; remade if it went away.
pub fn relay_dir() -> Option<PathBuf> {
    static DIR: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);
    let mut dir = DIR.lock().ok()?;
    if let Some(d) = dir.as_ref().filter(|d| private_dir_ok(d)) {
        return Some(d.clone());
    }
    sweep_relay_dirs();
    for _ in 0..4 {
        let d = std::env::temp_dir().join(format!("{RELAY_PREFIX}{}", random_hex()));
        if make_private_dir(&d).is_ok() {
            *dir = Some(d.clone());
            return Some(d);
        }
    }
    None
}

/// Write `bytes` to a new file at `path`: never one that exists, never
/// through a link (O_EXCL), mode 0600 on Unix.
fn write_new_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.open(path)?;
    f.write_all(bytes).inspect_err(|_| {
        let _ = std::fs::remove_file(path);
    })
}

/// Whether a temporary-file image may be read: a regular file in a
/// temporary folder (the system's, `/tmp`, `/dev/shm`) whose path says
/// `tty-graphics-protocol`, no bigger than the image memory (Ghostty's and
/// kitty's rules for `t=t`). Windows network paths are never opened.
pub fn readable_temp_file(path: &Path) -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let s = path.as_os_str().to_string_lossy();
        let b = s.as_bytes();
        // Only `X:\…`: no UNC, device or relative paths.
        if b.len() < 3 || !b[0].is_ascii_alphabetic() || b[1] != b':' || !(b[2] == b'\\' || b[2] == b'/') {
            return None;
        }
    }
    if !path.is_absolute() {
        return None;
    }
    let real = path.canonicalize().ok()?;
    let meta = std::fs::metadata(&real).ok()?;
    if !meta.is_file() || meta.len() > STORAGE_LIMIT_BYTES {
        return None;
    }
    if !real.to_string_lossy().contains("tty-graphics-protocol") {
        return None;
    }
    let mut dirs = vec![std::env::temp_dir()];
    if cfg!(unix) {
        dirs.extend(["/tmp", "/dev/shm", "/private/tmp"].map(PathBuf::from));
    }
    let inside = dirs.iter().filter_map(|d| d.canonicalize().ok()).any(|d| real.starts_with(&d));
    inside.then_some(real)
}

/// A shared-memory object's file (Linux: `/dev/shm/<name>`).
fn shm_file(name: &[u8]) -> Option<PathBuf> {
    let name = std::str::from_utf8(name).ok()?.trim_start_matches('/');
    if name.is_empty() || name.contains('/') || name == "." || name == ".." {
        return None;
    }
    let path = Path::new("/dev/shm").join(name);
    let meta = std::fs::metadata(&path).ok()?;
    (meta.is_file() && meta.len() <= STORAGE_LIMIT_BYTES).then_some(path)
}

/// Copies older than this are left over (a window that never read its copy).
const RELAY_STALE: std::time::Duration = std::time::Duration::from_secs(120);

/// The window's copy of an image file, in [`relay_dir`] under a random
/// name; leftovers there (a window that never read its copy) go.
fn copy_for_window(from: &Path) -> Option<PathBuf> {
    let dir = relay_dir()?;
    sweep_files(&dir);
    let bytes = std::fs::read(from).ok().filter(|b| b.len() as u64 <= STORAGE_LIMIT_BYTES)?;
    let to = dir.join(format!("relay-{}", random_hex()));
    write_new_private(&to, &bytes).ok()?;
    Some(to)
}

/// The background core's side of temporary-file images (see the module
/// docs): run on a session's output before its emulator sees it; what it
/// returns goes to the windows attached instead of the raw output.
pub struct KittyRelay {
    capture: Capture,
}

impl Default for KittyRelay {
    fn default() -> Self {
        KittyRelay { capture: Capture::new(wants_kitty_temp, 64 * 1024, 4096) }
    }
}

impl KittyRelay {
    pub fn reset(&mut self) {
        self.capture.reset();
    }

    pub fn relay(&mut self, bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(bytes.len());
        self.capture.feed(bytes, &mut |piece| match piece {
            Piece::Pass(b) => out.extend_from_slice(b),
            Piece::Seq(_, body) => out.extend_from_slice(&relay_command(body)),
        });
        out
    }
}

/// One `t=t` / `t=s` command (`G<control>;<payload>`) for the window: its
/// payload names a fresh copy (as `t=t`); unchanged when the file may not
/// be read.
fn relay_command(body: &[u8]) -> Vec<u8> {
    let unchanged = || [b"\x1b_".as_slice(), body, b"\x1b\\"].concat();
    let Some(semi) = body.iter().position(|c| *c == b';') else { return unchanged() };
    let (control, payload) = (&body[1..semi], &body[semi + 1..]);
    let Ok(name) = B64.decode(payload) else { return unchanged() };
    let shm = control.split(|c| *c == b',').any(|kv| kv == b"t=s");
    let source = if shm {
        shm_file(&name)
    } else {
        String::from_utf8(name).ok().and_then(|p| readable_temp_file(Path::new(&p)))
    };
    let Some(copy) = source.and_then(|s| copy_for_window(&s)) else { return unchanged() };
    let control: Vec<&[u8]> = control.split(|c| *c == b',').map(|kv| if kv == b"t=s" { b"t=t".as_slice() } else { kv }).collect();
    let path = base64::engine::general_purpose::STANDARD.encode(copy.to_string_lossy().as_bytes());
    [b"\x1b_G".as_slice(), &control.join(&b','), b";", path.as_bytes(), b"\x1b\\"].concat()
}

// ---- Unicode placeholders ------------------------------------------------------

/// The row/column index a Kitty placeholder diacritic stands for (Ghostty's
/// own table).
pub fn placeholder_diacritic(codepoint: u32) -> Option<u32> {
    use std::collections::HashMap;
    use std::sync::OnceLock;
    static MAP: OnceLock<HashMap<u32, u32>> = OnceLock::new();
    let map = MAP.get_or_init(|| {
        let source = include_str!("../../../vendor/ghostty/src/terminal/kitty/graphics_unicode.zig");
        let mut map = HashMap::new();
        let mut in_table = false;
        for line in source.lines() {
            let line = line.trim();
            if line.starts_with("const diacritics:") {
                in_table = true;
                continue;
            }
            if !in_table {
                continue;
            }
            if line == "};" {
                break;
            }
            if let Some(v) = line.strip_prefix("0x").and_then(|v| v.strip_suffix(',')).and_then(|v| u32::from_str_radix(v, 16).ok()) {
                map.insert(v, map.len() as u32);
            }
        }
        map
    });
    map.get(&codepoint).copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(c: &mut Capture, chunks: &[&[u8]]) -> (Vec<u8>, Vec<(Intro, Vec<u8>)>) {
        let (mut pass, mut seqs) = (Vec::new(), Vec::new());
        for chunk in chunks {
            c.feed(chunk, &mut |p| match p {
                Piece::Pass(b) => pass.extend_from_slice(b),
                Piece::Seq(i, b) => seqs.push((i, b.to_vec())),
            });
        }
        (pass, seqs)
    }

    #[test]
    fn sixel_and_iterm2_strings_come_out_whole_even_split_anywhere() {
        let stream: &[u8] = b"ab\x1bP0;1q#1~\x1b\\cd\x1b]1337;File=inline=1:QUJD\x07ef\x1bP$qm\x1b\\\x1b]0;title\x07\x1b[31m";
        for split in 0..stream.len() {
            let mut c = Capture::new(wants_inline_image, 1024, 64);
            let (pass, seqs) = collect(&mut c, &[&stream[..split], &stream[split..]]);
            assert_eq!(pass, b"abcdef\x1bP$qm\x1b\\\x1b]0;title\x07\x1b[31m", "split at {split}");
            assert_eq!(seqs, vec![(Intro::Dcs, b"0;1q#1~".to_vec()), (Intro::Osc, b"1337;File=inline=1:QUJD".to_vec())], "split at {split}");
            assert!(c.idle());
        }
    }

    #[test]
    fn oversized_and_cancelled_strings_are_dropped() {
        let mut c = Capture::new(wants_inline_image, 16, 64);
        let (pass, seqs) = collect(&mut c, &[b"x\x1bPq", &[b'~'; 100], b"\x1b\\y\x1bPq~~\x18z"]);
        assert_eq!(pass, b"xyz");
        assert!(seqs.is_empty());
    }

    #[test]
    fn an_esc_that_starts_something_else_ends_the_string() {
        let mut c = Capture::new(wants_inline_image, 1024, 64);
        let (pass, seqs) = collect(&mut c, &[b"\x1bPq~\x1b[0m!"]);
        assert_eq!(pass, b"\x1b[0m!");
        assert_eq!(seqs, vec![(Intro::Dcs, b"q~".to_vec())]);
    }

    #[test]
    fn sixel_draws_bands_colours_repeats_and_raster_size() {
        // A 4×12 red square on transparency, then a green 2×6 band.
        let img = decode_sixel(b"0;1q\"1;1;4;12#1;2;100;0;0#1!4~-!4~-#2;2;0;100;0#2~~").unwrap();
        assert_eq!((img.width, img.height), (4, 18));
        let px = |x: u32, y: u32| &img.data[((y * img.width + x) * 4) as usize..][..4];
        assert_eq!(px(0, 0), [255, 0, 0, 255]);
        assert_eq!(px(3, 11), [255, 0, 0, 255]);
        assert_eq!(px(1, 17), [0, 255, 0, 255]);
        assert_eq!(px(3, 17), [0, 0, 0, 0], "unset and P2=1: transparent");
        // P2 = 0: unset pixels take register 0.
        let img = decode_sixel(b"q#0;2;0;0;100#1;2;100;100;100#1@-").unwrap();
        assert_eq!((img.width, img.height), (1, 1));
        assert_eq!(&img.data, &[255, 255, 255, 255]);
        // HLS: hue 120 is red in DEC's wheel.
        assert_eq!(hls(120, 50, 100).to_le_bytes(), [255, 0, 0, 255]);
        assert_eq!(hls(0, 50, 100).to_le_bytes(), [0, 0, 255, 255]);
    }

    #[test]
    fn sixel_limits_hold() {
        assert!(decode_sixel(b"q").is_none(), "nothing drawn");
        // 10000 wide × 6 rows per band: stops at the pixel limit.
        let mut big = b"q".to_vec();
        for _ in 0..200 {
            big.extend_from_slice(b"!20000~-");
        }
        assert!(decode_sixel(&big).is_none());
        // Repeats beyond the width limit are clipped, not grown.
        let img = decode_sixel(b"q!99999@").unwrap();
        assert_eq!((img.width, img.height), (MAX_DIMENSION, 1));
        // Painting the same full-width band over and over allocates nothing
        // new: the work limit ends it long before it costs seconds.
        let mut repaint = b"q".to_vec();
        for _ in 0..200_000 {
            repaint.extend_from_slice(b"!9999~$");
        }
        let started = std::time::Instant::now();
        assert!(decode_sixel(&repaint).is_none());
        assert!(started.elapsed() < std::time::Duration::from_secs(5), "{:?}", started.elapsed());
        // An image painted in a few colour passes still decodes.
        let img = decode_sixel(b"q#1~~$#2~~$#3~~").unwrap();
        assert_eq!((img.width, img.height), (2, 6));
    }

    fn png(w: u32, h: u32, rgba: [u8; 4]) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(w, h, image::Rgba(rgba));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    const G: Geometry = Geometry { cols: 80, rows: 24, cell_w: 10, cell_h: 20 };

    #[test]
    fn iterm2_images_decode_and_size_like_iterm2() {
        let b64 = base64::engine::general_purpose::STANDARD.encode(png(40, 20, [1, 2, 3, 255]));
        let body = |args: &str| format!("1337;File={args}:{b64}").into_bytes();
        let img = decode_iterm2(&body("name=eA==;inline=1"), G).unwrap();
        assert_eq!((img.width, img.height, &img.data[..4]), (40, 20, &[1, 2, 3, 255][..]));
        assert!(decode_iterm2(&body("size=10"), G).is_none(), "not inline: a download");
        let size = |args: &str| decode_iterm2(&body(args), G).map(|i| (i.width, i.height));
        assert_eq!(size("inline=1;width=8"), Some((80, 40)), "cells keep the ratio");
        assert_eq!(size("inline=1;width=20px;height=20px"), Some((20, 10)), "fits the box");
        assert_eq!(size("inline=1;width=20px;height=20px;preserveAspectRatio=0"), Some((20, 20)));
        assert_eq!(size("inline=1;height=50%"), Some((480, 240)));
        // Too wide for the terminal: fits its width.
        let wide = base64::engine::general_purpose::STANDARD.encode(png(1600, 100, [0; 4]));
        assert_eq!(decode_iterm2(format!("1337;File=inline=1:{wide}").as_bytes(), G).map(|i| (i.width, i.height)), Some((800, 50)));
        assert!(decode_iterm2(b"1337;File=inline=1:bm90IGFuIGltYWdl", G).is_none(), "not an image");
    }

    #[test]
    fn images_become_kitty_commands_at_the_cursor() {
        let img = Rgba { width: 3, height: 45, data: vec![7; 3 * 45 * 4] };
        let out = String::from_utf8(kitty_place(&img, 20)).unwrap();
        assert!(out.starts_with("\x1b_Ga=T,f=32,s=3,v=45,C=1,q=2,m=0;"));
        assert!(out.ends_with("\x1b\\\n\n"), "three rows: the cursor goes down two");
        // Big images go in 4096-byte chunks.
        let big = Rgba { width: 100, height: 100, data: vec![1; 40_000] };
        let out = String::from_utf8(kitty_place(&big, 20)).unwrap();
        let chunks = out.matches("\x1b_G").count();
        assert_eq!(chunks, (40_000usize.div_ceil(3) * 4).div_ceil(CHUNK));
        assert!(out.contains("\x1b_Gm=1;") && out.contains("\x1b_Gm=0;"));
    }

    #[test]
    fn stream_images_hand_ghostty_kitty_images_in_order() {
        let mut s = StreamImages::default();
        let mut seen = Vec::new();
        s.feed(b"a\x1bPq#1;2;100;0;0#1~~\x1b\\b", G, &mut |b| seen.extend_from_slice(b));
        let seen = String::from_utf8(seen).unwrap();
        assert!(seen.starts_with("a\x1b_Ga=T,f=32,s=2,v=6,C=1,q=2,m=0;"), "{seen}");
        assert!(seen.ends_with("\x1b\\b"), "{seen}");
    }

    #[test]
    fn png_decoding_is_bounded() {
        let img = decode_png(&png(2, 3, [9, 8, 7, 6])).unwrap();
        assert_eq!((img.width, img.height), (2, 3));
        assert_eq!(&img.data[..4], &[9, 8, 7, 6]);
        assert!(decode_png(b"\x89PNG\r\n\x1a\nnope").is_none());
        // A header claiming 20000×1 is refused before any pixels are made.
        let mut huge = png(1, 1, [0; 4]);
        huge[16..20].copy_from_slice(&20_000u32.to_be_bytes());
        assert!(decode_png(&huge).is_none());
    }

    #[test]
    fn placeholder_diacritics_come_from_ghosttys_table() {
        assert_eq!(placeholder_diacritic(0x0305), Some(0));
        assert_eq!(placeholder_diacritic(0x030D), Some(1));
        assert_eq!(placeholder_diacritic(u32::from('a')), None);
    }

    fn temp_image(name: &str, bytes: &[u8]) -> PathBuf {
        let p = std::env::temp_dir().join(name);
        std::fs::write(&p, bytes).unwrap();
        p
    }

    #[test]
    fn relay_gives_the_window_its_own_copy_of_a_temporary_file() {
        let src = temp_image(&format!("tty-graphics-protocol-cosmo-test-{}", std::process::id()), &[255, 0, 0, 255]);
        let path64 = base64::engine::general_purpose::STANDARD.encode(src.to_string_lossy().as_bytes());
        let cmd = format!("x\x1b_Ga=T,f=32,s=1,v=1,t=t,q=2;{path64}\x1b\\y");
        let mut relay = KittyRelay::default();
        // Split inside the control keys.
        let (a, b) = cmd.as_bytes().split_at(8);
        let mut out = relay.relay(a);
        out.extend(relay.relay(b));
        let out = String::from_utf8(out).unwrap();
        assert!(out.starts_with("x\x1b_Ga=T,f=32,s=1,v=1,t=t,q=2;") && out.ends_with("\x1b\\y"), "{out}");
        let payload = out.split(';').nth(1).unwrap().trim_end_matches("\x1b\\y");
        let copy = PathBuf::from(String::from_utf8(B64.decode(payload).unwrap()).unwrap());
        assert_ne!(copy, src);
        assert!(copy.starts_with(relay_dir().unwrap()));
        assert_eq!(std::fs::read(&copy).unwrap(), [255, 0, 0, 255]);
        assert!(copy.to_string_lossy().contains("tty-graphics-protocol"));
        std::fs::remove_file(copy).unwrap();
        std::fs::remove_file(src).unwrap();
        // Direct transmissions and other strings pass untouched.
        let direct = b"\x1b_Ga=T,f=32,s=1,v=1;/wAA/w==\x1b\\\x1b]0;t\x07";
        assert_eq!(relay.relay(direct), direct);
    }

    #[test]
    fn relay_copies_go_to_a_private_folder_and_never_through_a_link() {
        let dir = relay_dir().unwrap();
        assert!(private_dir_ok(&dir));
        assert!(dir.file_name().unwrap().to_string_lossy().starts_with(RELAY_PREFIX));
        assert_eq!(relay_dir().unwrap(), dir, "one folder per process");
        // A folder someone made first is never taken over.
        let planted = std::env::temp_dir().join(format!("cosmo-tty-graphics-protocol-planted-{}", random_hex()));
        std::fs::create_dir(&planted).unwrap();
        assert!(make_private_dir(&planted).is_err());
        std::fs::remove_dir(&planted).unwrap();
        // A link (or file) already at a copy's path is not followed or replaced.
        let target = std::env::temp_dir().join(format!("cosmo-relay-victim-{}", random_hex()));
        std::fs::write(&target, b"victim").unwrap();
        let at = dir.join(format!("relay-{}", random_hex()));
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&target, &at).is_ok();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&target, &at).is_ok();
        if !linked {
            // No right to make links here: a plain file stands in.
            std::fs::write(&at, b"there first").unwrap();
        }
        assert!(write_new_private(&at, b"image").is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"victim");
        std::fs::remove_file(&at).unwrap();
        std::fs::remove_file(&target).unwrap();
        #[cfg(unix)]
        {
            // A link standing in for the folder is refused.
            let link = std::env::temp_dir().join(format!("cosmo-tty-graphics-protocol-link-{}", random_hex()));
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert!(!private_dir_ok(&link));
            std::fs::remove_file(&link).unwrap();
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        }
    }

    #[test]
    fn relay_leaves_files_it_may_not_read() {
        // Not named for the protocol: the window's emulator refuses it too.
        let src = temp_image(&format!("cosmo-not-an-image-{}", std::process::id()), b"secret");
        let path64 = base64::engine::general_purpose::STANDARD.encode(src.to_string_lossy().as_bytes());
        let cmd = format!("\x1b_Gt=t;{path64}\x1b\\");
        assert_eq!(KittyRelay::default().relay(cmd.as_bytes()), cmd.as_bytes());
        assert!(readable_temp_file(&src).is_none());
        std::fs::remove_file(&src).unwrap();
        // Outside the temporary folder.
        let here = std::env::current_dir().unwrap().join("Cargo.toml");
        assert!(readable_temp_file(&here).is_none());
        assert!(readable_temp_file(Path::new("relative-tty-graphics-protocol")).is_none());
        #[cfg(windows)]
        assert!(readable_temp_file(Path::new(r"\\server\share\tty-graphics-protocol")).is_none());
    }
}
