//! The update manifest's signature, as the release makes it and the app
//! checks it (`crates/cosmo-core/src/update.rs`, `UpdateKeys`). Plain text
//! files, hex throughout:
//!
//! - `packaging/update-key.pub`, built into the app: one Ed25519 public
//!   key per line (64 hex digits), any text after it a note; `#` lines are
//!   comments. Several keys: any one of them will do (a key being replaced).
//!   No key: the app checks nothing.
//! - `latest.json.sig`, beside `latest.json` in every release: for each
//!   signing key a line of 128 hex digits, the Ed25519 signature of
//!   `latest.json`'s exact bytes. The app takes any line that verifies
//!   (`#` lines are comments).
//! - The private key (a key file, or the `COSMO_UPDATE_SIGNING_KEY` secret):
//!   64 hex digits, the 32-byte Ed25519 secret, after `#` comment lines.
//!   Several keys, one per line (while a key is being replaced): one
//!   signature line each, so apps that know either key take the release.

use ed25519_dalek::{Signature, Signer as _, SigningKey, VerifyingKey};

/// The signature file's name beside the manifest's.
pub const SIGNATURE_FILE: &str = "latest.json.sig";

/// Lowercase hex.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Exactly `N` bytes of hex (either case).
pub fn unhex<const N: usize>(s: &str) -> Option<[u8; N]> {
    let s = s.as_bytes();
    if s.len() != N * 2 {
        return None;
    }
    let mut out = [0u8; N];
    for (byte, pair) in out.iter_mut().zip(s.chunks(2)) {
        let digit = |c: u8| (c as char).to_digit(16);
        *byte = (digit(pair[0])? * 16 + digit(pair[1])?) as u8;
    }
    Some(out)
}

/// The lines of a key or signature file that hold something: the first
/// word of each line that is neither blank nor a `#` comment, with its
/// line number.
fn entries(text: &str) -> impl Iterator<Item = (usize, &str)> {
    text.trim_start_matches('\u{feff}').lines().enumerate().filter_map(|(n, line)| {
        let line = line.trim();
        (!line.is_empty() && !line.starts_with('#')).then(|| (n + 1, line.split_whitespace().next().unwrap_or_default()))
    })
}

/// A new signing key from the system's random source.
pub fn new_key() -> Result<SigningKey, String> {
    let mut seed = [0u8; 32];
    random(&mut seed)?;
    if seed == [0u8; 32] {
        return Err("the system's random source gave only zeros".into());
    }
    Ok(SigningKey::from_bytes(&seed))
}

#[cfg(unix)]
fn random(buf: &mut [u8]) -> Result<(), String> {
    use std::io::Read as _;
    std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(buf)).map_err(|e| format!("/dev/urandom: {e}"))
}

#[cfg(not(unix))]
fn random(_: &mut [u8]) -> Result<(), String> {
    Err("keygen reads /dev/urandom: run it on macOS or Linux (WSL will do)".into())
}

/// A private key file's text: what it is, its public key, then the key.
pub fn private_key_text(key: &SigningKey) -> String {
    format!(
        "# Cosmo update signing key (Ed25519, private): keep it secret and keep a backup.\n\
         # Its public key, for packaging/update-key.pub:\n\
         # {}\n\
         {}\n",
        public_line(&key.verifying_key()),
        hex(key.as_bytes())
    )
}

/// The private keys in `text` (a key file's text, several files' one
/// after the other, or the secret's value): at least one.
pub fn parse_private_keys(text: &str) -> Result<Vec<SigningKey>, String> {
    let keys = entries(text)
        .map(|(line, word)| unhex::<32>(word).map(|seed| SigningKey::from_bytes(&seed)).ok_or_else(|| format!("line {line}: not an Ed25519 private key (64 hex digits)")))
        .collect::<Result<Vec<_>, _>>()?;
    if keys.is_empty() {
        return Err("no private key in it".into());
    }
    Ok(keys)
}

/// A public key as `packaging/update-key.pub` lists it.
pub fn public_line(key: &VerifyingKey) -> String {
    hex(key.as_bytes())
}

/// The keys `packaging/update-key.pub` lists (none: updates aren't signed).
pub fn parse_public_keys(text: &str) -> Result<Vec<VerifyingKey>, String> {
    entries(text)
        .map(|(line, word)| {
            let bytes = unhex::<32>(word).ok_or_else(|| format!("line {line}: not an Ed25519 public key (64 hex digits)"))?;
            match VerifyingKey::from_bytes(&bytes) {
                Ok(key) if !key.is_weak() => Ok(key),
                _ => Err(format!("line {line}: not a valid Ed25519 public key")),
            }
        })
        .collect()
}

/// `latest.json.sig`'s text: the signature of `manifest` (its exact bytes).
pub fn sign(key: &SigningKey, manifest: &[u8]) -> String {
    let signature: Signature = key.sign(manifest);
    format!("{}\n", hex(&signature.to_bytes()))
}

/// The key, of `keys`, that signed `manifest` (a signature file's text in
/// `signature`), as the app checks it.
pub fn verify<'k>(keys: &'k [VerifyingKey], manifest: &[u8], signature: &str) -> Result<&'k VerifyingKey, String> {
    let signatures: Vec<Signature> = entries(signature).filter_map(|(_, word)| unhex::<64>(word)).map(|b| Signature::from_bytes(&b)).collect();
    if signatures.is_empty() {
        return Err(format!("{SIGNATURE_FILE} holds no signature"));
    }
    keys.iter().find(|k| signatures.iter().any(|s| k.verify_strict(manifest, s).is_ok())).ok_or_else(|| "the signature does not match the manifest and the keys".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_goes_both_ways() {
        assert_eq!(hex(&[0, 1, 0xab, 0xff]), "0001abff");
        assert_eq!(unhex::<4>("0001ABff"), Some([0, 1, 0xab, 0xff]));
        assert_eq!(unhex::<4>("0001abf"), None);
        assert_eq!(unhex::<4>("0001abfg"), None);
        assert_eq!(unhex::<2>("+1ab"), None);
    }

    /// keygen, sign, verify: all in memory (the key never touches a disk).
    #[cfg(unix)]
    #[test]
    fn a_new_key_signs_what_its_public_line_verifies() {
        let key = new_key().unwrap();
        let other = new_key().unwrap();
        assert_ne!(key.as_bytes(), other.as_bytes());
        // The key file's text reads back as the same key.
        let text = private_key_text(&key);
        let read = parse_private_keys(&text).unwrap();
        assert_eq!((read.len(), read[0].as_bytes()), (1, key.as_bytes()));
        assert!(text.contains(&public_line(&key.verifying_key())));
        let manifest = br#"{"schema":2,"version":"9.0.0"}"#;
        let sig = sign(&key, manifest);
        assert_eq!(sig.trim().len(), 128);
        let keys = parse_public_keys(&format!("# Cosmo\n{}  2026\n{}\n", public_line(&other.verifying_key()), public_line(&key.verifying_key()))).unwrap();
        assert_eq!(verify(&keys, manifest, &sig).unwrap(), &key.verifying_key());
        assert!(verify(&keys[..1], manifest, &sig).is_err(), "another key");
        assert!(verify(&keys, br#"{"schema":2,"version":"9.0.1"}"#, &sig).is_err(), "another manifest");
        assert!(verify(&keys, manifest, "# nothing\n").unwrap_err().contains("no signature"));
    }

    #[test]
    fn key_files_read_strictly() {
        let key = SigningKey::from_bytes(&[7; 32]);
        // The secret's value may be the bare key or the whole file.
        assert_eq!(parse_private_keys(&format!("  {}  \n", hex(&[7; 32]))).unwrap()[0].as_bytes(), key.as_bytes());
        assert!(parse_private_keys("# only a comment\n").unwrap_err().contains("no private key"));
        assert!(parse_private_keys("abc\n").unwrap_err().contains("line 1"));
        // Two key files one after the other: both keys.
        let two = parse_private_keys(&format!("{}{}", private_key_text(&key), private_key_text(&SigningKey::from_bytes(&[8; 32])))).unwrap();
        assert_eq!((two[0].as_bytes(), two[1].as_bytes()), (&[7; 32], &[8; 32]));
        // A comment-only file lists no keys; a bad line is an error, not skipped.
        assert!(parse_public_keys("# none yet\n\n").unwrap().is_empty());
        assert!(parse_public_keys(&format!("{}\nnot-a-key\n", public_line(&key.verifying_key()))).unwrap_err().contains("line 2"));
        // A weak (small-order) key is refused.
        assert!(parse_public_keys(&hex(&[0; 32])).is_err());
    }
}
