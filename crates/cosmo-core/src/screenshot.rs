//! `cosmo app shot`: a picture of the app's window as it looks now, for an
//! agent checking its work (`shot`). On Windows the window
//! draws itself into a bitmap (`PrintWindow` with full content, so a
//! covered window still comes out whole); other systems are not supported
//! yet. Saved as PNG.

use anyhow::{Result, bail};
use std::path::Path;

/// Save app `pid`'s main window to `out` (a `.png`); returns its size.
pub fn capture(pid: u32, out: &Path) -> Result<(u32, u32)> {
    if out.extension().is_none_or(|e| !e.eq_ignore_ascii_case("png")) {
        bail!("screenshot path must end in .png");
    }
    let (w, h, rgba) = imp::capture(pid)?;
    let bytes = png(w, h, &rgba);
    // A sibling temporary file: a failed write never leaves half a picture.
    let tmp = out.with_file_name(format!(".cosmo-shot-{}.png", std::process::id()));
    std::fs::write(&tmp, bytes)?;
    if let Err(e) = std::fs::rename(&tmp, out) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok((w, h))
}

/// An RGBA image as PNG (no filtering, zlib-compressed).
pub fn png(w: u32, h: u32, rgba: &[u8]) -> Vec<u8> {
    let mut raw = Vec::with_capacity((w as usize * 4 + 1) * h as usize);
    for row in rgba.chunks(w as usize * 4).take(h as usize) {
        raw.push(0);
        raw.extend_from_slice(row);
    }
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &miniz_oxide::deflate::compress_to_vec_zlib(&raw, 6));
    chunk(&mut out, b"IEND", &[]);
    out
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut c = crc32(kind, 0xffff_ffff);
    c = crc32(data, c);
    out.extend_from_slice(&(c ^ 0xffff_ffff).to_be_bytes());
}

fn crc32(bytes: &[u8], mut c: u32) -> u32 {
    for b in bytes {
        c ^= *b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
        }
    }
    c
}

#[cfg(windows)]
mod imp {
    use anyhow::{Result, bail};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleBitmap, CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject};
    use windows_sys::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
    use windows_sys::Win32::UI::HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowRect, GetWindowThreadProcessId, IsWindowVisible};

    struct Find {
        pid: u32,
        best: Option<(HWND, i64)>,
    }

    unsafe extern "system" fn each(hwnd: HWND, lp: LPARAM) -> i32 {
        // SAFETY: `lp` is the `Find` passed to EnumWindows below.
        let f = unsafe { &mut *(lp as *mut Find) };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if pid == f.pid && unsafe { IsWindowVisible(hwnd) } != 0 {
            let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
            if unsafe { GetWindowRect(hwnd, &mut r) } != 0 {
                let area = (r.right - r.left) as i64 * (r.bottom - r.top) as i64;
                if f.best.is_none_or(|(_, a)| area > a) {
                    f.best = Some((hwnd, area));
                }
            }
        }
        1
    }

    pub fn capture(pid: u32) -> Result<(u32, u32, Vec<u8>)> {
        // Real pixels, not the size a DPI-unaware program is told.
        unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let mut f = Find { pid, best: None };
        unsafe { EnumWindows(Some(each), &mut f as *mut Find as LPARAM) };
        let Some((hwnd, _)) = f.best else { bail!("no visible window for pid {pid}") };
        capture_hwnd(hwnd as isize)
    }

    /// One window by handle (`cosmo computer`'s screenshots).
    pub fn capture_hwnd(hwnd: isize) -> Result<(u32, u32, Vec<u8>)> {
        unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        let hwnd = hwnd as HWND;
        let mut r = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        unsafe { GetWindowRect(hwnd, &mut r) };
        let (w, h) = ((r.right - r.left).max(1), (r.bottom - r.top).max(1));
        // SAFETY: plain GDI calls on handles created and freed here.
        unsafe {
            let screen = GetDC(std::ptr::null_mut());
            let dc = CreateCompatibleDC(screen);
            let bmp = CreateCompatibleBitmap(screen, w, h);
            let old = SelectObject(dc, bmp);
            // PW_RENDERFULLCONTENT: windows drawn by the GPU too.
            let ok = PrintWindow(hwnd, dc, 2 as PRINT_WINDOW_FLAGS) != 0;
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader = BITMAPINFOHEADER { biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..std::mem::zeroed() };
            let mut px = vec![0u8; (w * h * 4) as usize];
            let rows = GetDIBits(dc, bmp, 0, h as u32, px.as_mut_ptr().cast(), &mut info, DIB_RGB_COLORS);
            SelectObject(dc, old);
            DeleteObject(bmp);
            DeleteDC(dc);
            ReleaseDC(std::ptr::null_mut(), screen);
            if !ok || rows == 0 {
                bail!("the window could not be captured");
            }
            for p in px.chunks_mut(4) {
                p.swap(0, 2);
                p[3] = 255;
            }
            Ok((w as u32, h as u32, px))
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn capture(_pid: u32) -> anyhow::Result<(u32, u32, Vec<u8>)> {
        anyhow::bail!("`cosmo app shot` is only supported on Windows for now")
    }
    pub fn capture_hwnd(_hwnd: isize) -> anyhow::Result<(u32, u32, Vec<u8>)> {
        anyhow::bail!("window screenshots are only supported on Windows for now")
    }
}

/// One window (by its handle) as RGBA pixels.
pub fn capture_window(hwnd: isize) -> Result<(u32, u32, Vec<u8>)> {
    imp::capture_hwnd(hwnd)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_has_its_chunks_and_checksums() {
        let img = png(2, 1, &[255, 0, 0, 255, 0, 255, 0, 255]);
        assert!(img.starts_with(b"\x89PNG\r\n\x1a\n"));
        // IEND's CRC is fixed.
        assert!(img.ends_with(&[0, 0, 0, 0, b'I', b'E', b'N', b'D', 0xae, 0x42, 0x60, 0x82]));
        assert_eq!(&img[12..16], b"IHDR");
        assert_eq!(u32::from_be_bytes(img[16..20].try_into().unwrap()), 2);
        assert!(capture(std::process::id(), Path::new("x.jpg")).is_err());
    }
}
