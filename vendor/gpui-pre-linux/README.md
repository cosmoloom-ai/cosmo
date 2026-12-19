# gpui-pre-linux 0.3.16, modified for Cosmo

GPUI's Linux platform as published on crates.io (`gpui-pre-linux` 0.3.16,
Apache-2.0, see `LICENSE-APACHE`), used through `[patch.crates-io]` in the
workspace `Cargo.toml`, with one change: **frames on demand on X11**.

On X11 the published crate runs a refresh-rate timer for every visible
window, and each tick asks GPUI for a frame. So an idle window still wakes
the app at the display's refresh rate (60 to 165 times a second). Wayland
already draws on demand and is unchanged.

Here an X11 window asks for a frame the way GPUI asks on macOS and Wayland,
through the platform window's `schedule_frame` and `frame_waker`. Its timer
keeps the refresh-rate pace while frames are asked for. When a tick finds
none, the timer parks and wakes only once a second, to read X events left in
xcb's queue. A new request pings the event loop, which restarts the timer at
once. A GPU recovery or a renderer that needs another pass asks for its frame.

Changed files (each change is marked "Modified for Cosmo" or "Added for Cosmo"):

- `src/linux/x11/frames.rs` (new): the per-window request, parking and the
  idle check.
- `src/linux/x11/client.rs`:
  - The refresh timer draws only when asked and parks when idle.
  - Each window's ping restarts a parked timer.
  - The ping is removed with the window.
- `src/linux/x11/window.rs`:
  - `schedule_frame` and `frame_waker`.
  - `draw` asks for the frame a recovery or a redraw needs.
- `src/linux/x11.rs`: the new module.
