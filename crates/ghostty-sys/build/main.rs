//! Build script: compiles libghostty-vt from the `vendor/ghostty` submodule
//! with Zig and links its static library.
//!
//! Steps: find Zig ([`toolchain::locate`]), run Ghostty's own
//! `zig build -Demit-lib-vt` for the Cargo target, copy the static archive
//! alone into a link folder (so the shared library can never be chosen),
//! repair the archive for link.exe on MSVC ([`repair_msvc_archive`]) and,
//! with `--features regenerate-bindings`, run bindgen on `ghostty/vt.h`.

mod coff;
mod toolchain;

#[cfg(feature = "regenerate-bindings")]
mod bindgen_run;

use std::path::{Path, PathBuf};

fn env(key: &str) -> String {
    std::env::var(key).unwrap_or_default()
}

/// `vendor/ghostty` as a plain absolute path. Windows' canonical form
/// (`\\?\C:\…`) is cut back to `C:\…`: clang cannot resolve includes
/// against verbatim paths.
fn ghostty_source() -> PathBuf {
    let manifest = PathBuf::from(env("CARGO_MANIFEST_DIR"));
    let dir = manifest.join("..").join("..").join("vendor").join("ghostty");
    let dir = dir.canonicalize().unwrap_or_else(|_| panic!("{} is missing: run `git submodule update --init vendor/ghostty`", dir.display()));
    match dir.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
        Some(plain) => PathBuf::from(plain),
        None => dir,
    }
}

fn main() {
    let ghostty = ghostty_source();
    for watched in ["build.zig", "build.zig.zon", "src", "pkg", "include"] {
        println!("cargo:rerun-if-changed={}", ghostty.join(watched).display());
    }
    println!("cargo:rerun-if-env-changed=ZIG");

    let zig = toolchain::locate().unwrap_or_else(|e| panic!("{e}"));
    let target = toolchain::zig_target(&env("CARGO_CFG_TARGET_ARCH"), &env("CARGO_CFG_TARGET_OS"), &env("CARGO_CFG_TARGET_ENV")).unwrap_or_else(|e| panic!("{e}"));
    let msvc = env("CARGO_CFG_TARGET_ENV") == "msvc";
    let out = PathBuf::from(env("OUT_DIR"));
    let prefix = out.join("zig-out");

    let mut build = zig.command();
    build.current_dir(&ghostty).arg("build");
    // `emit-lib-vt` is Ghostty's switch for a library-only build. Its
    // xcframework default follows `xcodebuild` on PATH, which exists but
    // fails with only the Command Line Tools: never wanted here.
    build.args(["-Demit-lib-vt=true", "-Demit-xcframework=false", "-Doptimize=ReleaseFast"]);
    build.arg(format!("-Dtarget={target}"));
    build.arg("--prefix").arg(&prefix).arg("--cache-dir").arg(out.join("zig-cache"));
    if msvc {
        // Zig 0.16 ships Clang 21, and the MSVC STL of Visual Studio 2026
        // (14.52+) stops on anything below Clang 22 (STL1000) unless this is
        // defined; Clang's driver adds it to every compile from this variable.
        build.env("CCC_OVERRIDE_OPTIONS", "+-D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH");
    }
    let status = build.status().unwrap_or_else(|e| panic!("cannot start {}: {e}", zig.exe.display()));
    assert!(status.success(), "zig build (Zig {}) of libghostty-vt failed: {status}", zig.version);

    // Ghostty names the static library apart from the DLL's import library
    // on Windows (CMakeLists.txt: ghostty-vt-static.lib).
    let (built, linked) = if msvc { ("ghostty-vt-static.lib", "ghostty-vt.lib") } else { ("libghostty-vt.a", "libghostty-vt.a") };
    let link_dir = out.join("link");
    let _ = std::fs::remove_dir_all(&link_dir);
    std::fs::create_dir_all(&link_dir).expect("create the link folder");
    let archive = link_dir.join(linked);
    std::fs::copy(prefix.join("lib").join(built), &archive).unwrap_or_else(|e| panic!("{built} was not built: {e}"));
    if msvc {
        repair_msvc_archive(&zig, &archive);
    }
    println!("cargo:rustc-link-search=native={}", link_dir.display());
    println!("cargo:rustc-link-lib=static=ghostty-vt");

    #[cfg(feature = "regenerate-bindings")]
    bindgen_run::generate(&zig, &ghostty.join("include"), &out.join("bindings.rs"));
}

/// Keep link.exe from taking C runtime symbols out of the static library.
///
/// link.exe resolves a symbol from the first library on its command line
/// that defines it, and this archive comes before the C runtime. Ghostty
/// bundles Zig's compiler_rt into it (`bundle_compiler_rt`, which defines
/// the `mem*`/`str*` family and libm) and exports `_fltused` for MSVC from
/// its main object; any Rust object that uses floats asks for `_fltused`,
/// so a program that never calls Ghostty pulled all of it in, and every
/// program ran on compiler_rt's `memcpy`. So: `_fltused` becomes local to
/// its object (patched in place), the compiler_rt member goes, and the
/// symbol index is written anew from what is left. Rust's
/// `compiler_builtins` and the CRT provide what compiler_rt did.
fn repair_msvc_archive(zig: &toolchain::Zig, archive: &Path) {
    const FLTUSED: &[u8] = b"_fltused";
    let mut bytes = std::fs::read(archive).expect("read the static library");
    let patched = coff::make_local_in_archive(&mut bytes, FLTUSED).unwrap_or_else(|e| panic!("{}: {e}", archive.display()));
    if !patched.is_empty() {
        std::fs::write(archive, &bytes).expect("write the static library");
    }
    let runtime: Vec<String> = coff::members(&bytes).unwrap().into_iter().filter(|m| m.file_name().eq_ignore_ascii_case("compiler_rt.obj")).map(|m| m.name).collect();
    let ar = |args: &[&std::ffi::OsStr]| {
        let out = zig.command().args(args).output().unwrap_or_else(|e| panic!("cannot run zig {args:?}: {e}"));
        assert!(out.status.success(), "zig {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
    };
    for member in &runtime {
        ar(&["ar".as_ref(), "d".as_ref(), archive.as_os_str(), member.as_ref()]);
    }
    // The index still lists `_fltused` until it is rebuilt.
    ar(&["ranlib".as_ref(), archive.as_os_str()]);

    let bytes = std::fs::read(archive).expect("read the repaired library");
    let members = coff::members(&bytes).unwrap_or_else(|e| panic!("repaired {}: {e}", archive.display()));
    assert!(members.iter().all(|m| !m.file_name().eq_ignore_ascii_case("compiler_rt.obj")), "compiler_rt.obj is still in {}", archive.display());
    assert!(members.iter().all(|m| !coff::exports(&bytes[m.data.clone()], FLTUSED)), "_fltused is still exported from {}", archive.display());
    assert!(!coff::indexed_symbols(&bytes).iter().any(|s| s.as_bytes() == FLTUSED), "_fltused is still in the index of {}", archive.display());
}
