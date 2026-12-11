//! `--features regenerate-bindings`: Rust bindings for `ghostty/vt.h`,
//! written to OUT_DIR (copy them over `src/bindings.rs` to check them in).

use std::path::Path;
use std::process::Command;

pub fn generate(zig: &super::toolchain::Zig, include: &Path, out: &Path) {
    let mut builder = bindgen::Builder::default().header(include.join("ghostty").join("vt.h").to_string_lossy()).clang_arg(format!("-I{}", include.display()));
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        // Apple's libclang brings its builtin headers; the C library comes
        // from the SDK (Zig's headers would clash with it).
        if let Ok(sdk) = Command::new("xcrun").arg("--show-sdk-path").output() {
            builder = builder.clang_arg(format!("-isysroot{}", String::from_utf8_lossy(&sdk.stdout).trim()));
        }
    } else if Command::new("clang").arg("--version").output().is_err() {
        // A bare libclang has no builtin headers (stddef.h…); Zig ships
        // them. With a clang installed, bindgen asks it for its own, which
        // match its libclang better than Zig's newer ones.
        if let Some(lib) = zig.lib_dir() {
            builder = builder.clang_arg(format!("-isystem{}", lib.join("include").display()));
        }
    }
    builder
        .allowlist_function("ghostty_.*")
        .allowlist_type("Ghostty.*")
        .allowlist_var("GHOSTTY_.*")
        .prepend_enum_name(false)
        .derive_default(true)
        .layout_tests(false)
        .generate()
        .expect("bindgen could not read ghostty/vt.h")
        .write_to_file(out)
        .expect("write the bindings");
}
