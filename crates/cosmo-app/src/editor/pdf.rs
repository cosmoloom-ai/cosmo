//! PDF files (`editor/pdf` viewer). Drawing pages needs a PDF renderer;
//! Cosmo has no permissively licensed PDF renderer that builds without
//! system libraries (pdfium needs its binary shipped per platform, MuPDF is
//! AGPL), so a PDF opens as its text, page by page (selectable), with
//! "Open in your PDF viewer" for the pages as drawn.
//!
//! The text comes from a small reader of the PDF format: indirect objects
//! (also inside object streams), Flate-compressed streams, the page tree
//! with inherited resources, fonts' `ToUnicode` maps, and the text operators
//! of content streams (`Tj`, `TJ`, `'`, `"`, line moves).

use std::collections::HashMap;
use std::io::Read;

#[derive(Clone, Debug, PartialEq)]
pub enum Obj {
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u8>),
    Name(String),
    Array(Vec<Obj>),
    Dict(HashMap<String, Obj>),
    Ref(u32),
    /// A dictionary and its (raw, still encoded) stream.
    Stream(HashMap<String, Obj>, Vec<u8>),
}

impl Obj {
    fn dict(&self) -> Option<&HashMap<String, Obj>> {
        match self {
            Obj::Dict(d) | Obj::Stream(d, _) => Some(d),
            _ => None,
        }
    }

    fn name(&self) -> Option<&str> {
        if let Obj::Name(n) = self { Some(n) } else { None }
    }

    fn num(&self) -> Option<f64> {
        if let Obj::Num(n) = self { Some(*n) } else { None }
    }
}

/// Why a PDF shows no text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PdfError {
    NotPdf,
    Encrypted,
}

/// Files larger than this are not read.
pub const MAX_PDF: u64 = 64 * 1024 * 1024;
const MAX_PAGES: usize = 2000;
/// How deep arrays and dictionaries are read.
const MAX_NESTING: usize = 256;
/// What one stream decompresses to at most (a small file can inflate to
/// gigabytes).
const MAX_DECODED: u64 = 256 * 1024 * 1024;

// ---- lexer / parser ----------------------------------------------------------------------

struct Lexer<'a> {
    b: &'a [u8],
    i: usize,
}

fn is_ws(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\r' | b'\n' | 0x0c | 0)
}

fn is_delim(c: u8) -> bool {
    matches!(c, b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%')
}

#[derive(Clone, Debug, PartialEq)]
enum Tok {
    Obj(Obj),
    ArrOpen,
    ArrClose,
    DictOpen,
    DictClose,
    Word(String),
}

impl<'a> Lexer<'a> {
    fn new(b: &'a [u8], i: usize) -> Self {
        Lexer { b, i }
    }

    fn skip_ws(&mut self) {
        while self.i < self.b.len() {
            let c = self.b[self.i];
            if is_ws(c) {
                self.i += 1;
            } else if c == b'%' {
                while self.i < self.b.len() && self.b[self.i] != b'\n' && self.b[self.i] != b'\r' {
                    self.i += 1;
                }
            } else {
                break;
            }
        }
    }

    fn token(&mut self) -> Option<Tok> {
        let b = self.b;
        // Stray closers are skipped in a loop, not by recursing per byte: a
        // file of them would otherwise overflow the stack.
        let c = loop {
            self.skip_ws();
            match *b.get(self.i)? {
                b'{' | b'}' | b')' => self.i += 1,
                b'>' if b.get(self.i + 1) != Some(&b'>') => self.i += 1,
                c => break c,
            }
        };
        match c {
            b'[' => {
                self.i += 1;
                Some(Tok::ArrOpen)
            }
            b']' => {
                self.i += 1;
                Some(Tok::ArrClose)
            }
            b'<' if b.get(self.i + 1) == Some(&b'<') => {
                self.i += 2;
                Some(Tok::DictOpen)
            }
            b'>' if b.get(self.i + 1) == Some(&b'>') => {
                self.i += 2;
                Some(Tok::DictClose)
            }
            b'<' => {
                self.i += 1;
                let mut hex = Vec::new();
                while self.i < b.len() && b[self.i] != b'>' {
                    if b[self.i].is_ascii_hexdigit() {
                        hex.push(b[self.i]);
                    }
                    self.i += 1;
                }
                self.i += 1;
                if hex.len() % 2 == 1 {
                    hex.push(b'0');
                }
                let bytes = hex.chunks(2).map(|p| u8::from_str_radix(std::str::from_utf8(p).unwrap_or("00"), 16).unwrap_or(0)).collect();
                Some(Tok::Obj(Obj::Str(bytes)))
            }
            b'(' => Some(Tok::Obj(Obj::Str(self.literal()))),
            b'/' => {
                self.i += 1;
                let s = self.i;
                while self.i < b.len() && !is_ws(b[self.i]) && !is_delim(b[self.i]) {
                    self.i += 1;
                }
                Some(Tok::Obj(Obj::Name(name_text(&b[s..self.i]))))
            }
            _ => {
                let s = self.i;
                while self.i < b.len() && !is_ws(b[self.i]) && !is_delim(b[self.i]) {
                    self.i += 1;
                }
                let w = String::from_utf8_lossy(&b[s..self.i]).to_string();
                if let Ok(n) = w.parse::<f64>() {
                    return Some(Tok::Obj(Obj::Num(n)));
                }
                // `.5` and `-.5` parse above; a lone sign or dot is zero.
                Some(match w.as_str() {
                    "true" => Tok::Obj(Obj::Bool(true)),
                    "false" => Tok::Obj(Obj::Bool(false)),
                    "null" => Tok::Obj(Obj::Null),
                    _ => Tok::Word(w),
                })
            }
        }
    }

    /// A `( … )` string: nested parentheses, escapes, octal codes.
    fn literal(&mut self) -> Vec<u8> {
        let b = self.b;
        self.i += 1;
        let mut out = Vec::new();
        let mut depth = 1;
        while self.i < b.len() {
            let c = b[self.i];
            self.i += 1;
            match c {
                b'\\' => {
                    let Some(&e) = b.get(self.i) else { break };
                    self.i += 1;
                    match e {
                        b'n' => out.push(b'\n'),
                        b'r' => out.push(b'\r'),
                        b't' => out.push(b'\t'),
                        b'b' => out.push(8),
                        b'f' => out.push(12),
                        b'\r' => {
                            if b.get(self.i) == Some(&b'\n') {
                                self.i += 1;
                            }
                        }
                        b'\n' => {}
                        b'0'..=b'7' => {
                            let mut v = (e - b'0') as u32;
                            for _ in 0..2 {
                                match b.get(self.i) {
                                    Some(d @ b'0'..=b'7') => {
                                        v = v * 8 + (d - b'0') as u32;
                                        self.i += 1;
                                    }
                                    _ => break,
                                }
                            }
                            out.push(v as u8);
                        }
                        other => out.push(other),
                    }
                }
                b'(' => {
                    depth += 1;
                    out.push(c);
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                    out.push(c);
                }
                _ => out.push(c),
            }
        }
        out
    }

    /// One object; `N G R` references are folded.
    fn object(&mut self) -> Option<Obj> {
        let tok = self.token()?;
        self.object_from(tok)
    }

    fn object_from(&mut self, tok: Tok) -> Option<Obj> {
        self.nested(tok, 0)
    }

    /// [`Self::object_from`] `depth` arrays and dictionaries deep. Real files
    /// nest a few levels; past [`MAX_NESTING`] the inner value is dropped, so
    /// a crafted file cannot overflow the stack.
    fn nested(&mut self, tok: Tok, depth: usize) -> Option<Obj> {
        if depth > MAX_NESTING && matches!(tok, Tok::ArrOpen | Tok::DictOpen) {
            return None;
        }
        match tok {
            Tok::Obj(Obj::Num(n)) => {
                // `N G R`?
                let save = self.i;
                if n.fract() == 0. && n >= 0.
                    && let Some(Tok::Obj(Obj::Num(g))) = self.token()
                    && g.fract() == 0.
                    && let Some(Tok::Word(w)) = self.token()
                    && w == "R"
                {
                    return Some(Obj::Ref(n as u32));
                }
                self.i = save;
                Some(Obj::Num(n))
            }
            Tok::Obj(o) => Some(o),
            Tok::ArrOpen => {
                let mut v = Vec::new();
                loop {
                    match self.token()? {
                        Tok::ArrClose => break,
                        t => {
                            if let Some(o) = self.nested(t, depth + 1) {
                                v.push(o);
                            }
                        }
                    }
                }
                Some(Obj::Array(v))
            }
            Tok::DictOpen => {
                let mut d = HashMap::new();
                loop {
                    match self.token()? {
                        Tok::DictClose => break,
                        Tok::Obj(Obj::Name(k)) => {
                            let t = self.token()?;
                            if t == Tok::DictClose {
                                break;
                            }
                            if let Some(v) = self.nested(t, depth + 1) {
                                d.insert(k, v);
                            }
                        }
                        _ => {}
                    }
                }
                Some(Obj::Dict(d))
            }
            Tok::Word(_) | Tok::ArrClose | Tok::DictClose => None,
        }
    }
}

/// `#xx` escapes in names.
fn name_text(raw: &[u8]) -> String {
    let mut out = Vec::new();
    let mut i = 0;
    while i < raw.len() {
        if raw[i] == b'#'
            && i + 2 < raw.len() + 1
            && let Some(h) = raw.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok())
        {
            out.push(h);
            i += 3;
            continue;
        }
        out.push(raw[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

// ---- the document --------------------------------------------------------------------------

/// A page's dictionary and its resources (its own or inherited).
type Page = (HashMap<String, Obj>, Option<HashMap<String, Obj>>);

pub struct Pdf {
    objects: HashMap<u32, Obj>,
    trailer: HashMap<String, Obj>,
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|p| p + from)
}

impl Pdf {
    pub fn parse(bytes: &[u8]) -> Result<Pdf, PdfError> {
        if find(&bytes[..bytes.len().min(1024)], b"%PDF-", 0).is_none() {
            return Err(PdfError::NotPdf);
        }
        let mut pdf = Pdf { objects: HashMap::new(), trailer: HashMap::new() };
        // Every `N G obj` in the file, later ones (incremental updates) win.
        let mut at = 0;
        while let Some(p) = find(bytes, b"obj", at) {
            at = p + 3;
            let next = bytes.get(p + 3).copied().unwrap_or(b' ');
            if !(is_ws(next) || is_delim(next)) || p == 0 || !is_ws(bytes[p - 1]) {
                continue;
            }
            let Some((num, start)) = object_header(bytes, p) else { continue };
            let _ = start;
            let mut lx = Lexer::new(bytes, p + 3);
            let Some(obj) = lx.object() else { continue };
            let obj = match obj {
                Obj::Dict(d) => {
                    let save = lx.i;
                    match lx.token() {
                        Some(Tok::Word(w)) if w == "stream" => {
                            let mut s = lx.i;
                            if bytes.get(s) == Some(&b'\r') {
                                s += 1;
                            }
                            if bytes.get(s) == Some(&b'\n') {
                                s += 1;
                            }
                            let len = d.get("Length").and_then(Obj::num).map(|n| n as usize);
                            let end = match len {
                                Some(n) if s + n <= bytes.len() && find(&bytes[s + n..(s + n + 32).min(bytes.len())], b"endstream", 0).is_some() => s + n,
                                _ => find(bytes, b"endstream", s).unwrap_or(bytes.len()),
                            };
                            at = end;
                            Obj::Stream(d, bytes[s..end].to_vec())
                        }
                        _ => {
                            lx.i = save;
                            Obj::Dict(d)
                        }
                    }
                }
                o => o,
            };
            pdf.objects.insert(num, obj);
        }
        // Trailers (classic and cross-reference streams).
        let mut at = 0;
        while let Some(p) = find(bytes, b"trailer", at) {
            at = p + 7;
            if let Some(Obj::Dict(d)) = Lexer::new(bytes, p + 7).object() {
                pdf.trailer.extend(d);
            }
        }
        let xref_dicts: Vec<HashMap<String, Obj>> = pdf.objects.values().filter_map(|o| o.dict()).filter(|d| d.get("Type").and_then(Obj::name) == Some("XRef")).cloned().collect();
        for d in xref_dicts {
            for k in ["Root", "Encrypt"] {
                if let Some(v) = d.get(k) {
                    pdf.trailer.entry(k.to_string()).or_insert_with(|| v.clone());
                }
            }
        }
        if pdf.trailer.contains_key("Encrypt") {
            return Err(PdfError::Encrypted);
        }
        // Objects inside object streams.
        let streams: Vec<(HashMap<String, Obj>, Vec<u8>)> = pdf
            .objects
            .values()
            .filter_map(|o| match o {
                Obj::Stream(d, data) if d.get("Type").and_then(Obj::name) == Some("ObjStm") => Some((d.clone(), data.clone())),
                _ => None,
            })
            .collect();
        for (d, data) in streams {
            let Some(data) = decode(&d, &data) else { continue };
            let n = d.get("N").and_then(Obj::num).unwrap_or(0.) as usize;
            let first = d.get("First").and_then(Obj::num).unwrap_or(0.) as usize;
            let mut lx = Lexer::new(&data, 0);
            let mut pairs = Vec::new();
            for _ in 0..n {
                match (lx.token(), lx.token()) {
                    (Some(Tok::Obj(Obj::Num(o))), Some(Tok::Obj(Obj::Num(off)))) => pairs.push((o as u32, off as usize)),
                    _ => break,
                }
            }
            for (num, off) in pairs {
                if let Some(o) = Lexer::new(&data, first + off).object() {
                    pdf.objects.entry(num).or_insert(o);
                }
            }
        }
        Ok(pdf)
    }

    fn get<'a>(&'a self, o: &'a Obj) -> &'a Obj {
        let mut o = o;
        for _ in 0..16 {
            match o {
                Obj::Ref(n) => o = self.objects.get(n).unwrap_or(&Obj::Null),
                _ => break,
            }
        }
        o
    }

    fn dict_get<'a>(&'a self, d: &'a HashMap<String, Obj>, k: &str) -> Option<&'a Obj> {
        d.get(k).map(|o| self.get(o))
    }

    /// The pages' dictionaries in order, each with its resources (inherited
    /// from the page tree when the page has none).
    fn pages(&self) -> Vec<Page> {
        let mut out = Vec::new();
        let root = self.trailer.get("Root").map(|r| self.get(r)).and_then(Obj::dict).cloned().or_else(|| self.objects.values().filter_map(Obj::dict).find(|d| d.get("Type").and_then(Obj::name) == Some("Catalog")).cloned());
        if let Some(pages) = root.as_ref().and_then(|r| self.dict_get(r, "Pages")).and_then(Obj::dict) {
            self.walk(pages, None, &mut out, 0);
        }
        if out.is_empty() {
            // No page tree found: every page object, by number.
            let mut nums: Vec<&u32> = self.objects.iter().filter(|(_, o)| o.dict().and_then(|d| d.get("Type")).and_then(Obj::name) == Some("Page")).map(|(n, _)| n).collect();
            nums.sort();
            for n in nums {
                if let Some(d) = self.objects.get(n).and_then(Obj::dict) {
                    let res = self.dict_get(d, "Resources").and_then(Obj::dict).cloned();
                    out.push((d.clone(), res));
                }
            }
        }
        out
    }

    fn walk(&self, node: &HashMap<String, Obj>, inherited: Option<&HashMap<String, Obj>>, out: &mut Vec<Page>, depth: usize) {
        if depth > 64 || out.len() >= MAX_PAGES {
            return;
        }
        let res = self.dict_get(node, "Resources").and_then(Obj::dict).or(inherited);
        match self.dict_get(node, "Kids") {
            Some(Obj::Array(kids)) => {
                for k in kids {
                    if let Some(d) = self.get(k).dict() {
                        self.walk(d, res, out, depth + 1);
                    }
                }
            }
            _ => out.push((node.clone(), res.cloned())),
        }
    }

    /// The text of every page.
    pub fn page_texts(&self) -> Vec<String> {
        let mut fonts_cache: HashMap<String, Font> = HashMap::new();
        self.pages()
            .into_iter()
            .map(|(page, res)| {
                let mut content = Vec::new();
                let parts: Vec<&Obj> = match page.get("Contents") {
                    Some(c) => match self.get(c) {
                        Obj::Array(a) => a.iter().collect(),
                        _ => vec![c],
                    },
                    None => vec![],
                };
                for part in parts {
                    if let Obj::Stream(d, data) = self.get(part)
                        && let Some(bytes) = decode(d, data)
                    {
                        content.extend_from_slice(&bytes);
                        content.push(b'\n');
                    }
                }
                let mut fonts: HashMap<String, Font> = HashMap::new();
                if let Some(fd) = res.as_ref().and_then(|r| self.dict_get(r, "Font")).and_then(Obj::dict) {
                    for (name, f) in fd {
                        let key = match f {
                            Obj::Ref(n) => format!("#{n}"),
                            _ => format!("{name}@{}", fonts_cache.len()),
                        };
                        let font = fonts_cache.entry(key).or_insert_with(|| self.font(self.get(f))).clone();
                        fonts.insert(name.clone(), font);
                    }
                }
                content_text(&content, &fonts)
            })
            .collect()
    }

    fn font(&self, f: &Obj) -> Font {
        let Some(d) = f.dict() else { return Font::default() };
        let composite = d.get("Subtype").and_then(Obj::name) == Some("Type0");
        let mut font = Font { width: if composite { 2 } else { 1 }, map: HashMap::new() };
        if let Some(Obj::Stream(sd, data)) = self.dict_get(d, "ToUnicode")
            && let Some(cmap) = decode(sd, data)
        {
            let (map, width) = parse_cmap(&cmap);
            font.map = map;
            if let Some(w) = width {
                font.width = w;
            }
        }
        font
    }
}

/// `N G obj` before `p` (the `obj` keyword): the object number.
fn object_header(bytes: &[u8], p: usize) -> Option<(u32, usize)> {
    let mut i = p;
    let mut nums = Vec::new();
    for _ in 0..2 {
        while i > 0 && is_ws(bytes[i - 1]) {
            i -= 1;
        }
        let end = i;
        while i > 0 && bytes[i - 1].is_ascii_digit() {
            i -= 1;
        }
        if i == end {
            return None;
        }
        nums.push(std::str::from_utf8(&bytes[i..end]).ok()?.parse::<u32>().ok()?);
    }
    Some((nums[1], i))
}

/// A stream's bytes: Flate decoded (with PNG predictors), or as they are
/// when not filtered. Other filters (images, LZW, ASCII85) give `None`.
fn decode(d: &HashMap<String, Obj>, data: &[u8]) -> Option<Vec<u8>> {
    let filters: Vec<String> = match d.get("Filter") {
        None => vec![],
        Some(Obj::Name(n)) => vec![n.clone()],
        Some(Obj::Array(a)) => a.iter().filter_map(|o| o.name().map(str::to_string)).collect(),
        _ => return None,
    };
    let mut bytes = data.to_vec();
    for f in filters {
        match f.as_str() {
            "FlateDecode" | "Fl" => {
                let mut out = Vec::new();
                let mut z = flate2::read::ZlibDecoder::new(&bytes[..]).take(MAX_DECODED);
                // A damaged tail still gives what decoded before it.
                if z.read_to_end(&mut out).is_err() && out.is_empty() {
                    return None;
                }
                bytes = out;
            }
            _ => return None,
        }
    }
    Some(bytes)
}

// ---- fonts and text --------------------------------------------------------------------------

#[derive(Clone, Debug, Default)]
struct Font {
    /// Bytes per character code.
    width: usize,
    map: HashMap<u32, String>,
}

impl Font {
    fn text(&self, bytes: &[u8]) -> String {
        let w = self.width.clamp(1, 4);
        if self.map.is_empty() {
            if w == 1 {
                // Simple fonts without a map: WinAnsi is close to Latin-1.
                return bytes.iter().map(|b| win_ansi(*b)).collect();
            }
            return bytes.chunks(w).filter_map(|c| char::from_u32(c.iter().fold(0u32, |a, b| a << 8 | *b as u32))).collect();
        }
        bytes
            .chunks(w)
            .map(|c| {
                let code = c.iter().fold(0u32, |a, b| a << 8 | *b as u32);
                self.map.get(&code).cloned().unwrap_or_else(|| if w == 1 { win_ansi(code as u8).to_string() } else { String::new() })
            })
            .collect()
    }
}

fn win_ansi(b: u8) -> char {
    match b {
        0x80 => '€',
        0x91 => '\u{2018}',
        0x92 => '\u{2019}',
        0x93 => '\u{201c}',
        0x94 => '\u{201d}',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x85 => '…',
        b => b as char,
    }
}

fn utf16(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes.chunks(2).map(|c| u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)])).collect();
    String::from_utf16_lossy(&units)
}

fn code_of(b: &[u8]) -> u32 {
    b.iter().fold(0u32, |a, x| a << 8 | *x as u32)
}

/// A `ToUnicode` CMap: `bfchar` and `bfrange` entries, and the code width
/// from `codespacerange`.
fn parse_cmap(data: &[u8]) -> (HashMap<u32, String>, Option<usize>) {
    let mut map = HashMap::new();
    let mut width = None;
    let mut lx = Lexer::new(data, 0);
    let mut stack: Vec<Obj> = Vec::new();
    let mut mode = "";
    while let Some(tok) = lx.token() {
        match tok {
            Tok::Word(w) => {
                match w.as_str() {
                    "begincodespacerange" | "beginbfchar" | "beginbfrange" => mode = if w == "beginbfchar" { "char" } else if w == "beginbfrange" { "range" } else { "space" },
                    "endcodespacerange" => {
                        if let Some(Obj::Str(s)) = stack.first() {
                            width = Some(s.len());
                        }
                        mode = "";
                    }
                    "endbfchar" => {
                        for pair in stack.chunks(2) {
                            if let [Obj::Str(src), Obj::Str(dst)] = pair {
                                map.insert(code_of(src), utf16(dst));
                            }
                        }
                        mode = "";
                    }
                    "endbfrange" => {
                        for tri in stack.chunks(3) {
                            if let [Obj::Str(lo), Obj::Str(hi), dst] = tri {
                                let (lo, hi) = (code_of(lo), code_of(hi));
                                if hi < lo || hi - lo > 0xffff {
                                    continue;
                                }
                                match dst {
                                    Obj::Str(d) => {
                                        let mut units: Vec<u16> = d.chunks(2).map(|c| u16::from_be_bytes([c[0], *c.get(1).unwrap_or(&0)])).collect();
                                        for code in lo..=hi {
                                            map.insert(code, String::from_utf16_lossy(&units));
                                            if let Some(last) = units.last_mut() {
                                                *last = last.wrapping_add(1);
                                            }
                                        }
                                    }
                                    Obj::Array(a) => {
                                        for (k, item) in a.iter().enumerate() {
                                            if let Obj::Str(d) = item {
                                                map.insert(lo + k as u32, utf16(d));
                                            }
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                        mode = "";
                    }
                    _ => {}
                }
                stack.clear();
            }
            t if !mode.is_empty() => {
                if let Some(o) = lx.object_from(t) {
                    stack.push(o);
                }
            }
            _ => {}
        }
    }
    (map, width)
}

/// The text a content stream draws: strings of the text operators, a line
/// break where the text moves to a new line, a space for wide gaps in `TJ`.
fn content_text(content: &[u8], fonts: &HashMap<String, Font>) -> String {
    let fallback = Font { width: 1, map: HashMap::new() };
    let mut font = &fallback;
    let mut out = String::new();
    let mut ops: Vec<Obj> = Vec::new();
    let mut lx = Lexer::new(content, 0);
    // The text line's position, and that of the last text drawn.
    let (mut x, mut y) = (0f64, 0f64);
    let mut last: Option<(f64, f64)> = None;
    // The graphics state's transform (`cm`, saved by `q`, restored by `Q`):
    // charts place every label with it.
    let mut ctm = [1f64, 0., 0., 1., 0., 0.];
    let mut saved: Vec<[f64; 6]> = Vec::new();
    let at = |ctm: &[f64; 6], x: f64, y: f64| (ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]);
    // Text drawn after the position moved is a new run: a line break when
    // the line changed, else a space between runs.
    let show = |out: &mut String, text: String, at: (f64, f64), last: &mut Option<(f64, f64)>| {
        if text.is_empty() {
            return;
        }
        if let Some((lx_, ly)) = *last
            && !out.is_empty()
        {
            if (at.1 - ly).abs() > 1. {
                if !out.ends_with('\n') {
                    out.push('\n');
                }
            } else if (at.0 - lx_).abs() > 0.01 && !out.ends_with([' ', '\n']) && !text.starts_with(' ') {
                out.push(' ');
            }
        }
        out.push_str(&text);
        *last = Some(at);
    };
    while let Some(tok) = lx.token() {
        let Tok::Word(op) = tok else {
            if let Some(o) = lx.object_from(tok) {
                ops.push(o);
            }
            continue;
        };
        let num = |i: usize| ops.get(i).and_then(Obj::num).unwrap_or(0.);
        match op.as_str() {
            "BI" => {
                // Inline image data until `EI`.
                match find(content, b"EI", lx.i) {
                    Some(p) => lx.i = p + 2,
                    None => break,
                }
            }
            "Tf" => {
                if let Some(Obj::Name(n)) = ops.iter().rev().nth(1) {
                    font = fonts.get(n).unwrap_or(&fallback);
                }
            }
            "q" => saved.push(ctm),
            "Q" => ctm = saved.pop().unwrap_or(ctm),
            "cm" => {
                let m = [num(0), num(1), num(2), num(3), num(4), num(5)];
                ctm = [
                    m[0] * ctm[0] + m[1] * ctm[2],
                    m[0] * ctm[1] + m[1] * ctm[3],
                    m[2] * ctm[0] + m[3] * ctm[2],
                    m[2] * ctm[1] + m[3] * ctm[3],
                    m[4] * ctm[0] + m[5] * ctm[2] + ctm[4],
                    m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
                ];
            }
            "BT" => (x, y) = (0., 0.),
            "Td" | "TD" => (x, y) = (x + num(0), y + num(1)),
            "Tm" => (x, y) = (num(4), num(5)),
            "T*" => {
                y -= 12.;
            }
            "Tj" => {
                if let Some(Obj::Str(st)) = ops.last() {
                    show(&mut out, font.text(st), at(&ctm, x, y), &mut last);
                }
            }
            "'" | "\"" => {
                y -= 12.;
                if let Some(Obj::Str(st)) = ops.last() {
                    show(&mut out, font.text(st), at(&ctm, x, y), &mut last);
                }
            }
            "TJ" => {
                if let Some(Obj::Array(items)) = ops.last() {
                    let mut text = String::new();
                    for it in items {
                        match it {
                            Obj::Str(st) => text.push_str(&font.text(st)),
                            Obj::Num(n) if *n < -200. && !text.ends_with(' ') => text.push(' '),
                            _ => {}
                        }
                    }
                    show(&mut out, text, at(&ctm, x, y), &mut last);
                }
            }
            _ => {}
        }
        ops.clear();
    }
    out.lines().map(str::trim_end).collect::<Vec<_>>().join("\n").trim().to_string()
}

/// The text of each page of a PDF file's bytes.
pub fn extract(bytes: &[u8]) -> Result<Vec<String>, PdfError> {
    Ok(Pdf::parse(bytes)?.page_texts())
}

#[cfg(test)]
mod tests {
    use super::{PdfError, extract};
    use std::io::Write;

    fn flate(data: &[u8]) -> Vec<u8> {
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(data).unwrap();
        z.finish().unwrap()
    }

    /// A two-page PDF: a plain page and a compressed one whose font has a
    /// `ToUnicode` map (two-byte codes), in an object stream.
    fn sample() -> Vec<u8> {
        let page2 = flate(b"BT /F2 12 Tf 72 700 Td <00480049> Tj 0 -14 Td [<004A> -300 <004B>] TJ ET");
        let cmap = flate(b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0048> <0048> <0049> <0069> endbfchar 1 beginbfrange <004A> <004B> <00C7> endbfrange endcmap end end");
        let mut f = Vec::new();
        f.extend_from_slice(b"%PDF-1.5\n");
        f.extend_from_slice(b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n");
        f.extend_from_slice(b"2 0 obj << /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 /Resources << /Font << /F1 4 0 R >> >> >> endobj\n");
        f.extend_from_slice(b"3 0 obj << /Type /Page /Parent 2 0 R /Contents 5 0 R >> endobj\n");
        f.extend_from_slice(b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n");
        let c1 = b"BT /F1 12 Tf 72 720 Td (Hello \\(PDF\\)) Tj T* (Second line) Tj ET q 1 0 0 1 72 300 cm BT 0 0 Td (A) Tj ET Q q 1 0 0 1 90 300 cm BT 0 0 Td (B) Tj ET Q";
        f.extend_from_slice(format!("5 0 obj << /Length {} >> stream\n", c1.len()).as_bytes());
        f.extend_from_slice(c1);
        f.extend_from_slice(b"\nendstream endobj\n");
        // Page 2 and its font live in an object stream.
        let page = "<< /Type /Page /Parent 2 0 R /Contents 8 0 R /Resources << /Font << /F2 7 0 R >> >> >> ";
        let head = format!("6 0 7 {} ", page.len());
        let inner = format!("{head}{page}<< /Type /Font /Subtype /Type0 /ToUnicode 9 0 R >>");
        let objstm = flate(inner.as_bytes());
        f.extend_from_slice(format!("10 0 obj << /Type /ObjStm /N 2 /First {} /Filter /FlateDecode /Length {} >> stream\n", head.len(), objstm.len()).as_bytes());
        f.extend_from_slice(&objstm);
        f.extend_from_slice(b"\nendstream endobj\n");
        f.extend_from_slice(format!("8 0 obj << /Filter /FlateDecode /Length {} >> stream\n", page2.len()).as_bytes());
        f.extend_from_slice(&page2);
        f.extend_from_slice(b"\nendstream endobj\n");
        f.extend_from_slice(format!("9 0 obj << /Filter /FlateDecode /Length {} >> stream\n", cmap.len()).as_bytes());
        f.extend_from_slice(&cmap);
        f.extend_from_slice(b"\nendstream endobj\n");
        f.extend_from_slice(b"trailer << /Root 1 0 R /Size 11 >>\n%%EOF\n");
        f
    }

    #[test]
    fn page_text_comes_from_the_page_tree_in_order() {
        let pages = extract(&sample()).unwrap();
        assert_eq!(pages, vec!["Hello (PDF)\nSecond line\nA B".to_string(), "Hi\n\u{c7} \u{c8}".to_string()]);
    }

    /// Deep nesting and long runs of stray closers are read without
    /// overflowing the stack (both used to recurse once per level or byte).
    #[test]
    fn crafted_files_do_not_overflow_the_stack() {
        let mut f = b"%PDF-1.4\n1 0 obj ".to_vec();
        f.extend(std::iter::repeat_n(b'[', 200_000));
        f.extend(std::iter::repeat_n(b"<< /K ".as_slice(), 100_000).flatten());
        f.extend(b" endobj\n2 0 obj ");
        f.extend(std::iter::repeat_n(b'}', 1_000_000));
        f.extend(b" endobj\ntrailer << /Root 3 0 R >>\n");
        // The stack of a background job (`ui::blocking`, a plain thread).
        let pages = std::thread::Builder::new().stack_size(2 * 1024 * 1024).spawn(move || extract(&f)).unwrap().join().expect("no stack overflow");
        assert_eq!(pages, Ok(vec![]));
    }

    #[test]
    fn not_a_pdf_and_encrypted_files_say_so() {
        assert_eq!(extract(b"hello"), Err(PdfError::NotPdf));
        assert_eq!(extract(b"%PDF-1.4\ntrailer << /Root 1 0 R /Encrypt 5 0 R >>"), Err(PdfError::Encrypted));
    }
}
