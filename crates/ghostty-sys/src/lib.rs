//! The C API of libghostty-vt, the terminal emulator core of Ghostty
//! (<https://ghostty.org>, MIT licence), as raw Rust items. Cosmo's safe
//! layer over it is `cosmo_core::vt`.
//!
//! `build/main.rs` compiles the library from the `vendor/ghostty`
//! submodule with Zig 0.16 and links it statically. The items below come
//! from bindgen run over `include/ghostty/vt.h`; the output is kept in
//! `src/bindings.rs` so building needs no libclang (regenerate with
//! `--features regenerate-bindings`). The header declares every enum as
//! `: int`, so the same file serves all 64-bit targets.

#![allow(non_camel_case_types, non_snake_case, non_upper_case_globals, dead_code, clippy::all)]

#[cfg(not(feature = "regenerate-bindings"))]
include!("bindings.rs");

#[cfg(feature = "regenerate-bindings")]
include!(concat!(env!("OUT_DIR"), "/bindings.rs"));

/// The build script's archive reader, tested here (build scripts have no
/// test harness of their own).
#[cfg(test)]
#[path = "../build/coff.rs"]
mod coff;
