# Developing Cosmo

Building from source, the CI, releases and where the code lives.

- [Build](#build)
- [Releases](#releases)
- [Code map](#code-map)

## Build

Requires Rust 1.100 or newer and **Zig 0.16** (it builds Ghostty's libghostty-vt). Ghostty and Cosmo's
plugins (`cosmo-plugins`) are git submodules: clone with `--recurse-submodules`, or initialise them once
from the repository root.

```sh
git submodule update --init --recursive   # Ghostty and cosmo-plugins
cargo build --release          # builds cosmo-desktop and the cosmo CLI side by side
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
./target/release/cosmo-desktop [folder]
cargo run -p cosmo-app --example terminal -- dark   # the terminal alone, with your shell
```

Without the submodules the build stops at `ghostty-sys` ("vendor/ghostty missing") or `cosmo-core`
("cosmo-plugins missing").

**A clean profile for tests and manual runs.** `COSMO_CONFIG_DIR=<dir>` moves Cosmo's settings and
`COSMO_PTYD_DIR=<dir>` its terminal daemon. Debug and test builds also honour `COSMO_HOME_DIR=<dir>`:
every read or write under the user's home (the agents' own settings with their MCP servers, skills,
sign-in files and transcripts, `~/.ssh`, the default worktree folder, terminal themes in the
application data folders) goes through `cosmo_core::home`, which then uses that folder. On Windows
the home comes from the system, so setting `HOME` or `USERPROFILE` alone does not move it. The UI
tests set it (and clear the variables that move single agents' folders), so no test reads the
user's real files.

**Zig.** `crates/ghostty-sys/build/main.rs` runs `zig build` in `vendor/ghostty` (ReleaseFast, for the
Rust target, static library only). It looks for Zig in this order:

1. the `ZIG` environment variable — the full path of the `zig` executable;
2. a Zig 0.16 unpacked under `~/.local/zig/` (on this machine
   `C:\Users\<you>\.local\zig\zig-x86_64-windows-0.16.0\zig.exe`);
3. `zig` on PATH.

Any other version stops the build with a clear message. To pin Zig, set `ZIG` in your environment
or in your own `~/.cargo/config.toml` (the repository's `.cargo/config.toml` is checked in):

```toml
[env]
ZIG = 'C:\Users\<you>\.local\zig\zig-x86_64-windows-0.16.0\zig.exe'
```

The first build fetches one Zig package (uucode, from GitHub) into Zig's global cache and spends
about a minute and a half on libghostty-vt per Cargo profile; later builds reuse it. On Windows
with Visual Studio 2026 the build defines `_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH`, because the
MSVC STL asks for Clang 22 and Zig 0.16 bundles Clang 21. No libclang is needed: the bindings are
checked in (`crates/ghostty-sys/src/bindings.rs`). After moving the submodule, regenerate them with
`LIBCLANG_PATH=<folder with libclang> cargo build -p ghostty-sys --features regenerate-bindings`
and copy `bindings.rs` from that build's `out` folder.

**Linking (MSVC).** Ghostty's static library bundles Zig's compiler_rt, which defines `memset`,
`memcpy`, `memcmp`, `strlen` and libm, and exports `_fltused`. Linked as is, link.exe takes those
from it for the whole program (the C runtime comes later on the link line): the app ran on Zig's
memcpy instead of the MSVC CRT's, and the `cosmo` CLI, which never calls Ghostty but gets
`cosmo-core`'s `terminal` feature in a workspace build, pulled in all of libghostty-vt (2.4 MB).
The build script therefore removes `compiler_rt.obj` from the archive and makes `_fltused` local to
Ghostty's object (Rust's `compiler_builtins` and the CRT provide everything compiler_rt did).
Check with a linker map, e.g.
`cargo rustc --release -p cosmo-cli --bin cosmo -- -C link-arg=-MAP:cosmo.map`:
`memcpy` / `memset` from `vcruntime` in both binaries. Release builds have no LTO (see Build
speed), so a workspace build's CLI still carries the Ghostty objects `cosmo-core`'s terminal
code refers to (about 2.7 MB; it never calls them). For a package, build the CLI on its own:
`cargo build --release -p cosmo-cli` leaves out the `terminal` feature (about 0.8 MB).

**Chromium (CEF).** Every web view in the app (the Plan > Screens canvas and the browser tabs) is
Chromium, embedded with CEF through the `cef` crate (`crates/cosmo-app/src/ui/web_engine.rs` starts
it, `ui/webview.rs` places its views). The build links the CEF build named in
`packaging/cef/builds.json`; a plain `cargo build` (or `cargo build --release`) gets it by itself.
The checked-in `.cargo/config.toml` points the `cef` crate's build script at Cosmo's own GitHub
release (`cef-158.0.7`, the official CEF builds from cef-builds.spotifycdn.com, with an `index.json`
naming them) and at `.cef/` (git-ignored): the first build downloads the build for its target
there, checks its SHA-1 and unpacks it; later builds reuse it. Programs built this way run with
Chromium straight from `target/<profile>/`.

`packaging/cef/fetch` gets the same build, laid out the same way, into `~/.cache/cosmo-cef`
and prints `CEF_PATH`; the packages and CI use it (`eval "$(bash packaging/cef/fetch)"`), and a
`CEF_PATH` set in the environment wins over `.cargo/config.toml`. To move to a new CEF, bump the
`cef` crate (its version names the CEF it wants), upload the four `minimal` archives (under their
CEF names) and a new `index.json` to a new release, and update `builds.json` and the URL in
`.cargo/config.toml`. Chromium's subprocesses run `cosmo-web-helper` (a second
program of cosmo-app), never `cosmo-desktop`, whose first argument is a folder to open; a
Windows package is the exception (below).

Chromium runs with its sandbox (`ui/web_engine.rs`, `sandbox`; `COSMO_WEB_NO_SANDBOX=1` turns it
off to tell a sandbox problem apart). `bash packaging/web-selftest` checks it for real, as CI
does on every platform: the app starts Chromium with no window, a page runs and paints, and the
page's process must be found in the sandbox (`ui/web_selftest.rs`).

- macOS: a program built in `target/` lays out `target/<profile>/Cosmo Dev.app`: the framework (a
  copy, an APFS clone: the sandbox lets the helpers read only inside the bundle) and the five
  `Cosmo Helper*.app` bundles, and starts itself from it. Each helper enters the sandbox from the
  framework's `libcef_sandbox.dylib` before it loads anything. GPUI's application class gets the
  methods Chromium asks of `NSApp` (`isHandlingSendEvent`, …) when Chromium starts. Debug builds
  use a mock keychain, so Chromium never asks for the login keychain.
- Windows: Chromium's sandbox lives in CEF's bootstrap program, which loads the app from a library
  of the same name and runs Chromium's processes as itself. So a package's `cosmo-desktop.exe` is
  that program (with Cosmo's icon and version information) and the app is `cosmo-desktop.dll`
  beside it: cosmo-app's library built with `cargo rustc -p cosmo-app --lib --crate-type cdylib`,
  entered at `RunWinMain` (`src/lib.rs`; `packaging/windows/program`). The library loads in the
  sandboxed processes too, where the window system is locked off, so everything that reaches it
  (user32, gdi32, Direct3D…) is delay-loaded (`build.rs`), and `cosmo-win-program imports --check`
  refuses a library that loads one as it starts. A build run from `target/` (`cargo run`) is a
  plain program with `cosmo-web-helper` and no sandbox. `libcef.dll` is delay-loaded; the build
  copies CEF's runtime next to the programs in `target/<profile>/`.
- Linux: Chromium's namespace sandbox, where the system lets programs make user namespaces;
  where it does not (Ubuntu 23.10 and later allow them only to programs an AppArmor rule names) or
  as root, Chromium runs without it and the app says so in its log.
- Linux: on X11 the views are child windows, as on macOS and Windows. Native Wayland has no child
  windows (cef issue 2804): there Chromium draws off-screen and GPUI paints each frame it gives,
  passing the pointer, keys and typed text back (`ui/web_osr.rs`). `COSMO_WEB_OSR=1` draws
  off-screen on any platform, to try that path; `COSMO_X11=1` runs the app through XWayland
  instead.

Without Chromium beside the program (a test run, a copy without it) web views say they are not
available and the rest of the app works.

**Linux** needs GPUI's system libraries (X11 and Wayland are both built in) and D-Bus for the
keyring (API keys go to the Secret Service, so they survive a logout), e.g. on Debian / Ubuntu:
`pkg-config libxcb1-dev libx11-xcb-dev libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev
libvulkan-dev libfontconfig-dev libfreetype-dev libdbus-1-dev`, plus Zig 0.16.

**macOS** needs the Xcode Command Line Tools and Zig 0.16; GPUI compiles its Metal shaders at run
time, so no full Xcode is needed. An Apple Silicon Mac also builds for Intel:
`rustup target add x86_64-apple-darwin`, then `cargo build --release --target x86_64-apple-darwin`.

**CI** (`.github/workflows/ci.yml` at the repository root): on every push to `main`
and every pull request, Windows, macOS and Linux each fetch Chromium (`packaging/cef/fetch`), build the workspace with all targets, run
clippy with `-D warnings` and the tests; a licence job checks every crate's licence against
`about.toml` with cargo-about. Rust 1.100.1 and Zig 0.16.0 are pinned there, and `target/` is
cached with the Zig version in the key (only `main` pushes save caches).

**Panics.** The release profile keeps symbols and line tables (`debug = "line-tables-only"`,
`strip = "none"`), so `RUST_BACKTRACE=1` prints function names with file:line in local builds.
Packages leave the line tables out (the Windows `.pdb` alone is 150 MB) and publish them as
`cosmo-<target>-symbols.tar.gz` next to the installers, for symbolicating crash reports; the macOS
and Linux programs keep their symbol tables.

**Build speed**: dependencies build with `opt-level = 2`
even in dev, so GPUI is compiled once and then served from `target/`; the app stays one crate;
libghostty-vt is rebuilt only when `vendor/ghostty` (`src`, `pkg`, `build.zig`, `build.zig.zon`,
`include`) or `ZIG` changes; the release profile is Cargo's default (no LTO, parallel codegen
units), so a release rebuild after an app change takes about 18 s instead of 100 s with
thin LTO and one codegen unit. Use one shared `target/` for every build and test run (a second
`--target-dir` rebuilds GPUI and Ghostty from scratch), and don't keep `cosmo-desktop.exe` from
`target/` running while building, or the link step waits for it. CI follows the settings:
`CARGO_PROFILE_DEV_DEBUG=1`, `CARGO_PROFILE_TEST_DEBUG=1`, `CARGO_INCREMENTAL=0`, and the whole
`target/` cached with the Zig version in the cache key (the build script can't tell when Zig
changes).

## Releases

Push a tag `v<version>` that matches `version` in `Cargo.toml`;
`.github/workflows/release.yml` does the rest (running it by hand from the Actions tab builds and
packs without publishing). Each platform runs `packaging/package <rust-target>` on its own runner
— Windows x64, macOS arm64 and x64 (both on Apple Silicon), Linux x86-64 and ARM64 on Ubuntu 22.04
(the oldest glibc the packages then need) — and one job publishes the files to a GitHub release,
which goes public only once every file is uploaded.

`packaging/package` builds the app, then the CLI on its own (so it
links no Ghostty), renders the notices, signs what the environment has secrets for, makes the installers with
[cargo-packager](https://github.com/crabnebula-dev/cargo-packager) 0.11.8 from
`packaging/packager.toml` (formats: NSIS, DMG, AppImage, .deb), and writes `dist/`:
the installers, `cosmo-<target>.tar.gz` (the bare app, for in-app updates) and
`cosmo-<target>-symbols.tar.gz`. `bash packaging/package --dry-run [<rust-target>]` checks the
tools and inputs and prints what it would make, without building. It runs locally too: `bash packaging/package` after
`cargo install --locked cargo-packager@0.11.8` and `cargo install --locked cargo-about@0.9.3 --features cli`
(on Windows from Git Bash).

**Licences.** `LICENSE` (Apache 2.0), `THIRD_PARTY_NOTICES.md` (Ghostty and what its VT library
bundles, fonts, icons, with full licence texts) and
`THIRD_PARTY_CRATES.txt` (every Rust crate, generated by cargo-about from `about.toml` and
`packaging/about.hbs`) ship in every package; the script checks they are there.

**Updates.** Every release carries `latest.json`, the update manifest (schema 2, written by
`packaging/release-manifest.py`):

```json
{ "schema": 2, "version": "0.2.0", "published": "2026-12-09T10:00:00Z", "notes": "<the release notes>",
  "downloads": [
    { "platform": "windows-x86_64", "kind": "archive", "file": "cosmo-windows-x86_64.tar.gz",
      "url": "https://github.com/<owner>/<repo>/releases/download/v0.2.0/cosmo-windows-x86_64.tar.gz",
      "sha256": "…", "size": 12345678 },
    { "platform": "linux-x86_64", "kind": "appimage", … }, { "platform": "linux-x86_64", "kind": "deb", … },
    { "platform": "macos-aarch64", "kind": "dmg", … } ] }
```

A platform is `<windows|macos|linux>-<std::env::consts::ARCH>`; `kind` is `archive` (the bare app) or
the installer (`dmg`, `appimage`, `deb`). The NSIS setup is a release file but never listed: the app
updates an NSIS install from the archive, and 0.1.0/0.1.1 (which would run the setup unattended
after quitting, and fail) find no setup and open the release page. An app refuses a manifest of
another schema. The
newest manifest is always at
`https://github.com/<owner>/<repo>/releases/latest/download/latest.json`. `SHA256SUMS` lists every
file of the release. The release job drafts the release first and puts its generated notes in
`notes`; a tag with a prerelease part (`v0.3.0-rc.1`) is published as a GitHub prerelease, never
"latest".

The app updates itself from these (`crates/cosmo-core/src/update.rs`, `crates/cosmo-app/src/updater.rs`;
Updater with the settings). Settings → General → Updates: **Off** (only "Check now"),
**Check** (default: checks a little after start and every hour, says when a version is out,
downloads when asked) or **Automatic** (also downloads it and installs it when Cosmo quits);
the **Stable** or **Preview** channel (preview lists the releases through GitHub's API and takes the
newest, prerelease or not, never an older version); and the **update delay** (none, 1, 3, 7, 14
or 30 days after the manifest's `published` time, with "Skip delay once"). A download is checked against its
`sha256` before anything uses it and unpacked (in process) beside the install as `<install>.new`; a
`Cosmo.app` must also pass `codesign --verify --deep --strict`. Once one is ready the status bar shows
**Restart to update**. The app puts it in place itself as it quits (`update::apply`), with renames only,
each undone if a later one fails, so the install is always one whole version: on Windows (the NSIS
install or a `cosmo/` folder) each new file replaces the install's, a file in the way renamed aside
first (`<name>.<n>.replaced`, removed at a later start: Windows renames a running program, such as an
agent's `cosmo` command, but does not overwrite it), the app's program last; the uninstaller stays and
Installed Apps shows the new version. On macOS and Linux the install becomes `<install>.old` (removed
at the next start) and the new copy takes its name; an AppImage is replaced in one rename. A `.deb`,
a copy the user can't write beside, or a `Cosmo.app` run from the disk image or a translocated folder
is never touched (Cosmo only says a version is out and opens the release page). "Restart to update"
then starts the new program directly (`update::relaunch`, no shell or script), which waits until the
old one has exited (it holds `<config>/updates/relaunch.lock` until then). Agents and terminals keep
running through it: the background core runs from its own copy of the program
(`<config>/ptyd/bin/cosmo-core-<size>-<mtime>.exe` on Windows, one per build, old copies removed once no
core runs from them), so it never holds the install, and the new version attaches to it when the
protocol matches. If the update does not go in, the old version stays whole, the reason goes to
`<config>/updates/apply-error.txt`, and the next start sees it still runs the old version (`applying.json`
names the one it was updating to), logs it, shows a toast and says so in Settings → General →
Updates, and offers the staged update again. After an update its notes show once (What's new, also in
the palette and the Help menu). Only builds from `packaging/package` (`COSMO_RELEASE=1`) check;
`COSMO_NO_UPDATE=1` turns updates off; `COSMO_RELEASES_URL` (and `COSMO_RELEASES_API`) point a build
at a test server. The repository is the one the release workflow ran in (`GITHUB_REPOSITORY` at build
time; `COSMO_RELEASES_REPO` overrides it; `update::DEFAULT_REPO` otherwise). CI's platform tests also
update a scratch install from the newest published release for real (the ignored test
`update::tests::a_real_release_stages_and_goes_in`; `COSMO_UPDATE_TEST_ARCHIVE=<tarball>` runs it
on a local one).

**Adding files to a release by hand.** `release.yml` builds every platform, macOS included. Should
a runner be unavailable, that platform's files can be built locally with `bash packaging/package`
and added to the published release with `bash packaging/release-add <tag>` (from `dist/`;
`--dry-run` shows the result first): it uploads them and brings `latest.json`
(`release-manifest.py --merge`) and `SHA256SUMS` up to date, so the updater offers them too.

**Signing** is off for now: the Windows files ship unsigned, `Cosmo.app` is signed ad hoc (Apple
Silicon needs that much to run it) and the DMG is not notarized. `packaging/package` signs whatever
it finds secrets for in its environment, so to turn it on, uncomment the secrets in
`.github/workflows/release.yml` ("Build and pack") and add them (repository Settings → Secrets and
variables → Actions):

| Secret | Use |
| --- | --- |
| `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` | base64 of a code-signing `.pfx` and its password; signs both programs and the installer with signtool (`packaging/windows/sign.ps1`; optional `WINDOWS_TIMESTAMP_URL`). |
| `APPLE_CERTIFICATE_P12`, `APPLE_CERTIFICATE_PASSWORD` | base64 of a "Developer ID Application" `.p12` and its password; signs `Cosmo.app` (hardened runtime, `packaging/macos/entitlements.plist`) and the DMG. |
| `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | an App Store Connect API key (the `.p8` file's text) to notarize and staple the DMG… |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | …or an Apple ID with an app-specific password instead. |

## Code map

| Crate | Role |
| --- | --- |
| `crates/ghostty-sys` | Bindings to libghostty-vt, built from `vendor/ghostty` with Zig. |
| `crates/cosmo-core` | Domain and services, no UI: store, memory, tasks, inbox, crews, manifest, skills, plugins, providers, message bus, orchestrator, terminals (`term.rs` PTY, `vt.rs` Ghostty wrapper), git/gh, diagrams, i18n. |
| `crates/cosmo-cli` | The `cosmo` command agents use. |
| `crates/cosmo-app` | GPUI desktop app: `shell/` window frame and sidebar, `places/` the main places (agents, terminal, tabs, git, project…), `overlays/` dialogs and settings, `agents/` chat, changes and code views, `editor/` file tools and viewers, `ui/` design-system pieces (`ui/terminal.rs` is the terminal element), `pages/` design-flow pages. |
| `cosmo-plugins` | Cosmo's own plugins and skills: the [cosmo-plugins](https://github.com/cosmoloom-ai/cosmo-plugins) submodule, bundled at build time by `crates/cosmo-core/build.rs` and updatable from the app (`plugin_catalog.rs`). |
| `vendor/ghostty` | Ghostty, as a submodule (libghostty-vt is built from it). |

To add a language: add `<code>.json` to both `crates/cosmo-core/locales/` and
`crates/cosmo-app/locales/`, and a line in `cosmo_core::i18n::LOCALES` and in the app's
`i18n::LOCALES`. Every key of `en.json` must exist in the new file (the i18n tests check it).
