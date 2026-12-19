//! Added for Cosmo: frames on demand on X11.
//!
//! The published crate runs a refresh-rate timer for every visible window
//! that asks GPUI for a frame on every tick, so an idle window wakes the app
//! at the display's refresh rate. Here a window asks for a frame the way GPUI
//! asks on macOS and Wayland, through `schedule_frame` and `frame_waker`. Its
//! timer keeps ticking at the refresh rate while frames are asked for. Once a
//! tick finds no request, the timer parks: it then wakes only once a second,
//! to read X events that requests may have left in xcb's queue, and a new
//! request pings the event loop to restart it at once.

use std::{cell::Cell, time::Duration};

use calloop::ping::Ping;

/// How often a parked refresh timer still wakes.
pub(crate) const IDLE_CHECK: Duration = Duration::from_secs(1);

/// A window's request for a frame, read by its refresh timer.
pub(crate) struct FrameRequest {
    /// A frame was asked for and has not been drawn yet. A new window starts
    /// with one, for its first frame.
    pending: Cell<bool>,
    /// The refresh timer found nothing to draw and is waiting for `IDLE_CHECK`:
    /// a request must ping the loop to restart it.
    parked: Cell<bool>,
    ping: Ping,
}

impl FrameRequest {
    pub(crate) fn new(ping: Ping) -> Self {
        Self {
            pending: Cell::new(true),
            parked: Cell::new(false),
            ping,
        }
    }

    /// Asks for a frame. Pings the event loop if the refresh timer is parked.
    pub(crate) fn request(&self) {
        self.pending.set(true);
        if self.parked.get() {
            self.ping.ping();
        }
    }

    /// Whether a frame was asked for, clearing the request.
    pub(crate) fn take(&self) -> bool {
        self.pending.replace(false)
    }

    pub(crate) fn is_pending(&self) -> bool {
        self.pending.get()
    }

    /// The refresh timer goes idle: requests from now on ping the loop.
    pub(crate) fn park(&self) {
        self.parked.set(true);
    }

    /// The refresh timer runs again. Returns whether it was parked.
    pub(crate) fn unpark(&self) -> bool {
        self.parked.replace(false)
    }
}
