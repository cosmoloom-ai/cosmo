---
name: cosmo-emulator
description: "Drive an Android emulator or device (adb) or an iOS Simulator through cosmo emulator: list, attach to the worktree, screenshot, tap and swipe at normalized coordinates, gestures, typing, hardware keys, rotation, shutting down. Use when testing a mobile app on an emulator."
metadata:
  short-description: run and check an app on a phone emulator or simulator
---

# cosmo-emulator

Drive an Android emulator or device (over `adb`) or, on macOS, an iOS Simulator
(`xcrun simctl`) through `cosmo emulator`. The device is attached to your worktree and the
app shows its screen in the emulator pane, so the user sees what you do. Build and install
the app first with its own tools (Gradle, `adb install`, Xcode).

## Find and attach

```
cosmo emulator list --json
cosmo emulator start Pixel_9               # only when none runs: a virtual device or a simulator of the list
cosmo emulator attach emulator-5554
```

- Nothing is installed for you: without `adb` the list is empty and commands fail with
  `adb_unavailable`; tell the user instead of installing it.
- A device that was started needs up to a minute: repeat `list` until its state is `device` or
  `Booted`. Start none when one runs already, and leave running what the user started.
- With one running device, commands use it without `attach`; with several, attach one or
  pass `--device <id-or-name>`.

## Act

Coordinates are fractions of the screen (0–1), not pixels:

```
cosmo emulator screenshot                  # prints the PNG path; look at it first
cosmo emulator tap 0.5 0.7
cosmo emulator swipe 0.5 0.8 0.5 0.2 --duration 300
cosmo emulator gesture '[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.5},{"type":"end","x":0.5,"y":0.2}]'
cosmo emulator type "hello"
cosmo emulator key back                    # home, back, enter, delete, tab, menu, app_switch…
cosmo emulator rotate landscape_left
cosmo emulator kill                        # shut the emulator down (never a real phone)
```

- Take a screenshot after each step that changes the screen before deciding the next tap.
- `type` types into the focused field: tap the field first.
- An iOS Simulator takes no taps or typing through `simctl` (`unsupported_on_ios`): use
  `screenshot`, `kill`, and the app's own test tooling there.
- Use `adb` directly for what this does not cover (installing, logcat, permissions), on the
  same device id.
