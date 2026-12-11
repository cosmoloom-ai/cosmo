//! Notice sounds: "done" when a session finishes a turn the user is not
//! looking at, "request" when one starts waiting for the user (Settings ›
//! General › Play sounds; per agent and volume in Settings › Notifications).
//!
//! The built-in sounds are Cosmo's own: `assets/sounds/make-sounds.py`
//! synthesizes them into 16-bit PCM WAV files, which are embedded here.
//! Because they are plain PCM, the volume is applied to the samples before
//! playback ([`Pcm`]), so every backend plays them at the right level
//! without a volume option of its own. A user's own file
//! (`ui.sound.done_path` / `request_path`) is treated the same way when it
//! is a 16-bit PCM WAV, and otherwise handed to a player that can decode it,
//! with the volume as that player's option.
//!
//! Backends: on Windows the WAV goes from memory to winmm's `PlaySoundW`
//! and other formats through MCI, so no process starts at all; on macOS
//! `afplay`; on Linux the first of PipeWire's, PulseAudio's and ALSA's
//! players (then ffplay, mpv, mpg123 for compressed files) that works.
//! `COSMO_DISABLE_SOUND` silences everything; tests never play.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long one sound may take before its player is stopped.
const MAX_PLAY: Duration = Duration::from_secs(15);

static DONE_WAV: &[u8] = include_bytes!("../assets/sounds/done.wav");
static REQUEST_WAV: &[u8] = include_bytes!("../assets/sounds/request.wav");

/// The file types the settings accept for an own sound.
pub const SOUND_EXTENSIONS: &[&str] = &["mp3", "wav", "ogg", "m4a", "aac", "flac"];

/// The two notices that have a sound.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sound {
    /// A session finished its turn.
    Done,
    /// A session is waiting for the user.
    Request,
}

impl Sound {
    fn builtin(self) -> &'static [u8] {
        match self {
            Sound::Done => DONE_WAV,
            Sound::Request => REQUEST_WAV,
        }
    }
}

/// Plays `sound` in the background at `volume` (0–100): the user's `file`
/// when it is set and exists, else the built-in one. Returns at once; a
/// sound that cannot be played leaves a line in the log.
pub fn play(sound: Sound, file: Option<PathBuf>, volume: u8) {
    if muted() || volume == 0 {
        return;
    }
    let level = Level(volume.min(100));
    std::thread::spawn(move || {
        let outcome = match file.filter(|p| p.is_file()) {
            Some(own) => play_own(&own, level),
            None => play_pcm_wav(sound.builtin(), level),
        };
        if let Err(why) = outcome {
            cosmo_core::store::log_warn(&format!("sound {sound:?} not played: {why}"));
        }
    });
}

fn muted() -> bool {
    cfg!(test) || std::env::var_os("COSMO_DISABLE_SOUND").is_some()
}

/// A volume, 1–100 percent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Level(u8);

impl Level {
    fn gain(self) -> f32 {
        f32::from(self.0) / 100.0
    }
}

/// A user's file: scaled in memory when it is 16-bit PCM, else decoded by a player.
fn play_own(path: &Path, level: Level) -> Result<(), String> {
    let is_wav = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("wav"));
    if is_wav && let Ok(bytes) = std::fs::read(path) && Pcm::decode(&bytes).is_some() {
        return play_pcm_wav(&bytes, level);
    }
    backend::play_file(path, level)
}

/// A 16-bit PCM WAV, scaled to `level`, through the platform's WAV path.
fn play_pcm_wav(wav: &[u8], level: Level) -> Result<(), String> {
    let pcm = Pcm::decode(wav).ok_or("not a 16-bit PCM WAV file")?;
    backend::play_wav(&pcm.louder(level.gain()).encode())
}

// ---- PCM WAV ---------------------------------------------------------------

/// Interleaved 16-bit samples with their layout.
#[derive(Clone, Debug, PartialEq)]
struct Pcm {
    channels: u16,
    rate: u32,
    frames: Vec<i16>,
}

impl Pcm {
    /// Reads a RIFF/WAVE file whose `fmt ` chunk is PCM (or
    /// WAVE_FORMAT_EXTENSIBLE) with 16 bits a sample. Chunks may come in any
    /// order and other chunks (`LIST`, `fact`…) are skipped.
    fn decode(bytes: &[u8]) -> Option<Pcm> {
        if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
            return None;
        }
        let le16 = |at: usize| bytes.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]]));
        let le32 = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
        let mut layout: Option<(u16, u32)> = None;
        let mut data: Option<&[u8]> = None;
        let mut at = 12;
        while at + 8 <= bytes.len() {
            let id = &bytes[at..at + 4];
            let size = le32(at + 4)? as usize;
            let body_at = at + 8;
            let body = bytes.get(body_at..body_at.checked_add(size)?.min(bytes.len()))?;
            match id {
                b"fmt " => {
                    let format = le16(body_at)?;
                    let bits = le16(body_at + 14)?;
                    if !(format == 1 || format == 0xfffe) || bits != 16 {
                        return None;
                    }
                    layout = Some((le16(body_at + 2)?, le32(body_at + 4)?));
                }
                b"data" => data = Some(body),
                _ => {}
            }
            // Chunks are padded to an even length.
            at = body_at + size + (size & 1);
        }
        let (channels, rate) = layout.filter(|(c, r)| *c > 0 && *r > 0)?;
        let frames = data?.as_chunks::<2>().0.iter().map(|pair| i16::from_le_bytes(*pair)).collect();
        Some(Pcm { channels, rate, frames })
    }

    /// The same sound at `gain` (0–1) of its level.
    fn louder(&self, gain: f32) -> Pcm {
        let gain = gain.clamp(0.0, 1.0);
        let frames = self.frames.iter().map(|s| (f32::from(*s) * gain).round() as i16).collect();
        Pcm { frames, ..*self }
    }

    /// A canonical 44-byte-header WAV file.
    fn encode(&self) -> Vec<u8> {
        let data_len = (self.frames.len() * 2) as u32;
        let block = self.channels * 2;
        let mut out = Vec::with_capacity(44 + data_len as usize);
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&(36 + data_len).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&self.channels.to_le_bytes());
        out.extend_from_slice(&self.rate.to_le_bytes());
        out.extend_from_slice(&(self.rate * u32::from(block)).to_le_bytes());
        out.extend_from_slice(&block.to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&data_len.to_le_bytes());
        for s in &self.frames {
            out.extend_from_slice(&s.to_le_bytes());
        }
        out
    }

    #[cfg(test)]
    fn seconds(&self) -> f32 {
        self.frames.len() as f32 / f32::from(self.channels) / self.rate as f32
    }
}

// ---- Players (macOS, Linux) -------------------------------------------------

/// External players, for the systems without an audio API Cosmo calls itself.
#[cfg(not(windows))]
mod external {
    use super::MAX_PLAY;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Instant;

    /// Runs `program args… file`; Ok once it exits with success.
    pub fn run(program: &str, args: &[String], file: &Path) -> Result<(), String> {
        let mut child = Command::new(program)
            .args(args)
            .arg(file)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("{program}: {e}"))?;
        let give_up = Instant::now() + MAX_PLAY;
        let status = loop {
            if let Some(status) = child.try_wait().map_err(|e| format!("{program}: {e}"))? {
                break status;
            }
            if Instant::now() > give_up {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program}: still playing after {}s, stopped", MAX_PLAY.as_secs()));
            }
            std::thread::sleep(std::time::Duration::from_millis(30));
        };
        if status.success() {
            return Ok(());
        }
        let mut said = String::new();
        if let Some(mut err) = child.stderr.take() {
            let _ = std::io::Read::read_to_string(&mut err, &mut said);
        }
        Err(format!("{program}: {status} {}", said.trim()))
    }

    /// Tries `(program, args)` in turn until one plays `file`. Only the
    /// Linux player uses it; macOS plays through `afplay` alone.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub fn first_that_plays(candidates: &[(&str, Vec<String>)], file: &Path) -> Result<(), String> {
        let mut tried = Vec::new();
        for (program, args) in candidates {
            match run(program, args, file) {
                Ok(()) => return Ok(()),
                Err(e) => tried.push(e),
            }
        }
        Err(format!("no player worked ({})", tried.join("; ")))
    }

    /// A WAV in memory as a short-lived file of its own, removed after use.
    pub struct Scratch(PathBuf);

    impl Scratch {
        pub fn holding(wav: &[u8]) -> Result<Scratch, String> {
            static SEQ: AtomicU32 = AtomicU32::new(0);
            let name = format!("cosmo-chime-{}-{}.wav", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed));
            let path = std::env::temp_dir().join(name);
            std::fs::write(&path, wav).map_err(|e| format!("temporary sound file: {e}"))?;
            Ok(Scratch(path))
        }

        pub fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

#[cfg(target_os = "macos")]
mod backend {
    use super::Level;
    use super::external::{Scratch, run};
    use std::path::Path;

    pub fn play_wav(wav: &[u8]) -> Result<(), String> {
        let file = Scratch::holding(wav)?;
        run("afplay", &[], file.path())
    }

    pub fn play_file(path: &Path, level: Level) -> Result<(), String> {
        run("afplay", &["-v".into(), format!("{:.2}", level.gain())], path)
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod backend {
    use super::Level;
    use super::external::{Scratch, first_that_plays};
    use std::path::Path;

    /// WAV players: PipeWire, PulseAudio, then plain ALSA (fine for WAV).
    fn wav_players() -> Vec<(&'static str, Vec<String>)> {
        vec![("pw-play", vec![]), ("paplay", vec![]), ("aplay", vec!["-q".into()])]
    }

    /// Players for any of [`super::SOUND_EXTENSIONS`], each told the volume
    /// its own way. `aplay` is not among them: it would play compressed
    /// bytes as noise.
    pub(super) fn file_players(level: Level) -> Vec<(&'static str, Vec<String>)> {
        let pct = u32::from(level.0);
        vec![
            ("pw-play", vec!["--volume".into(), format!("{:.2}", level.gain())]),
            ("paplay", vec![format!("--volume={}", pct * 65536 / 100)]),
            ("ffplay", vec!["-nodisp".into(), "-autoexit".into(), "-loglevel".into(), "error".into(), "-volume".into(), pct.to_string()]),
            ("mpv", vec!["--no-video".into(), "--really-quiet".into(), format!("--volume={pct}")]),
            ("mpg123", vec!["-q".into(), "-f".into(), (pct * 32768 / 100).to_string()]),
        ]
    }

    pub fn play_wav(wav: &[u8]) -> Result<(), String> {
        let file = Scratch::holding(wav)?;
        first_that_plays(&wav_players(), file.path())
    }

    pub fn play_file(path: &Path, level: Level) -> Result<(), String> {
        first_that_plays(&file_players(level), path)
    }
}

#[cfg(windows)]
mod backend {
    use super::{Level, MAX_PLAY};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::time::Instant;
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_MEMORY, SND_NODEFAULT, SND_SYNC};
    use windows_sys::Win32::Media::Multimedia::mciSendStringW;

    /// A WAV image in memory, played to its end on this thread.
    pub fn play_wav(wav: &[u8]) -> Result<(), String> {
        // SAFETY: with SND_MEMORY the first argument points at a complete WAV
        // image, which `wav` is and which outlives the synchronous call.
        let ok = unsafe { PlaySoundW(wav.as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_SYNC | SND_NODEFAULT) };
        if ok == 0 { Err("PlaySound could not play the sound".into()) } else { Ok(()) }
    }

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    /// One MCI command string; its text reply.
    fn mci(command: &str) -> Result<String, String> {
        let cmd = wide(command);
        let mut reply = [0u16; 128];
        // SAFETY: both buffers are valid for the lengths given; the command is
        // NUL-terminated.
        let code = unsafe { mciSendStringW(cmd.as_ptr(), reply.as_mut_ptr(), reply.len() as u32, std::ptr::null_mut()) };
        if code != 0 {
            return Err(format!("MCI error {code} for `{}`", command.split_whitespace().next().unwrap_or("")));
        }
        let end = reply.iter().position(|c| *c == 0).unwrap_or(reply.len());
        Ok(String::from_utf16_lossy(&reply[..end]))
    }

    /// Any other file through MCI's DirectShow device (MP3, AAC, WMA…):
    /// open, set the volume (0–1000), play, poll until stopped, close.
    pub fn play_file(path: &Path, level: Level) -> Result<(), String> {
        static SEQ: AtomicU32 = AtomicU32::new(0);
        let alias = format!("cosmo_sound_{}", SEQ.fetch_add(1, Ordering::Relaxed));
        let name = path.to_string_lossy();
        if name.contains('"') {
            return Err("unsupported file name".into());
        }
        mci(&format!("open \"{name}\" type mpegvideo alias {alias}"))?;
        let result = (|| {
            mci(&format!("setaudio {alias} volume to {}", u32::from(level.0) * 10))?;
            mci(&format!("play {alias}"))?;
            let give_up = Instant::now() + MAX_PLAY;
            while Instant::now() < give_up {
                std::thread::sleep(std::time::Duration::from_millis(40));
                if mci(&format!("status {alias} mode"))?.trim() != "playing" {
                    return Ok(());
                }
            }
            Err("still playing, stopped".to_string())
        })();
        let _ = mci(&format!("close {alias}"));
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny(frames: Vec<i16>) -> Pcm {
        Pcm { channels: 1, rate: 8000, frames }
    }

    #[test]
    fn wav_files_round_trip() {
        let pcm = Pcm { channels: 2, rate: 22050, frames: vec![0, 1, -1, i16::MAX, i16::MIN, 1234] };
        let bytes = pcm.encode();
        assert_eq!(bytes.len(), 44 + 12);
        assert_eq!(Pcm::decode(&bytes), Some(pcm));
    }

    #[test]
    fn volume_scales_the_samples() {
        let half = tiny(vec![1000, -1000, 0, 32767]).louder(0.5);
        assert_eq!(half.frames, vec![500, -500, 0, 16384]);
        assert_eq!(tiny(vec![300]).louder(1.0).frames, vec![300]);
        assert_eq!(tiny(vec![300]).louder(7.0).frames, vec![300], "never louder than the file");
        assert_eq!(Level(40).gain(), 0.4);
    }

    #[test]
    fn decode_skips_other_chunks_and_rejects_what_it_cannot_scale() {
        let mut wav = tiny(vec![5, 6, 7]).encode();
        // An odd-sized LIST chunk before `data`, padded to even.
        let list = [b"LIST".as_slice(), &3u32.to_le_bytes(), b"abc\0"].concat();
        wav.splice(36..36, list);
        assert_eq!(Pcm::decode(&wav).map(|p| p.frames), Some(vec![5, 6, 7]));
        // 8-bit PCM, float and non-WAV data are not ours to scale.
        let mut eight = tiny(vec![1]).encode();
        eight[34] = 8;
        assert_eq!(Pcm::decode(&eight), None);
        let mut float = tiny(vec![1]).encode();
        float[20] = 3;
        assert_eq!(Pcm::decode(&float), None);
        assert_eq!(Pcm::decode(b"ID3\x04 not a wav"), None);
        assert_eq!(Pcm::decode(b"RIFF"), None);
    }

    #[test]
    fn built_in_sounds_are_short_pcm_wavs() {
        for sound in [Sound::Done, Sound::Request] {
            let pcm = Pcm::decode(sound.builtin()).expect("embedded sound is 16-bit PCM WAV");
            assert_eq!((pcm.channels, pcm.rate), (1, 44_100));
            let secs = pcm.seconds();
            assert!((0.3..2.0).contains(&secs), "{sound:?} lasts {secs}s");
            let peak = pcm.frames.iter().map(|s| s.unsigned_abs()).max().unwrap();
            assert!(peak > 16_000 && peak < 32_767, "{sound:?} peak {peak}: audible, not clipped");
            // It ends in silence (no click when the player stops).
            assert!(pcm.frames.last().unwrap().unsigned_abs() < 100);
        }
        assert_ne!(DONE_WAV, REQUEST_WAV);
    }

    #[test]
    fn own_files_may_be_the_common_formats() {
        for ext in ["mp3", "wav", "ogg", "m4a", "aac", "flac"] {
            assert!(SOUND_EXTENSIONS.contains(&ext));
        }
        assert!(SOUND_EXTENSIONS.iter().all(|e| e.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())));
    }

    /// Plays both paths very quietly through the real audio stack (by hand:
    /// `cargo test -p cosmo-app sound -- --ignored`).
    #[test]
    #[ignore = "plays audio"]
    fn plays_through_the_system() {
        play_pcm_wav(DONE_WAV, Level(2)).unwrap();
        let own = std::env::temp_dir().join(format!("cosmo-sound-test-{}.wav", std::process::id()));
        std::fs::write(&own, REQUEST_WAV).unwrap();
        let through_player = backend::play_file(&own, Level(2));
        let _ = std::fs::remove_file(&own);
        through_player.unwrap();
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    #[test]
    fn compressed_files_never_go_to_aplay() {
        assert!(backend::file_players(Level(50)).iter().all(|(p, _)| *p != "aplay"));
    }
}
