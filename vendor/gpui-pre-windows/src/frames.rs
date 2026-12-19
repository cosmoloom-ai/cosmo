// Added for Cosmo (not in the upstream crate): frames on demand.
//
//! Frames on demand. The vsync thread used to redraw every window on every
//! vsync, so an idle window still woke the app at the display's refresh
//! rate (165 times a second on a 165 Hz screen). Now a window asks for a
//! frame (GPUI's `frame_waker` and `schedule_frame`, as on macOS) and the
//! thread sleeps while none has. Without requests it still wakes once a
//! second to check the device and the windows' visibility.

use std::{
    cell::Cell,
    sync::{
        Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use gpui::FrameRequestSource;

use crate::VSyncProvider;

/// How long the vsync thread sleeps without a request before it checks the
/// device and the windows' visibility again.
const IDLE_CHECK: Duration = Duration::from_secs(1);

/// A longer gap than this since the last frame means the thread woke from
/// idle: the frame is drawn at once (DWM has nothing queued for the window,
/// so the present lands at the next composition anyway), while frames that
/// follow closely wait for vsync, so continuous animation cannot spin.
const IDLE_GAP: Duration = Duration::from_millis(40);

/// How long a touchpad contact keeps Direct Manipulation updating before its
/// gesture starts.
const CONTACT_POLL: Duration = Duration::from_secs(1);

struct Wake {
    pending: Mutex<bool>,
    changed: Condvar,
}

/// One vsync thread runs at a time; a replacement may start before the
/// previous one has seen its stop flag, so every waiter is woken.
static WAKE: Wake = Wake {
    pending: Mutex::new(false),
    changed: Condvar::new(),
};

/// Wakes the vsync thread: a window asked for a frame, or the thread should
/// stop.
pub(crate) fn wake() {
    *WAKE.pending.lock().unwrap_or_else(|e| e.into_inner()) = true;
    WAKE.changed.notify_all();
}

/// Waits until a frame is asked for, `stop` is set, or [`IDLE_CHECK`] passes.
pub(crate) fn wait(stop: &AtomicBool) {
    let deadline = Instant::now() + IDLE_CHECK;
    let mut pending = WAKE.pending.lock().unwrap_or_else(|e| e.into_inner());
    while !*pending && !stop.load(Ordering::Acquire) {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        pending = WAKE
            .changed
            .wait_timeout(pending, deadline - now)
            .unwrap_or_else(|e| e.into_inner())
            .0;
    }
    // A stopping thread leaves the wake to the thread that replaces it.
    if !stop.load(Ordering::Acquire) {
        *pending = false;
    }
}

/// Paces a frame that a window asked for (see [`IDLE_GAP`]).
pub(crate) fn pace(last_frame: &mut Option<Instant>, vsync: &VSyncProvider) -> FrameRequestSource {
    let idle = last_frame.is_none_or(|at| at.elapsed() > IDLE_GAP);
    let source = if idle {
        FrameRequestSource::LocalSchedule
    } else {
        vsync.wait_for_vsync()
    };
    *last_frame = Some(Instant::now());
    source
}

/// A window's request for a frame, taken by the vsync thread.
pub(crate) struct FrameRequest {
    pending: AtomicBool,
}

impl FrameRequest {
    /// Pending from the start, so the window's first frame is drawn.
    pub(crate) fn new() -> Self {
        Self {
            pending: AtomicBool::new(true),
        }
    }

    pub(crate) fn request(&self) {
        // A request already pending has woken the thread, which has yet to
        // take it.
        if !self.pending.swap(true, Ordering::AcqRel) {
            wake();
        }
    }

    pub(crate) fn is_pending(&self) -> bool {
        self.pending.load(Ordering::Acquire)
    }

    pub(crate) fn take(&self) -> bool {
        self.pending.swap(false, Ordering::AcqRel)
    }
}

/// Keeps frames coming while a touchpad gesture runs: Direct Manipulation
/// sends its updates only from the frame's `Update` call.
pub(crate) struct ManipulationFrames {
    contact_at: Cell<Option<Instant>>,
}

impl ManipulationFrames {
    pub(crate) fn new() -> Self {
        Self {
            contact_at: Cell::new(None),
        }
    }

    /// A touchpad touched the window: its gesture may start soon.
    pub(crate) fn contact(&self, request: &FrameRequest) {
        self.contact_at.set(Some(Instant::now()));
        request.request();
    }

    /// After a frame's `Update`: asks for the next frame while the gesture
    /// (or its inertia) runs, or shortly after a contact.
    pub(crate) fn after_update(&self, running: bool, request: &FrameRequest) {
        if running {
            self.contact_at.set(None);
        }
        let contact = self
            .contact_at
            .get()
            .is_some_and(|at| at.elapsed() < CONTACT_POLL);
        if running || contact {
            request.request();
        } else {
            self.contact_at.set(None);
        }
    }
}
