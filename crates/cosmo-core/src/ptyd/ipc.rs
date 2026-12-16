//! The background core's local socket, as the server listens: a Unix
//! domain socket on macOS and Linux (in a folder only the user can open,
//! the socket itself `0600`), a named pipe on Windows (local clients only,
//! open to the user's own account only). A connection is a byte stream
//! that one thread reads while another writes ([`Conn::try_clone`]).

use std::io::{self, Read, Write};
use std::path::Path;

#[cfg(unix)]
pub use unix::{Conn, Listener};
#[cfg(windows)]
pub use win::{Conn, Listener};

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};

    fn socket(dir: &Path) -> std::path::PathBuf {
        dir.join("ptyd.sock")
    }

    pub struct Listener(UnixListener);

    impl Listener {
        /// Listen in `dir`. The caller holds the core's lock file, so a
        /// socket file left there is stale.
        pub fn bind(dir: &Path) -> io::Result<Listener> {
            std::fs::create_dir_all(dir)?;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
            let path = socket(dir);
            let _ = std::fs::remove_file(&path);
            let l = UnixListener::bind(&path)?;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
            Ok(Listener(l))
        }

        pub fn accept(&self) -> io::Result<Conn> {
            self.0.accept().map(|(s, _)| Conn(s))
        }
    }

    pub struct Conn(UnixStream);

    impl Conn {
        pub fn connect(dir: &Path) -> io::Result<Conn> {
            UnixStream::connect(socket(dir)).map(Conn)
        }

        pub fn try_clone(&self) -> io::Result<Conn> {
            self.0.try_clone().map(Conn)
        }

        /// End the connection: a read blocked on it returns.
        pub fn shutdown(&self) {
            let _ = self.0.shutdown(std::net::Shutdown::Both);
        }

        /// Make reads give up after `limit` (`None`: wait for ever). The
        /// socket's setting: clones share it.
        pub fn set_read_timeout(&self, limit: Option<std::time::Duration>) {
            let _ = self.0.set_read_timeout(limit);
        }
    }

    impl Read for Conn {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for Conn {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> io::Result<()> {
            self.0.flush()
        }
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use std::sync::Arc;
    use windows_sys::Win32::Foundation::{
        CloseHandle, ERROR_BROKEN_PIPE, ERROR_IO_PENDING, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE,
        GetLastError, HANDLE, INVALID_HANDLE_VALUE, LocalFree,
    };
    use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows_sys::Win32::Security::{GetTokenInformation, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, ReadFile, SECURITY_IDENTIFICATION,
        SECURITY_SQOS_PRESENT, WriteFile,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES,
        PIPE_WAIT, WaitNamedPipeW,
    };
    use windows_sys::Win32::System::Threading::{CreateEventW, GetCurrentProcess, OpenProcessToken};

    /// `\\.\pipe\cosmo-ptyd-<hash of the folder>`: one per config folder,
    /// so a test's or a second profile's core never meets the user's.
    pub fn pipe_name(dir: &Path) -> String {
        use sha2::{Digest, Sha256};
        let key = dir.to_string_lossy().to_lowercase();
        let hash = Sha256::digest(key.as_bytes());
        let hex: String = hash.iter().take(10).map(|b| format!("{b:02x}")).collect();
        format!(r"\\.\pipe\cosmo-ptyd-{hex}")
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct Handle(HANDLE);
    // SAFETY: a pipe handle may be used from any thread; overlapped I/O
    // lets one thread read while another writes.
    unsafe impl Send for Handle {}
    unsafe impl Sync for Handle {}
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// An event for one overlapped operation at a time.
    struct Event(HANDLE);
    // SAFETY: the event is used only by operations that take `&mut` of
    // the connection holding it, one at a time.
    unsafe impl Send for Event {}
    unsafe impl Sync for Event {}
    impl Event {
        fn new() -> io::Result<Event> {
            let h = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            if h.is_null() { Err(io::Error::last_os_error()) } else { Ok(Event(h)) }
        }
    }
    impl Drop for Event {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    /// Wait for an overlapped operation that `started` began (its BOOL).
    fn finish(h: HANDLE, ov: &OVERLAPPED, started: i32) -> io::Result<u32> {
        if started == 0 {
            let err = unsafe { GetLastError() };
            if err != ERROR_IO_PENDING {
                return Err(io::Error::from_raw_os_error(err as i32));
            }
        }
        let mut n = 0u32;
        if unsafe { GetOverlappedResult(h, ov, &mut n, 1) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(n)
    }

    /// Only the user's own account (and SYSTEM) may open the pipe.
    struct Security {
        sd: PSECURITY_DESCRIPTOR,
    }
    impl Security {
        fn for_user() -> Option<Security> {
            unsafe {
                let mut token: HANDLE = std::ptr::null_mut();
                if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                    return None;
                }
                let mut buf = vec![0u8; 256];
                let mut len = 0u32;
                let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr() as *mut _, buf.len() as u32, &mut len);
                CloseHandle(token);
                if ok == 0 {
                    return None;
                }
                let user = &*(buf.as_ptr() as *const TOKEN_USER);
                let mut sid_text: *mut u16 = std::ptr::null_mut();
                if ConvertSidToStringSidW(user.User.Sid, &mut sid_text) == 0 {
                    return None;
                }
                let mut n = 0;
                while *sid_text.add(n) != 0 {
                    n += 1;
                }
                let sid = String::from_utf16_lossy(std::slice::from_raw_parts(sid_text, n));
                LocalFree(sid_text as _);
                let sddl = wide(&format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)"));
                let mut sd: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
                if ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) == 0 {
                    return None;
                }
                Some(Security { sd })
            }
        }
    }
    impl Drop for Security {
        fn drop(&mut self) {
            unsafe { LocalFree(self.sd as _) };
        }
    }

    pub struct Listener {
        name: Vec<u16>,
        security: Option<Security>,
        /// The instance the next client connects to.
        next: std::sync::Mutex<Option<Handle>>,
    }
    // SAFETY: the security descriptor is only read.
    unsafe impl Send for Listener {}
    unsafe impl Sync for Listener {}

    impl Listener {
        fn instance(&self, first: bool) -> io::Result<Handle> {
            let attrs = self.security.as_ref().map(|s| SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: s.sd,
                bInheritHandle: 0,
            });
            let open = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
            let h = unsafe {
                CreateNamedPipeW(
                    self.name.as_ptr(),
                    open,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    PIPE_UNLIMITED_INSTANCES,
                    64 * 1024,
                    64 * 1024,
                    0,
                    attrs.as_ref().map_or(std::ptr::null(), |a| a as *const _),
                )
            };
            if h == INVALID_HANDLE_VALUE { Err(io::Error::last_os_error()) } else { Ok(Handle(h)) }
        }

        /// Listen on the folder's pipe. Fails when another core has it.
        pub fn bind(dir: &Path) -> io::Result<Listener> {
            let mut l = Listener { name: wide(&pipe_name(dir)), security: Security::for_user(), next: std::sync::Mutex::new(None) };
            if l.security.is_none() {
                return Err(io::Error::other("could not build the pipe's access list"));
            }
            let first = l.instance(true)?;
            l.next = std::sync::Mutex::new(Some(first));
            Ok(l)
        }

        pub fn accept(&self) -> io::Result<Conn> {
            let h = match self.next.lock().ok().and_then(|mut n| n.take()) {
                Some(h) => h,
                None => self.instance(false)?,
            };
            let ev = Event::new()?;
            let mut ov = OVERLAPPED { hEvent: ev.0, ..Default::default() };
            let started = unsafe { ConnectNamedPipe(h.0, &mut ov) };
            if started == 0 && unsafe { GetLastError() } == ERROR_PIPE_CONNECTED {
                // The client came between creating and connecting.
            } else {
                finish(h.0, &ov, started)?;
            }
            // The next client gets a new instance.
            if let Ok(mut n) = self.next.lock() {
                *n = self.instance(false).ok();
            }
            Conn::new(Arc::new(h))
        }
    }

    pub struct Conn {
        h: Arc<Handle>,
        ev: Event,
    }

    impl Conn {
        fn new(h: Arc<Handle>) -> io::Result<Conn> {
            Ok(Conn { h, ev: Event::new()? })
        }

        pub fn connect(dir: &Path) -> io::Result<Conn> {
            let name = wide(&pipe_name(dir));
            for _ in 0..20 {
                let h = unsafe {
                    CreateFileW(
                        name.as_ptr(),
                        GENERIC_READ | GENERIC_WRITE,
                        0,
                        std::ptr::null(),
                        OPEN_EXISTING,
                        FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                        std::ptr::null_mut(),
                    )
                };
                if h != INVALID_HANDLE_VALUE {
                    return Conn::new(Arc::new(Handle(h)));
                }
                let err = io::Error::last_os_error();
                if err.raw_os_error() != Some(ERROR_PIPE_BUSY as i32) {
                    return Err(err);
                }
                unsafe { WaitNamedPipeW(name.as_ptr(), 250) };
            }
            Err(io::Error::new(io::ErrorKind::TimedOut, "the background core is busy"))
        }

        pub fn try_clone(&self) -> io::Result<Conn> {
            Conn::new(self.h.clone())
        }

        /// End the connection: a read blocked on it returns.
        pub fn shutdown(&self) {
            unsafe {
                CancelIoEx(self.h.0, std::ptr::null());
                DisconnectNamedPipe(self.h.0);
            }
        }

        /// Reads on a pipe wait for ever: only the user's own account can
        /// open it, and a silent client holds no more than a thread.
        pub fn set_read_timeout(&self, _limit: Option<std::time::Duration>) {}
    }

    fn closed(e: &io::Error) -> bool {
        matches!(e.raw_os_error(), Some(c) if c == ERROR_BROKEN_PIPE as i32 || c == ERROR_PIPE_NOT_CONNECTED as i32 || c == 995 /* ERROR_OPERATION_ABORTED */)
    }

    impl Read for Conn {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let len = buf.len().min(u32::MAX as usize) as u32;
            let mut ov = OVERLAPPED { hEvent: self.ev.0, ..Default::default() };
            let started = unsafe { ReadFile(self.h.0, buf.as_mut_ptr(), len, std::ptr::null_mut(), &mut ov) };
            match finish(self.h.0, &ov, started) {
                Ok(n) => Ok(n as usize),
                Err(e) if closed(&e) => Ok(0),
                Err(e) => Err(e),
            }
        }
    }

    impl Write for Conn {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let len = buf.len().min(u32::MAX as usize) as u32;
            let mut ov = OVERLAPPED { hEvent: self.ev.0, ..Default::default() };
            let started = unsafe { WriteFile(self.h.0, buf.as_ptr(), len, std::ptr::null_mut(), &mut ov) };
            match finish(self.h.0, &ov, started) {
                Ok(n) => Ok(n as usize),
                Err(e) if closed(&e) => Err(io::Error::new(io::ErrorKind::BrokenPipe, e)),
                Err(e) => Err(e),
            }
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
}

// ---- frames -------------------------------------------------------------

/// A frame: `u32` length (little-endian, of what follows), a tag byte,
/// the body.
pub fn write_frame(w: &mut impl Write, tag: u8, body: &[u8]) -> io::Result<()> {
    let mut out = Vec::with_capacity(5 + body.len());
    out.extend_from_slice(&((body.len() + 1) as u32).to_le_bytes());
    out.push(tag);
    out.extend_from_slice(body);
    w.write_all(&out)
}

/// Frames larger than this end the connection (a snapshot of a long
/// history stays well below it).
pub const MAX_FRAME: usize = 256 * 1024 * 1024;

/// The next frame; `Ok(None)` at the end of the stream.
pub fn read_frame(r: &mut impl Read) -> io::Result<Option<(u8, Vec<u8>)>> {
    read_frame_within(r, MAX_FRAME)
}

/// The next frame, refused when longer than `max` bytes (before a client
/// has proved it may attach, only a small one is read).
pub fn read_frame_within(r: &mut impl Read, max: usize) -> io::Result<Option<(u8, Vec<u8>)>> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let len = u32::from_le_bytes(len) as usize;
    if len == 0 || len > max {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "bad frame length"));
    }
    let mut tag = [0u8; 1];
    r.read_exact(&mut tag)?;
    let mut buf = vec![0u8; len - 1];
    r.read_exact(&mut buf)?;
    Ok(Some((tag[0], buf)))
}
