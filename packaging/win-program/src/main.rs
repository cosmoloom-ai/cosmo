//! `cosmo-win-program`: a Windows package's program (packaging/package).
//!
//! Chromium's sandbox on Windows lives in CEF's bootstrap program: the
//! package's `cosmo-desktop.exe` is that program, which loads the app from
//! `cosmo-desktop.dll` (cosmo-app's library, `RunWinMain`) in the app's
//! process and in each of Chromium's.
//!
//!     cosmo-win-program make <bootstrap.exe> <out.exe> <icon.ico> <version>
//!     cosmo-win-program imports <file.dll|file.exe> [--check]
//!
//! `make` copies the bootstrap program to `out.exe` with Cosmo's icon (group
//! 1, the one GPUI gives the window and the taskbar) and version
//! information in place of CEF's (Windows only: it uses Windows' resource
//! functions). `imports` lists the libraries a program loads as it starts
//! and those it loads when first called (`/DELAYLOAD`); with `--check` it
//! fails when one of the first kind is not on the list a sandboxed process
//! can load: the library is loaded in Chromium's page processes too, where
//! the window system (user32, gdi32 and what loads them) is locked off.

use std::path::Path;
use std::process::ExitCode;

const USAGE: &str = "usage:
  cosmo-win-program make <bootstrap.exe> <out.exe> <icon.ico> <version>
  cosmo-win-program imports <file> [--check]";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let r = match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["make", bootstrap, out, icon, version] => make(Path::new(bootstrap), Path::new(out), Path::new(icon), version),
        ["imports", file] => imports(Path::new(file), false),
        ["imports", file, "--check"] => imports(Path::new(file), true),
        _ => Err(USAGE.to_string()),
    };
    match r {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("cosmo-win-program: {e}");
            ExitCode::FAILURE
        }
    }
}

/// Libraries a sandboxed process may load as the program starts: the
/// kernel's, the C and C++ runtimes' (which need nothing more) and API sets
/// of the core, but not the Windows Runtime's (they load COM).
fn may_load_at_start(dll: &str) -> bool {
    let d = dll.to_ascii_lowercase();
    ["kernel32.dll", "ntdll.dll", "kernelbase.dll", "vcruntime140.dll", "vcruntime140_1.dll", "ucrtbase.dll", "bcryptprimitives.dll"].contains(&d.as_str())
        || d.starts_with("msvcp140")
        || d.starts_with("api-ms-win-crt-")
        || (d.starts_with("api-ms-win-core-") && !d.starts_with("api-ms-win-core-winrt-"))
}

fn imports(file: &Path, check: bool) -> Result<(), String> {
    let bytes = std::fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    let pe = pe::Imports::of(&bytes).map_err(|e| format!("{}: {e}", file.display()))?;
    println!("{}", file.display());
    println!("  loaded at start:");
    for d in &pe.at_start {
        println!("    {d}{}", if may_load_at_start(d) { "" } else { "   <- not in a sandboxed process" });
    }
    println!("  loaded when first called (delay-loaded):");
    for d in &pe.delayed {
        println!("    {d}");
    }
    let bad: Vec<&str> = pe.at_start.iter().map(String::as_str).filter(|d| !may_load_at_start(d)).collect();
    if check && !bad.is_empty() {
        return Err(format!("{} loads {} as it starts; add them to the /DELAYLOAD list (crates/cosmo-app/build.rs)", file.display(), bad.join(", ")));
    }
    Ok(())
}

#[cfg(not(windows))]
fn make(_: &Path, _: &Path, _: &Path, _: &str) -> Result<(), String> {
    Err("make runs on Windows only (it uses Windows' resource functions)".into())
}

#[cfg(windows)]
fn make(bootstrap: &Path, out: &Path, icon: &Path, version: &str) -> Result<(), String> {
    let ico = std::fs::read(icon).map_err(|e| format!("{}: {e}", icon.display()))?;
    let icons = ico::parse(&ico).map_err(|e| format!("{}: {e}", icon.display()))?;
    let mut exe = std::fs::read(bootstrap).map_err(|e| format!("{}: {e}", bootstrap.display()))?;
    // A signature would no longer match once the resources change (the
    // package signs its programs afterwards, packaging/package).
    if pe::strip_signature(&mut exe).map_err(|e| format!("{}: {e}", bootstrap.display()))? {
        println!("{}: its signature was taken off (the package signs it again)", bootstrap.display());
    }
    std::fs::write(out, &exe).map_err(|e| format!("{}: {e}", out.display()))?;
    resources::replace(out, &icons, &version::resource(version)?)?;
    println!("{} made from {}: Cosmo's icon and version {version}", out.display(), bootstrap.display());
    Ok(())
}

/// The parts of a PE file read here: its imports, its signature.
mod pe {
    /// The libraries a program imports from.
    pub struct Imports {
        pub at_start: Vec<String>,
        pub delayed: Vec<String>,
    }

    struct Layout<'a> {
        b: &'a [u8],
        /// Where the optional header's data directories start, and how many.
        dirs: usize,
        ndirs: usize,
        image_base: u64,
        /// (virtual address, virtual size, file offset, file size)
        sections: Vec<(u32, u32, u32, u32)>,
    }

    fn u16_at(b: &[u8], at: usize) -> Result<u16, String> {
        b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]])).ok_or_else(|| "truncated".to_string())
    }

    fn u32_at(b: &[u8], at: usize) -> Result<u32, String> {
        b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]])).ok_or_else(|| "truncated".to_string())
    }

    fn u64_at(b: &[u8], at: usize) -> Result<u64, String> {
        Ok(u64::from(u32_at(b, at)?) | (u64::from(u32_at(b, at + 4)?) << 32))
    }

    impl<'a> Layout<'a> {
        fn of(b: &'a [u8]) -> Result<Self, String> {
            if b.get(..2) != Some(b"MZ") {
                return Err("not a PE file (no MZ)".into());
            }
            let pe = u32_at(b, 0x3c)? as usize;
            if b.get(pe..pe + 4) != Some(b"PE\0\0") {
                return Err("not a PE file (no PE signature)".into());
            }
            let coff = pe + 4;
            let nsections = u16_at(b, coff + 2)? as usize;
            let opt_size = u16_at(b, coff + 16)? as usize;
            let opt = coff + 20;
            let (dirs, ndirs, image_base) = match u16_at(b, opt)? {
                0x20b => (opt + 112, u32_at(b, opt + 108)? as usize, u64_at(b, opt + 24)?),
                0x10b => (opt + 96, u32_at(b, opt + 92)? as usize, u64::from(u32_at(b, opt + 28)?)),
                m => return Err(format!("unknown optional header 0x{m:x}")),
            };
            let mut sections = Vec::new();
            for i in 0..nsections {
                let s = opt + opt_size + i * 40;
                sections.push((u32_at(b, s + 12)?, u32_at(b, s + 8)?, u32_at(b, s + 20)?, u32_at(b, s + 16)?));
            }
            Ok(Self { b, dirs, ndirs, image_base, sections })
        }

        /// Data directory `i`: (address, size); (0, 0) when missing.
        fn dir(&self, i: usize) -> Result<(u32, u32), String> {
            if i >= self.ndirs {
                return Ok((0, 0));
            }
            Ok((u32_at(self.b, self.dirs + i * 8)?, u32_at(self.b, self.dirs + i * 8 + 4)?))
        }

        fn offset(&self, rva: u32) -> Result<usize, String> {
            self.sections
                .iter()
                .find(|(va, vsize, _, fsize)| rva >= *va && rva < va + (*vsize).max(*fsize))
                .map(|(va, _, off, _)| (rva - va + off) as usize)
                .ok_or_else(|| format!("address 0x{rva:x} is in no section"))
        }

        fn name(&self, rva: u32) -> Result<String, String> {
            let at = self.offset(rva)?;
            let end = self.b.get(at..).and_then(|s| s.iter().position(|&c| c == 0)).ok_or("unterminated name")?;
            Ok(String::from_utf8_lossy(&self.b[at..at + end]).into_owned())
        }
    }

    impl Imports {
        pub fn of(b: &[u8]) -> Result<Self, String> {
            let l = Layout::of(b)?;
            let mut at_start = Vec::new();
            let (rva, _) = l.dir(1)?;
            if rva != 0 {
                let mut at = l.offset(rva)?;
                loop {
                    let (lookup, name) = (u32_at(b, at)?, u32_at(b, at + 12)?);
                    if lookup == 0 && name == 0 {
                        break;
                    }
                    at_start.push(l.name(name)?);
                    at += 20;
                }
            }
            let mut delayed = Vec::new();
            let (rva, _) = l.dir(13)?;
            if rva != 0 {
                let mut at = l.offset(rva)?;
                loop {
                    let (attributes, name) = (u32_at(b, at)?, u32_at(b, at + 4)?);
                    if name == 0 {
                        break;
                    }
                    // Old descriptors hold addresses, not RVAs.
                    let name = if attributes & 1 == 1 { name } else { u64::from(name).wrapping_sub(l.image_base) as u32 };
                    delayed.push(l.name(name)?);
                    at += 32;
                }
            }
            Ok(Self { at_start, delayed })
        }
    }

    /// Take a file's Authenticode signature off (it is at the file's end,
    /// data directory 4 holds its file offset). Whether there was one.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn strip_signature(b: &mut Vec<u8>) -> Result<bool, String> {
        let l = Layout::of(b)?;
        let (offset, size) = l.dir(4)?;
        if offset == 0 || size == 0 {
            return Ok(false);
        }
        let entry = l.dirs + 4 * 8;
        let (offset, size) = (offset as usize, size as usize);
        if offset + size != b.len() {
            return Err("the signature is not at the file's end".into());
        }
        b.truncate(offset);
        b[entry..entry + 8].fill(0);
        Ok(true)
    }

    #[cfg(test)]
    mod tests {
        /// A minimal PE32+ file: one section holding an import directory
        /// for `kernel32.dll` and a delay-load one for `user32.dll`.
        fn sample() -> Vec<u8> {
            let mut b = vec![0u8; 0x400];
            b[..2].copy_from_slice(b"MZ");
            b[0x3c..0x40].copy_from_slice(&0x80u32.to_le_bytes());
            b[0x80..0x84].copy_from_slice(b"PE\0\0");
            let coff = 0x84;
            b[coff + 2..coff + 4].copy_from_slice(&1u16.to_le_bytes());
            b[coff + 16..coff + 18].copy_from_slice(&240u16.to_le_bytes());
            let opt = coff + 20;
            b[opt..opt + 2].copy_from_slice(&0x20bu16.to_le_bytes());
            b[opt + 24..opt + 32].copy_from_slice(&0x1_4000_0000u64.to_le_bytes());
            b[opt + 108..opt + 112].copy_from_slice(&16u32.to_le_bytes());
            let dirs = opt + 112;
            // Imports at 0x1000 (file 0x200), delay imports at 0x1040.
            b[dirs + 8..dirs + 12].copy_from_slice(&0x1000u32.to_le_bytes());
            b[dirs + 13 * 8..dirs + 13 * 8 + 4].copy_from_slice(&0x1040u32.to_le_bytes());
            let sec = opt + 240;
            b[sec + 8..sec + 12].copy_from_slice(&0x200u32.to_le_bytes());
            b[sec + 12..sec + 16].copy_from_slice(&0x1000u32.to_le_bytes());
            b[sec + 16..sec + 20].copy_from_slice(&0x200u32.to_le_bytes());
            b[sec + 20..sec + 24].copy_from_slice(&0x200u32.to_le_bytes());
            // Import descriptor: lookup table 1, name at 0x1100.
            b[0x200..0x204].copy_from_slice(&1u32.to_le_bytes());
            b[0x20c..0x210].copy_from_slice(&0x1100u32.to_le_bytes());
            // Delay descriptor: RVA based, name at 0x1110.
            b[0x240..0x244].copy_from_slice(&1u32.to_le_bytes());
            b[0x244..0x248].copy_from_slice(&0x1110u32.to_le_bytes());
            b[0x300..0x30c].copy_from_slice(b"kernel32.dll");
            b[0x310..0x31a].copy_from_slice(b"user32.dll");
            b
        }

        #[test]
        fn imports_are_read_from_both_directories() {
            let i = super::Imports::of(&sample()).unwrap();
            assert_eq!(i.at_start, ["kernel32.dll"]);
            assert_eq!(i.delayed, ["user32.dll"]);
        }

        #[test]
        fn a_signature_at_the_end_comes_off() {
            let mut b = sample();
            assert!(!super::strip_signature(&mut b).unwrap());
            let dirs = 0x84 + 20 + 112;
            let len = b.len() as u32;
            b[dirs + 32..dirs + 36].copy_from_slice(&len.to_le_bytes());
            b[dirs + 36..dirs + 40].copy_from_slice(&16u32.to_le_bytes());
            b.extend([7u8; 16]);
            assert!(super::strip_signature(&mut b).unwrap());
            assert_eq!(b.len(), len as usize);
            assert_eq!(&b[dirs + 32..dirs + 40], &[0u8; 8]);
            assert_eq!(super::Imports::of(&b).unwrap().at_start, ["kernel32.dll"]);
        }

        #[test]
        fn sandboxed_processes_may_load_the_kernel_and_the_runtimes_only() {
            for ok in ["KERNEL32.dll", "ntdll.dll", "api-ms-win-crt-runtime-l1-1-0.dll", "VCRUNTIME140.dll", "MSVCP140.dll", "api-ms-win-core-synch-l1-2-0.dll"] {
                assert!(crate::may_load_at_start(ok), "{ok}");
            }
            for no in ["USER32.dll", "gdi32.dll", "d3d11.dll", "ole32.dll", "libcef.dll", "api-ms-win-core-winrt-l1-1-0.dll"] {
                assert!(!crate::may_load_at_start(no), "{no}");
            }
        }
    }
}

/// An `.ico` file's images.
#[cfg(any(windows, test))]
mod ico {
    pub struct Image {
        /// The directory entry's first 12 bytes (size, colours, planes,
        /// bits), as a group icon's entry repeats them.
        pub entry: [u8; 12],
        pub data: Vec<u8>,
    }

    pub fn parse(b: &[u8]) -> Result<Vec<Image>, String> {
        let u16_at = |at: usize| b.get(at..at + 2).map(|s| u16::from_le_bytes([s[0], s[1]])).ok_or("truncated");
        let u32_at = |at: usize| b.get(at..at + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]])).ok_or("truncated");
        if u16_at(0)? != 0 || u16_at(2)? != 1 {
            return Err("not an icon file".into());
        }
        let count = u16_at(4)? as usize;
        let mut images = Vec::new();
        for i in 0..count {
            let e = 6 + i * 16;
            let mut entry = [0u8; 12];
            entry.copy_from_slice(b.get(e..e + 12).ok_or("truncated")?);
            let (size, offset) = (u32_at(e + 8)? as usize, u32_at(e + 12)? as usize);
            let data = b.get(offset..offset + size).ok_or("an image is outside the file")?.to_vec();
            images.push(Image { entry, data });
        }
        if images.is_empty() {
            return Err("no images".into());
        }
        Ok(images)
    }

    /// The group icon resource for `images`, numbered from `first_id`.
    pub fn group(images: &[Image], first_id: u16) -> Vec<u8> {
        let mut g = Vec::new();
        g.extend(0u16.to_le_bytes());
        g.extend(1u16.to_le_bytes());
        g.extend((images.len() as u16).to_le_bytes());
        for (i, img) in images.iter().enumerate() {
            g.extend(img.entry);
            g.extend((first_id + i as u16).to_le_bytes());
        }
        g
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_app_icon_reads_and_groups() {
            let ico = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../../crates/cosmo-app/assets/icon/cosmo.ico")).unwrap();
            let images = super::parse(&ico).unwrap();
            assert!(images.iter().all(|i| !i.data.is_empty()));
            let g = super::group(&images, 100);
            assert_eq!(g.len(), 6 + 14 * images.len());
            assert_eq!(u16::from_le_bytes([g[4], g[5]]) as usize, images.len());
            assert_eq!(u16::from_le_bytes([g[6 + 12], g[6 + 13]]), 100);
        }
    }
}

/// A version information resource (`VS_VERSIONINFO`).
#[cfg(any(windows, test))]
mod version {
    enum Value<'a> {
        None,
        Text(&'a str),
        Bytes(Vec<u8>),
    }

    fn pad(b: &mut Vec<u8>) {
        while !b.len().is_multiple_of(4) {
            b.push(0);
        }
    }

    fn wide(b: &mut Vec<u8>, s: &str) {
        for u in s.encode_utf16().chain([0]) {
            b.extend(u.to_le_bytes());
        }
    }

    /// One node: length, value length, type, key, value, children (each
    /// on a 4-byte boundary).
    fn node(key: &str, value: Value, children: &[Vec<u8>]) -> Vec<u8> {
        let mut b = vec![0u8; 6];
        wide(&mut b, key);
        pad(&mut b);
        let (len, kind) = match value {
            Value::None => (0, 1),
            Value::Text(s) => {
                wide(&mut b, s);
                (s.encode_utf16().count() + 1, 1)
            }
            Value::Bytes(v) => {
                b.extend(&v);
                (v.len(), 0)
            }
        };
        for c in children {
            pad(&mut b);
            b.extend(c);
        }
        let total = b.len() as u16;
        b[0..2].copy_from_slice(&total.to_le_bytes());
        b[2..4].copy_from_slice(&(len as u16).to_le_bytes());
        b[4..6].copy_from_slice(&(kind as u16).to_le_bytes());
        b
    }

    /// Cosmo's version information, for `version` (`x.y.z`).
    pub fn resource(version: &str) -> Result<Vec<u8>, String> {
        let bad = || format!("version {version:?} is not x.y.z");
        let parts: Vec<u16> = version.split(['.', '-', '+']).take(3).map(|p| p.parse().map_err(|_| bad())).collect::<Result<_, _>>()?;
        let [major, minor, patch] = parts[..] else { return Err(bad()) };
        let ms = (u32::from(major) << 16) | u32::from(minor);
        let ls = u32::from(patch) << 16;
        let mut fixed = Vec::new();
        // Signature, structure version, file and product versions, flag
        // mask, flags, OS (Windows NT), type (application), subtype, date.
        for v in [0xFEEF_04BDu32, 0x0001_0000, ms, ls, ms, ls, 0x3F, 0, 0x0004_0004, 1, 0, 0, 0] {
            fixed.extend(v.to_le_bytes());
        }
        let text = |k: &str, v: &str| node(k, Value::Text(v), &[]);
        let strings = node(
            "040904B0",
            Value::None,
            &[
                text("CompanyName", "Cosmo"),
                text("FileDescription", "Cosmo"),
                text("FileVersion", version),
                text("InternalName", "cosmo-desktop"),
                text("OriginalFilename", "cosmo-desktop.exe"),
                text("ProductName", "Cosmo"),
                text("ProductVersion", version),
            ],
        );
        let mut translation = Vec::new();
        translation.extend(0x0409u16.to_le_bytes());
        translation.extend(0x04B0u16.to_le_bytes());
        let vars = node("VarFileInfo", Value::None, &[node("Translation", Value::Bytes(translation), &[])]);
        Ok(node("VS_VERSION_INFO", Value::Bytes(fixed), &[node("StringFileInfo", Value::None, &[strings]), vars]))
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_version_resource_is_laid_out_as_windows_reads_it() {
            let r = super::resource("0.1.9").unwrap();
            assert_eq!(u16::from_le_bytes([r[0], r[1]]) as usize, r.len());
            assert_eq!(u16::from_le_bytes([r[2], r[3]]), 52, "the fixed part");
            // Key "VS_VERSION_INFO" (16 wide chars with its NUL) after 6
            // bytes is 38, padded to 40: the fixed part's signature.
            assert_eq!(&r[40..44], &0xFEEF_04BDu32.to_le_bytes());
            assert_eq!(&r[48..52], &1u32.to_le_bytes(), "0.1 is the high half");
            assert_eq!(&r[52..56], &(9u32 << 16).to_le_bytes(), "9.0 the low one");
            assert!(super::resource("1.x.2").is_err());
        }
    }
}

/// The program's icon and version information replaced, with Windows'
/// resource update functions.
#[cfg(windows)]
mod resources {
    use windows_sys::Win32::Foundation::{FreeLibrary, HMODULE};
    use windows_sys::Win32::System::LibraryLoader::{BeginUpdateResourceW, EndUpdateResourceW, EnumResourceLanguagesW, EnumResourceNamesW, LOAD_LIBRARY_AS_DATAFILE, LOAD_LIBRARY_AS_IMAGE_RESOURCE, LoadLibraryExW, UpdateResourceW};

    const RT_ICON: u16 = 3;
    const RT_GROUP_ICON: u16 = 14;
    const RT_VERSION: u16 = 16;
    /// English (US), as the version information's translation says.
    const LANG: u16 = 0x0409;
    /// The icon images' first number (the group is 1).
    const FIRST_IMAGE: u16 = 100;

    /// A resource's name: a number or a string (NUL-terminated).
    #[derive(Clone)]
    enum Name {
        Id(u16),
        Text(Vec<u16>),
    }

    impl Name {
        fn ptr(&self) -> *const u16 {
            match self {
                Name::Id(id) => *id as usize as *const u16,
                Name::Text(t) => t.as_ptr(),
            }
        }
    }

    fn wide(s: &std::path::Path) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        s.as_os_str().encode_wide().chain([0]).collect()
    }

    /// Every (type, name, language) of the given types in `file`.
    fn existing(file: &std::path::Path, types: &[u16]) -> Result<Vec<(u16, Name, u16)>, String> {
        unsafe extern "system" fn each_name(module: HMODULE, kind: *const u16, name: *const u16, found: isize) -> i32 {
            // SAFETY: `found` is the list passed below; `name` is a number
            // or a NUL-terminated string, valid during the call.
            unsafe {
                let n = if (name as usize) >> 16 == 0 {
                    Name::Id(name as usize as u16)
                } else {
                    let len = (0..).take_while(|&i| *name.add(i) != 0).count();
                    Name::Text(std::slice::from_raw_parts(name, len + 1).to_vec())
                };
                let mut langs: Vec<u16> = Vec::new();
                EnumResourceLanguagesW(module, kind, n.ptr(), Some(each_language), &mut langs as *mut Vec<u16> as isize);
                let found = &mut *(found as *mut Vec<(u16, Name, u16)>);
                for l in langs {
                    found.push((kind as usize as u16, n.clone(), l));
                }
            }
            1
        }
        unsafe extern "system" fn each_language(_: HMODULE, _: *const u16, _: *const u16, lang: u16, langs: isize) -> i32 {
            // SAFETY: `langs` is the list passed above.
            unsafe { (*(langs as *mut Vec<u16>)).push(lang) };
            1
        }
        let path = wide(file);
        let mut found: Vec<(u16, Name, u16)> = Vec::new();
        // SAFETY: the file is mapped as data only, enumerated, then freed.
        unsafe {
            let module = LoadLibraryExW(path.as_ptr(), std::ptr::null_mut(), LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
            if module.is_null() {
                return Err(format!("{}: cannot read its resources ({})", file.display(), std::io::Error::last_os_error()));
            }
            for &t in types {
                EnumResourceNamesW(module, t as usize as *const u16, Some(each_name), &mut found as *mut _ as isize);
            }
            FreeLibrary(module);
        }
        Ok(found)
    }

    /// Replace `file`'s icons and version information with `icons` (group
    /// 1) and `version`.
    pub fn replace(file: &std::path::Path, icons: &[super::ico::Image], version: &[u8]) -> Result<(), String> {
        let old = existing(file, &[RT_GROUP_ICON, RT_ICON, RT_VERSION])?;
        let group = super::ico::group(icons, FIRST_IMAGE);
        let path = wide(file);
        let fail = |what: &str| format!("{}: {what} ({})", file.display(), std::io::Error::last_os_error());
        // SAFETY: an update handle used and closed here; every buffer
        // outlives the calls that read it.
        unsafe {
            let h = BeginUpdateResourceW(path.as_ptr(), 0);
            if h.is_null() {
                return Err(fail("cannot update its resources"));
            }
            let id = |n: u16| n as usize as *const u16;
            let mut ok = true;
            for (kind, name, lang) in &old {
                ok &= UpdateResourceW(h, id(*kind), name.ptr(), *lang, std::ptr::null(), 0) != 0;
            }
            for (i, img) in icons.iter().enumerate() {
                ok &= UpdateResourceW(h, id(RT_ICON), id(FIRST_IMAGE + i as u16), LANG, img.data.as_ptr().cast(), img.data.len() as u32) != 0;
            }
            ok &= UpdateResourceW(h, id(RT_GROUP_ICON), id(1), LANG, group.as_ptr().cast(), group.len() as u32) != 0;
            ok &= UpdateResourceW(h, id(RT_VERSION), id(1), LANG, version.as_ptr().cast(), version.len() as u32) != 0;
            if !ok {
                let e = fail("cannot change its resources");
                EndUpdateResourceW(h, 1);
                return Err(e);
            }
            if EndUpdateResourceW(h, 0) == 0 {
                return Err(fail("cannot write its resources"));
            }
        }
        Ok(())
    }
}
