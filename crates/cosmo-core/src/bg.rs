//! Background work for slow calls (git, gh, keychain, worktree creation,
//! scripts), so the UI thread never blocks on a process or a disk scan.
//!
//! Two shapes:
//! - [`spawn`] returns a [`Pending`] the UI polls on its next frame
//!   (`try_take`), with a shared generation counter ([`generation`]) that
//!   moves whenever any job finishes, so a view knows when to look;
//! - [`spawn_then`] runs a callback on the worker thread when done.
//!
//! The UI may of course keep using its own executor; these are for callers
//! without one (and for core services).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Bumped whenever any background job finishes.
pub fn generation() -> u64 {
    GENERATION.load(Ordering::Relaxed)
}

/// The result of a background job, once it is there.
pub struct Pending<T> {
    rx: mpsc::Receiver<T>,
    done: Option<T>,
}

impl<T> Pending<T> {
    /// The result if the job has finished (taken once).
    pub fn try_take(&mut self) -> Option<T> {
        if let Some(v) = self.done.take() {
            return Some(v);
        }
        self.rx.try_recv().ok()
    }

    /// Whether the result is ready (without taking it).
    pub fn is_ready(&mut self) -> bool {
        if self.done.is_none() {
            self.done = self.rx.try_recv().ok();
        }
        self.done.is_some()
    }

    /// Block until the result is there (tests, CLI).
    pub fn wait(mut self) -> Option<T> {
        self.done.take().or_else(|| self.rx.recv().ok())
    }
}

/// Run `f` on a new thread.
pub fn spawn<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Pending<T> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let v = f();
        let _ = tx.send(v);
        GENERATION.fetch_add(1, Ordering::Relaxed);
    });
    Pending { rx, done: None }
}

/// Run `f` on a new thread and hand its result to `then` there.
pub fn spawn_then<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static, then: impl FnOnce(T) + Send + 'static) {
    std::thread::spawn(move || {
        let v = f();
        then(v);
        GENERATION.fetch_add(1, Ordering::Relaxed);
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn pending_delivers_once() {
        let mut p = super::spawn(|| 41 + 1);
        let v = loop {
            if let Some(v) = p.try_take() {
                break v;
            }
            std::thread::yield_now();
        };
        assert_eq!(v, 42);
        assert!(p.try_take().is_none());
    }
}
