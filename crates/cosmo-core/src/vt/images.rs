//! Inline images. Ghostty keeps Kitty images and their placements; this
//! reads them for drawing ([`Placement`] for direct placements and for runs
//! of Unicode placeholder cells, [`Vt::image_bgra`] for pixels) and writes
//! them out as Kitty commands for a window that attaches to a running
//! terminal ([`Vt::image_snapshot`]).

use super::Vt;
use super::ffi::{fetch, ptr, ptr_mut, sized};
use super::grid::{PLACEHOLDER, codepoints_at, has_placeholders};
use ghostty_sys::*;
use std::borrow::Cow;
use std::fmt::Write as _;

/// Where an image is drawn relative to the text (Kitty's z-index: below
/// the cell backgrounds under `i32::MIN / 2`, below the text when
/// negative, above it otherwise).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageLayer {
    BelowBackground,
    BelowText,
    AboveText,
}

/// One Kitty image on screen, in viewport cells: a placement, or a run of
/// Unicode placeholder cells (`cell_pixels` set).
#[derive(Clone, Debug, PartialEq)]
pub struct Placement {
    pub image: u32,
    /// Changes whenever the image's pixels do (an animation frame too):
    /// the cache key with `image` and `source`.
    pub generation: u64,
    pub col: i32,
    pub row: i32,
    /// Drawn size: device pixels for a placement, placeholder-cell pixels
    /// for a placeholder run.
    pub width: u32,
    pub height: u32,
    /// The part of the image shown: x, y, width, height in image pixels.
    pub source: [u32; 4],
    /// Offset inside the first cell, in the same pixels as `width`.
    pub offset: [u32; 2],
    /// The cell size a placeholder run's geometry was worked out in.
    pub cell_pixels: Option<[u32; 2]>,
    pub z: i32,
}

impl Placement {
    /// x, y, width, height relative to the grid's top-left in the view's
    /// pixels (`scale`: device pixels per view pixel).
    pub fn pixel_geometry(&self, cell_width: f32, cell_height: f32, scale: f32) -> [f32; 4] {
        // Device pixels shrink by the scale; placeholder pixels follow the cell.
        let (kx, ky) = match self.cell_pixels {
            Some([w, h]) => (cell_width / w.max(1) as f32, cell_height / h.max(1) as f32),
            None => {
                let k = 1.0 / scale.max(0.01);
                (k, k)
            }
        };
        let left = self.col as f32 * cell_width + self.offset[0] as f32 * kx;
        let top = self.row as f32 * cell_height + self.offset[1] as f32 * ky;
        [left, top, self.width as f32 * kx, self.height as f32 * ky]
    }

    pub fn layer(&self) -> ImageLayer {
        match (self.cell_pixels, self.z) {
            // Placeholder runs sit on the text layer's top, whatever their z.
            (Some(_), _) => ImageLayer::AboveText,
            (None, z) if z >= 0 => ImageLayer::AboveText,
            (None, z) if z < i32::MIN / 2 => ImageLayer::BelowBackground,
            _ => ImageLayer::BelowText,
        }
    }
}

// ---- reading Ghostty's image storage --------------------------------------

/// How an image's pixels are laid out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PixelFormat {
    Rgba,
    Rgb,
    GrayAlpha,
    Gray,
}

impl PixelFormat {
    fn of(format: GhosttyKittyImageFormat) -> PixelFormat {
        match format {
            GHOSTTY_KITTY_IMAGE_FORMAT_RGB => PixelFormat::Rgb,
            GHOSTTY_KITTY_IMAGE_FORMAT_GRAY_ALPHA => PixelFormat::GrayAlpha,
            GHOSTTY_KITTY_IMAGE_FORMAT_GRAY => PixelFormat::Gray,
            // Decoded PNGs are kept as RGBA.
            _ => PixelFormat::Rgba,
        }
    }

    fn bytes(self) -> usize {
        match self {
            PixelFormat::Rgba => 4,
            PixelFormat::Rgb => 3,
            PixelFormat::GrayAlpha => 2,
            PixelFormat::Gray => 1,
        }
    }

    /// One pixel as red, green, blue, alpha.
    fn rgba(self, px: &[u8]) -> [u8; 4] {
        match self {
            PixelFormat::Rgba => [px[0], px[1], px[2], px[3]],
            PixelFormat::Rgb => [px[0], px[1], px[2], 255],
            PixelFormat::GrayAlpha => [px[0], px[0], px[0], px[1]],
            PixelFormat::Gray => [px[0], px[0], px[0], 255],
        }
    }
}

/// An image in Ghostty's storage. `data` borrows the terminal's memory:
/// valid until the terminal next changes.
struct Image<'a> {
    width: u32,
    height: u32,
    generation: u64,
    format: PixelFormat,
    data: Option<&'a [u8]>,
}

impl Image<'_> {
    fn get<T>(handle: GhosttyKittyGraphicsImage, key: GhosttyKittyGraphicsImageData, init: T) -> T {
        let mut v = init;
        unsafe { ghostty_kitty_graphics_image_get(handle, key, ptr_mut(&mut v)) };
        v
    }

    /// The image `id`, if the storage has it.
    fn load(graphics: GhosttyKittyGraphics, id: u32) -> Option<Image<'static>> {
        let handle = unsafe { ghostty_kitty_graphics_image(graphics, id) };
        if handle.is_null() {
            return None;
        }
        let data_ptr: *const u8 = Self::get(handle, GHOSTTY_KITTY_IMAGE_DATA_DATA_PTR, std::ptr::null());
        let len: usize = Self::get(handle, GHOSTTY_KITTY_IMAGE_DATA_DATA_LEN, 0);
        // SAFETY: Ghostty's storage holds `len` bytes there until the terminal changes;
        // callers use the image before touching the terminal again.
        let data = (!data_ptr.is_null()).then(|| unsafe { std::slice::from_raw_parts(data_ptr, len) });
        Some(Image {
            width: Self::get(handle, GHOSTTY_KITTY_IMAGE_DATA_WIDTH, 0u32),
            height: Self::get(handle, GHOSTTY_KITTY_IMAGE_DATA_HEIGHT, 0u32),
            generation: Self::get(handle, GHOSTTY_KITTY_IMAGE_DATA_GENERATION, 0u64),
            format: PixelFormat::of(Self::get(handle, GHOSTTY_KITTY_IMAGE_DATA_FORMAT, GHOSTTY_KITTY_IMAGE_FORMAT_RGBA)),
            data,
        })
    }
}

/// A walk over every placement in the storage (freed when dropped).
struct PlacementWalk {
    it: GhosttyKittyGraphicsPlacementIterator,
}

impl PlacementWalk {
    fn over(graphics: GhosttyKittyGraphics) -> Option<PlacementWalk> {
        let mut it: GhosttyKittyGraphicsPlacementIterator = std::ptr::null_mut();
        if unsafe { ghostty_kitty_graphics_placement_iterator_new(std::ptr::null(), &mut it) } != GHOSTTY_SUCCESS {
            return None;
        }
        // Freed by the walk from here on, filled from the storage below.
        let mut walk = PlacementWalk { it };
        let bound = unsafe { ghostty_kitty_graphics_get(graphics, GHOSTTY_KITTY_GRAPHICS_DATA_PLACEMENT_ITERATOR, ptr_mut(&mut walk.it)) };
        (bound == GHOSTTY_SUCCESS).then_some(walk)
    }

    fn advance(&mut self) -> bool {
        unsafe { ghostty_kitty_graphics_placement_next(self.it) }
    }

    fn get<T: Default>(&self, key: GhosttyKittyGraphicsPlacementData) -> T {
        let mut v = T::default();
        unsafe { ghostty_kitty_graphics_placement_get(self.it, key, ptr_mut(&mut v)) };
        v
    }

    fn image_id(&self) -> u32 {
        self.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_IMAGE_ID)
    }

    fn is_virtual(&self) -> bool {
        self.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_IS_VIRTUAL)
    }

    /// Where Ghostty draws this placement now; `None` when off screen.
    fn on_screen(&self, graphics: GhosttyKittyGraphics, term: GhosttyTerminal) -> Option<GhosttyKittyGraphicsPlacementRenderInfo> {
        let image = unsafe { ghostty_kitty_graphics_image(graphics, self.image_id()) };
        if image.is_null() {
            return None;
        }
        let mut info = sized!(GhosttyKittyGraphicsPlacementRenderInfo);
        let ok = unsafe { ghostty_kitty_graphics_placement_render_info(self.it, image, term, &mut info) } == GHOSTTY_SUCCESS;
        (ok && info.viewport_visible).then_some(info)
    }
}

impl Drop for PlacementWalk {
    fn drop(&mut self) {
        unsafe { ghostty_kitty_graphics_placement_iterator_free(self.it) };
    }
}

// ---- Unicode placeholders -------------------------------------------------

/// A virtual placement: an image shown through placeholder cells, in a
/// box of `cols` × `rows` cells (0: worked out from the image size).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct VirtualBox {
    image: u32,
    placement: u32,
    cols: u32,
    rows: u32,
}

/// A placeholder cell: the image id's low 24 bits in its foreground
/// colour, the placement id in its underline colour, and diacritics for
/// the image row, column and the id's high byte (the kitty protocol).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Mark {
    image_low: u32,
    image_high: Option<u32>,
    placement: u32,
    row: Option<u32>,
    col: Option<u32>,
}

/// Placeholder cells side by side showing consecutive columns of one
/// image row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Strip {
    x: u16,
    y: u16,
    mark: Mark,
    row: u32,
    col: u32,
    len: u32,
}

impl Strip {
    fn start(x: u16, y: u16, mark: Mark) -> Strip {
        Strip { x, y, mark, row: mark.row.unwrap_or(0), col: mark.col.unwrap_or(0), len: 1 }
    }

    /// Take the next cell to the right if it continues this strip (an
    /// omitted row or column continues the cell before).
    fn extend(&mut self, mark: Mark) -> bool {
        let same_image = mark.image_low == self.mark.image_low && mark.placement == self.mark.placement && mark.image_high.is_none_or(|h| Some(h) == self.mark.image_high);
        let in_line = mark.row.is_none_or(|r| r == self.row) && mark.col.is_none_or(|c| c == self.col + self.len);
        if same_image && in_line {
            self.len += 1;
        }
        same_image && in_line
    }

    fn image(&self) -> u32 {
        self.mark.image_low | (self.mark.image_high.unwrap_or(0) << 24)
    }
}

/// An id carried in a colour: a palette index, or 24 bits of RGB.
fn id_in_color(color: GhosttyStyleColor) -> u32 {
    match color.tag {
        GHOSTTY_STYLE_COLOR_PALETTE => u32::from(unsafe { color.value.palette }),
        GHOSTTY_STYLE_COLOR_RGB => {
            let c = unsafe { color.value.rgb };
            u32::from_be_bytes([0, c.r, c.g, c.b])
        }
        _ => 0,
    }
}

/// The placeholder at `r`, if the cell is one.
fn mark_at(r: &GhosttyGridRef) -> Option<Mark> {
    let cps = codepoints_at(r);
    if cps.first() != Some(&u32::from(PLACEHOLDER)) {
        return None;
    }
    let mut style = sized!(GhosttyStyle);
    if unsafe { ghostty_grid_ref_style(r, &mut style) } != GHOSTTY_SUCCESS {
        return None;
    }
    let diacritic = |i: usize| cps.get(i).and_then(|c| crate::inline_images::placeholder_diacritic(*c));
    Some(Mark { image_low: id_in_color(style.fg_color), image_high: diacritic(3).filter(|h| *h < 256), placement: id_in_color(style.underline_color), row: diacritic(1), col: diacritic(2) })
}

/// Pixel sizes for fitting a placeholder image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Fit {
    image_w: u32,
    image_h: u32,
    cell_w: u32,
    cell_h: u32,
}

/// The part of a placeholder image one strip shows. The image is scaled
/// to fit its box of cells (ratio kept) and centred in it; the strip shows
/// what of it lies under its cells. Shared edges are rounded the same way
/// on both sides, so neighbouring strips meet without gaps.
fn fit_slice(strip: &Strip, b: VirtualBox, fit: Fit, generation: u64) -> Option<Placement> {
    let Fit { image_w, image_h, cell_w, cell_h } = fit;
    if image_w == 0 || image_h == 0 || cell_w == 0 || cell_h == 0 {
        return None;
    }
    let box_cols = if b.cols > 0 { b.cols } else { image_w.div_ceil(cell_w) };
    let box_rows = if b.rows > 0 { b.rows } else { image_h.div_ceil(cell_h) };
    if strip.col >= box_cols || strip.row >= box_rows {
        return None;
    }
    let (cw, ch) = (f64::from(cell_w), f64::from(cell_h));
    let (box_w, box_h) = (f64::from(box_cols) * cw, f64::from(box_rows) * ch);
    let k = (box_w / f64::from(image_w)).min(box_h / f64::from(image_h));
    let (shown_w, shown_h) = (f64::from(image_w) * k, f64::from(image_h) * k);
    let (pad_x, pad_y) = ((box_w - shown_w) / 2.0, (box_h - shown_h) / 2.0);
    // The strip's cells, in box pixels.
    let cell_left = f64::from(strip.col) * cw;
    let cell_top = f64::from(strip.row) * ch;
    let cell_right = f64::from((strip.col + strip.len).min(box_cols)) * cw;
    let cell_bottom = cell_top + ch;
    // Intersected with the shown image.
    let (x0, x1) = (cell_left.max(pad_x), cell_right.min(pad_x + shown_w));
    let (y0, y1) = (cell_top.max(pad_y), cell_bottom.min(pad_y + shown_h));
    if x0 >= x1 || y0 >= y1 {
        return None;
    }
    let to_image = |v: f64, pad: f64| ((v - pad) / k).round() as u32;
    let sx = to_image(x0, pad_x).min(image_w - 1);
    let sy = to_image(y0, pad_y).min(image_h - 1);
    let ex = to_image(x1, pad_x).clamp(sx + 1, image_w);
    let ey = to_image(y1, pad_y).clamp(sy + 1, image_h);
    let width = (x1.round() - x0.round()) as u32;
    let height = (y1.round() - y0.round()) as u32;
    if width == 0 || height == 0 {
        return None;
    }
    Some(Placement {
        image: b.image,
        generation,
        col: i32::from(strip.x),
        row: i32::from(strip.y),
        width,
        height,
        source: [sx, sy, ex - sx, ey - sy],
        offset: [(x0.round() - cell_left) as u32, (y0.round() - cell_top) as u32],
        cell_pixels: Some([cell_w, cell_h]),
        z: -1,
    })
}

/// Add a slice, joining it to the slice right above when that one shows
/// the same image columns and ends where this one starts.
fn stack(slices: &mut Vec<Placement>, next: Placement, cell_h: u32) {
    let top_of = |p: &Placement| i64::from(p.row) * i64::from(cell_h) + i64::from(p.offset[1]);
    let joins = |p: &Placement| {
        p.image == next.image
            && p.generation == next.generation
            && p.cell_pixels == next.cell_pixels
            && (p.col, p.offset[0], p.width) == (next.col, next.offset[0], next.width)
            && (p.source[0], p.source[2]) == (next.source[0], next.source[2])
            && p.source[1] + p.source[3] == next.source[1]
            && top_of(p) + i64::from(p.height) == top_of(&next)
    };
    match slices.iter_mut().find(|p| joins(p)) {
        Some(p) => {
            p.height += next.height;
            p.source[3] += next.source[3];
        }
        None => slices.push(next),
    }
}

// ---- Kitty commands --------------------------------------------------------

/// A Kitty graphics command (`ESC _ G key=value,… ESC \`) being written.
struct KittyCmd(String);

impl KittyCmd {
    fn new(action: char) -> KittyCmd {
        KittyCmd(format!("a={action}"))
    }

    fn set(mut self, key: char, value: impl std::fmt::Display) -> KittyCmd {
        let _ = write!(self.0, ",{key}={value}");
        self
    }

    /// `key=value` only when the value isn't zero (the protocol's default).
    fn set_nonzero(self, key: char, value: u32) -> KittyCmd {
        if value == 0 { self } else { self.set(key, value) }
    }

    fn control(&self) -> &str {
        &self.0
    }

    fn finish(self) -> String {
        format!("\x1b_G{}\x1b\\", self.0)
    }
}

/// Pixels of a restored image are at most this many bytes in total.
const RESTORE_BUDGET: usize = 32 * 1024 * 1024;

impl Vt {
    /// The cell size in pixels last given to [`Vt::resize`] (0 before).
    pub fn cell_size(&self) -> (u32, u32) {
        self.inbox.cell_px
    }

    /// Kitty images over shared memory on or off (the background core
    /// turns it off on macOS, where only the window can read them once).
    pub fn set_kitty_shared_memory(&mut self, on: bool) {
        unsafe { ghostty_terminal_set(self.term, GHOSTTY_TERMINAL_OPT_KITTY_IMAGE_MEDIUM_SHARED_MEM, ptr(&on)) };
    }

    fn graphics(&self) -> Option<GhosttyKittyGraphics> {
        fetch(std::ptr::null_mut(), |p| unsafe { ghostty_terminal_get(self.term, GHOSTTY_TERMINAL_DATA_KITTY_GRAPHICS, p) }).filter(|g: &GhosttyKittyGraphics| !g.is_null())
    }

    /// Kitty images visible in the viewport, lowest layer first: direct
    /// placements (they scroll with the text) and placeholder runs.
    pub fn placements(&self) -> Vec<Placement> {
        let Some(graphics) = self.graphics() else { return Vec::new() };
        let Some(mut walk) = PlacementWalk::over(graphics) else { return Vec::new() };
        let (max_dx, max_dy) = (self.inbox.cell_px.0.saturating_sub(1), self.inbox.cell_px.1.saturating_sub(1));
        let mut shown = Vec::new();
        let mut boxes = Vec::new();
        while walk.advance() {
            let image = walk.image_id();
            if walk.is_virtual() {
                boxes.push(VirtualBox {
                    image,
                    placement: walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_PLACEMENT_ID),
                    cols: walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_COLUMNS),
                    rows: walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_ROWS),
                });
                continue;
            }
            let Some(info) = walk.on_screen(graphics, self.term) else { continue };
            let generation = Image::load(graphics, image).map_or(0, |i| i.generation);
            // Ghostty draws offsets clamped into the first cell.
            let dx: u32 = walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_X_OFFSET);
            let dy: u32 = walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_Y_OFFSET);
            shown.push(Placement {
                image,
                generation,
                col: info.viewport_col,
                row: info.viewport_row,
                width: info.pixel_width,
                height: info.pixel_height,
                source: [info.source_x, info.source_y, info.source_width, info.source_height],
                offset: [dx.min(max_dx), dy.min(max_dy)],
                cell_pixels: None,
                z: walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_Z),
            });
        }
        drop(walk);
        shown.extend(self.placeholder_slices(graphics, &boxes));
        shown.sort_by_key(|p| p.z);
        shown
    }

    /// The placeholder strips on screen, left to right per row.
    fn placeholder_strips(&self) -> Vec<Strip> {
        let mut strips = Vec::new();
        for y in 0..self.rows {
            if !self.grid_ref(GHOSTTY_POINT_TAG_VIEWPORT, 0, u32::from(y)).is_some_and(|r| has_placeholders(&r)) {
                continue;
            }
            let mut open: Option<Strip> = None;
            for x in 0..self.cols {
                let Some(mark) = self.grid_ref(GHOSTTY_POINT_TAG_VIEWPORT, x, u32::from(y)).and_then(|r| mark_at(&r)) else {
                    strips.extend(open.take());
                    continue;
                };
                if !open.as_mut().is_some_and(|s| s.extend(mark)) {
                    strips.extend(open.replace(Strip::start(x, y, mark)));
                }
            }
            strips.extend(open);
        }
        strips
    }

    /// Placeholder strips as slices of their images.
    fn placeholder_slices(&self, graphics: GhosttyKittyGraphics, boxes: &[VirtualBox]) -> Vec<Placement> {
        if boxes.is_empty() {
            return Vec::new();
        }
        let px = |data| fetch(0u32, |p| unsafe { ghostty_terminal_get(self.term, data, p) }).unwrap_or(0);
        let cell_w = (px(GHOSTTY_TERMINAL_DATA_WIDTH_PX) / u32::from(self.cols.max(1))).max(1);
        let cell_h = (px(GHOSTTY_TERMINAL_DATA_HEIGHT_PX) / u32::from(self.rows.max(1))).max(1);
        let mut slices = Vec::new();
        for strip in self.placeholder_strips() {
            let id = strip.image();
            let Some(b) = boxes.iter().find(|b| b.image == id && (strip.mark.placement == 0 || b.placement == strip.mark.placement)) else { continue };
            let Some(image) = Image::load(graphics, id) else { continue };
            let fit = Fit { image_w: image.width, image_h: image.height, cell_w, cell_h };
            if let Some(slice) = fit_slice(&strip, *b, fit, image.generation) {
                stack(&mut slices, slice, cell_h);
            }
        }
        slices
    }

    /// Kitty commands that bring this terminal's images back in a fresh
    /// `Vt` fed [`Vt::snapshot`] (a window attaching to the background
    /// core): each placed image's pixels (within [`RESTORE_BUDGET`]), then
    /// its placeholder placements and its placements on the screen (ones
    /// scrolled into the history stay behind). All quiet (`q=2`). Kept
    /// apart from `snapshot`, which is also saved as screen history.
    pub fn image_snapshot(&self) -> Vec<u8> {
        let Some(graphics) = self.graphics() else { return Vec::new() };
        let Some(mut walk) = PlacementWalk::over(graphics) else { return Vec::new() };
        let mut ids: Vec<u32> = Vec::new();
        let mut placing = String::new();
        while walk.advance() {
            let id = walk.image_id();
            let get = |key| walk.get::<u32>(key);
            let base = |cmd: KittyCmd| cmd.set('i', id).set_nonzero('p', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_PLACEMENT_ID));
            let cells = |cmd: KittyCmd| cmd.set_nonzero('c', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_COLUMNS)).set_nonzero('r', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_ROWS));
            if walk.is_virtual() {
                placing.push_str(&cells(base(KittyCmd::new('p').set('U', 1))).set('q', 2).finish());
            } else {
                let Some(info) = walk.on_screen(graphics, self.term).filter(|i| i.viewport_row >= 0 && i.viewport_col >= 0) else { continue };
                let cmd = base(KittyCmd::new('p'))
                    .set_nonzero('x', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_SOURCE_X))
                    .set_nonzero('y', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_SOURCE_Y))
                    .set_nonzero('w', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_SOURCE_WIDTH))
                    .set_nonzero('h', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_SOURCE_HEIGHT))
                    .set_nonzero('X', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_X_OFFSET))
                    .set_nonzero('Y', get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_Y_OFFSET));
                let z: i32 = walk.get(GHOSTTY_KITTY_GRAPHICS_PLACEMENT_DATA_Z);
                // At its cell, the cursor saved and put back (C=1: placing doesn't move it).
                let cmd = cells(cmd).set('z', z).set('C', 1).set('q', 2);
                let _ = write!(placing, "\x1b7\x1b[{};{}H{}\x1b8", info.viewport_row + 1, info.viewport_col + 1, cmd.finish());
            }
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        drop(walk);
        let mut out = Vec::new();
        let mut budget = RESTORE_BUDGET;
        for id in ids {
            let Some(image) = Image::load(graphics, id) else { continue };
            let Some(data) = image.data else { continue };
            let Some(left) = budget.checked_sub(data.len()) else { continue };
            budget = left;
            let (f, pixels): (u32, Cow<[u8]>) = match image.format {
                PixelFormat::Rgb => (24, Cow::Borrowed(data)),
                PixelFormat::Rgba => (32, Cow::Borrowed(data)),
                other => (32, Cow::Owned(data.chunks_exact(other.bytes()).flat_map(|px| other.rgba(px)).collect())),
            };
            let cmd = KittyCmd::new('t').set('f', f).set('s', image.width).set('v', image.height).set('i', id).set('q', 2);
            out.extend(crate::inline_images::kitty_chunked(cmd.control(), &pixels));
        }
        out.extend_from_slice(placing.as_bytes());
        out
    }

    /// An image's pixels as BGRA (what GPUI uploads), cropped to `source`
    /// (x, y, width, height); `None` when it is gone or not loaded yet.
    pub fn image_bgra(&self, id: u32, source: [u32; 4]) -> Option<(u32, u32, Vec<u8>)> {
        let image = Image::load(self.graphics()?, id)?;
        let data = image.data?;
        let [x, y, w, h] = source;
        let w = w.min(image.width.saturating_sub(x));
        let h = h.min(image.height.saturating_sub(y));
        if w == 0 || h == 0 {
            return None;
        }
        let bpp = image.format.bytes();
        let stride = image.width as usize * bpp;
        let mut out = Vec::with_capacity(w as usize * h as usize * 4);
        for row in y..y + h {
            let from = row as usize * stride + x as usize * bpp;
            for px in data.get(from..from + w as usize * bpp)?.chunks_exact(bpp) {
                let [r, g, b, a] = image.format.rgba(px);
                out.extend_from_slice(&[b, g, r, a]);
            }
        }
        Some((w, h, out))
    }
}

#[cfg(test)]
mod unit {
    use super::*;

    fn mark(row: Option<u32>, col: Option<u32>) -> Mark {
        Mark { image_low: 7, image_high: None, placement: 0, row, col }
    }

    #[test]
    fn strips_take_continuing_cells() {
        let mut s = Strip::start(3, 1, mark(Some(0), Some(0)));
        assert!(s.extend(mark(Some(0), Some(1))));
        assert!(s.extend(mark(None, None)), "omitted row and column continue");
        assert!(!s.extend(mark(Some(0), Some(7))), "a jump starts a new strip");
        assert!(!s.extend(mark(Some(1), None)), "another image row");
        assert_eq!((s.len, s.image()), (3, 7));
    }

    #[test]
    fn a_square_image_fits_a_tall_box_centred() {
        let b = VirtualBox { image: 7, placement: 0, cols: 2, rows: 2 };
        let fit = Fit { image_w: 20, image_h: 20, cell_w: 10, cell_h: 20 };
        // Box 20×40; image scaled to 20×20, 10 px down.
        let top = fit_slice(&Strip { x: 3, y: 1, mark: mark(None, None), row: 0, col: 0, len: 2 }, b, fit, 1).unwrap();
        assert_eq!((top.width, top.height, top.offset, top.source), (20, 10, [0, 10], [0, 0, 20, 10]));
        let bottom = fit_slice(&Strip { x: 3, y: 2, mark: mark(None, None), row: 1, col: 0, len: 2 }, b, fit, 1).unwrap();
        assert_eq!((bottom.height, bottom.offset, bottom.source), (10, [0, 0], [0, 10, 20, 10]));
        let mut slices = vec![top];
        stack(&mut slices, bottom, 20);
        assert_eq!(slices.len(), 1);
        assert_eq!((slices[0].height, slices[0].source), (20, [0, 0, 20, 20]));
        assert!(fit_slice(&Strip { x: 0, y: 0, mark: mark(None, None), row: 2, col: 0, len: 1 }, b, fit, 1).is_none(), "outside the box");
    }

    #[test]
    fn pixel_formats_and_commands() {
        assert_eq!(PixelFormat::GrayAlpha.rgba(&[9, 4]), [9, 9, 9, 4]);
        assert_eq!(PixelFormat::Rgb.rgba(&[1, 2, 3]), [1, 2, 3, 255]);
        assert_eq!(KittyCmd::new('p').set('i', 4).set_nonzero('p', 0).set('q', 2).finish(), "\x1b_Ga=p,i=4,q=2\x1b\\");
    }
}
