//! Mouse reports for programs that track the mouse, encoded by
//! libghostty-vt's mouse encoder in whatever mode and format (X10, SGR,
//! UTF-8, urxvt, SGR pixels) the program asked for.

use super::ffi::{expect_ok, ptr, sized};
use super::{Mods, Vt};
use ghostty_sys::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseAction {
    Press,
    Release,
    Motion,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseButton {
    Left,
    Middle,
    Right,
    WheelUp,
    WheelDown,
}

impl MouseButton {
    fn code(self) -> GhosttyMouseButton {
        match self {
            MouseButton::Left => GHOSTTY_MOUSE_BUTTON_LEFT,
            MouseButton::Middle => GHOSTTY_MOUSE_BUTTON_MIDDLE,
            MouseButton::Right => GHOSTTY_MOUSE_BUTTON_RIGHT,
            // The wheel is buttons 4 and 5 in every mouse protocol.
            MouseButton::WheelUp => GHOSTTY_MOUSE_BUTTON_FOUR,
            MouseButton::WheelDown => GHOSTTY_MOUSE_BUTTON_FIVE,
        }
    }
}

impl MouseAction {
    fn code(self) -> GhosttyMouseAction {
        match self {
            MouseAction::Press => GHOSTTY_MOUSE_ACTION_PRESS,
            MouseAction::Release => GHOSTTY_MOUSE_ACTION_RELEASE,
            MouseAction::Motion => GHOSTTY_MOUSE_ACTION_MOTION,
        }
    }
}

/// The encoder and its reusable event.
pub(super) struct MouseEncoder {
    encoder: GhosttyMouseEncoder,
    event: GhosttyMouseEvent,
}

impl MouseEncoder {
    pub fn new() -> MouseEncoder {
        let (mut encoder, mut event) = (std::ptr::null_mut(), std::ptr::null_mut());
        unsafe {
            expect_ok(ghostty_mouse_encoder_new(std::ptr::null(), &mut encoder), "mouse encoder");
            expect_ok(ghostty_mouse_event_new(std::ptr::null(), &mut event), "mouse event");
        }
        MouseEncoder { encoder, event }
    }

    /// # Safety
    /// Called once; the handles are unusable afterwards.
    pub unsafe fn release(&mut self) {
        unsafe {
            ghostty_mouse_event_free(self.event);
            ghostty_mouse_encoder_free(self.encoder);
        }
    }
}

/// The pixel grid the encoder works in. Its cells must be whole pixels,
/// while the view's cells usually are not: the grid uses each cell size
/// rounded, and a pointer position is carried over proportionally
/// ([`PixelGrid::place`]), so the cell it falls in stays the same.
#[derive(Clone, Copy, Debug, PartialEq)]
struct PixelGrid {
    cell_w: u32,
    cell_h: u32,
    view_cell_w: f32,
    view_cell_h: f32,
}

impl PixelGrid {
    fn new(cell_w: f32, cell_h: f32) -> PixelGrid {
        let whole = |v: f32| v.round().max(1.0) as u32;
        PixelGrid { cell_w: whole(cell_w), cell_h: whole(cell_h), view_cell_w: cell_w.max(1.0), view_cell_h: cell_h.max(1.0) }
    }

    /// A view position in this grid's pixels.
    fn place(&self, x: f32, y: f32) -> GhosttyMousePosition {
        GhosttyMousePosition { x: x * self.cell_w as f32 / self.view_cell_w, y: y * self.cell_h as f32 / self.view_cell_h }
    }

    fn encoder_size(&self, cols: u16, rows: u16) -> GhosttyMouseEncoderSize {
        sized!(GhosttyMouseEncoderSize {
            screen_width: u32::from(cols) * self.cell_w,
            screen_height: u32::from(rows) * self.cell_h,
            cell_width: self.cell_w,
            cell_height: self.cell_h,
        })
    }
}

impl Vt {
    /// A mouse event for a program that tracks the mouse; `x`, `y` in pixels
    /// inside the grid, `cell_w`/`cell_h` a cell's size in the same pixels,
    /// `any_pressed` whether a button is held (for motion reports). Empty
    /// when the program doesn't want this event.
    #[allow(clippy::too_many_arguments)]
    pub fn encode_mouse(&mut self, action: MouseAction, button: Option<MouseButton>, mods: Mods, x: f32, y: f32, cell_w: f32, cell_h: f32, any_pressed: bool) -> Vec<u8> {
        let grid = PixelGrid::new(cell_w, cell_h);
        let size = grid.encoder_size(self.cols, self.rows);
        let (encoder, event) = (self.mouse.encoder, self.mouse.event);
        let mut out = [0u8; 64];
        let mut len = 0usize;
        let result = unsafe {
            // The tracking mode and format are the program's, read fresh.
            ghostty_mouse_encoder_setopt_from_terminal(encoder, self.term);
            ghostty_mouse_encoder_setopt(encoder, GHOSTTY_MOUSE_ENCODER_OPT_SIZE, ptr(&size));
            ghostty_mouse_encoder_setopt(encoder, GHOSTTY_MOUSE_ENCODER_OPT_ANY_BUTTON_PRESSED, ptr(&any_pressed));
            ghostty_mouse_event_set_action(event, action.code());
            match button {
                Some(b) => ghostty_mouse_event_set_button(event, b.code()),
                None => ghostty_mouse_event_clear_button(event),
            }
            ghostty_mouse_event_set_mods(event, mods.bits());
            ghostty_mouse_event_set_position(event, grid.place(x, y));
            ghostty_mouse_encoder_encode(encoder, event, out.as_mut_ptr() as *mut _, out.len(), &mut len)
        };
        if result == GHOSTTY_SUCCESS { out[..len.min(out.len())].to_vec() } else { Vec::new() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fractional_cells_keep_the_pointer_in_its_cell() {
        let grid = PixelGrid::new(7.6, 15.4);
        assert_eq!((grid.cell_w, grid.cell_h), (8, 15));
        // Just inside column 10 / row 3 of the view stays inside them.
        for (x, col) in [(10.0 * 7.6 + 0.1, 10), (11.0 * 7.6 - 0.1, 10)] {
            assert_eq!((grid.place(x, 0.0).x / 8.0).floor() as u32, col);
        }
        assert_eq!((grid.place(0.0, 3.0 * 15.4 + 0.2).y / 15.0).floor() as u32, 3);
        let size = grid.encoder_size(80, 24);
        assert_eq!((size.screen_width, size.screen_height, size.cell_width, size.cell_height), (640, 360, 8, 15));
        // Degenerate sizes never reach the encoder as zero.
        assert_eq!(PixelGrid::new(0.0, 0.2).cell_w, 1);
    }
}
