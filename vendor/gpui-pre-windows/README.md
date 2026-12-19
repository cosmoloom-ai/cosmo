# gpui-pre-windows 0.3.16, modified for Cosmo

GPUI's Windows platform as published on crates.io (`gpui-pre-windows` 0.3.16,
Apache-2.0, see `LICENSE-APACHE`), used through `[patch.crates-io]` in the
workspace `Cargo.toml`, with one change: **frames on demand**.

The published crate redraws every window on every vsync: its vsync thread
calls `DwmFlush` and then `RedrawWindow` for each window, so an idle window
still wakes the app at the display's refresh rate (165 times a second on a
165 Hz screen, a few percent of a core and no deep CPU sleep on a laptop).

Here a window asks for a frame the way GPUI asks on macOS, through the
platform window's `frame_waker` (a view was notified) and `schedule_frame`
(an animation frame, a present, a throttled retry), and the vsync thread
sleeps until one has. Without requests it still wakes once a second to check
the GPU device and the windows' visibility. A frame asked for after idle is
drawn at once; frames that follow closely keep waiting for vsync.

Changed files (each change is marked "Modified for Cosmo" or "Added for Cosmo"):

- `src/frames.rs` (new): the wake, the per-window request, pacing, and the
  frames a touchpad gesture needs.
- `src/platform.rs`: the vsync thread waits for requests and redraws only
  the windows that asked.
- `src/window.rs`: `schedule_frame` and `frame_waker`.
- `src/events.rs`: a draw deferred while another runs asks for a frame.
- `src/direct_manipulation.rs`: a touchpad gesture asks for frames while it
  (or its inertia) runs.
- `src/gpui_windows.rs`: the new module.

To update: copy the new version's `src/`, `Cargo.toml` and `LICENSE-APACHE`
here and apply the changes again.
