//! `cosmo-update-sign`: the update signing key and the signature of a
//! release's `latest.json` (packaging/README.md, Update signing; the file
//! formats are in lib.rs).
//!
//!     cargo run -q -p cosmo-update-sign -- keygen <private-key-file>
//!     cargo run -q -p cosmo-update-sign -- sign <latest.json> [--key-file <file>] [--keys <update-key.pub>] [--out <file>]
//!     cargo run -q -p cosmo-update-sign -- verify <latest.json> --keys <update-key.pub> [--sig <file>]
//!
//! `keygen` writes a new private key to a file only you can read (never over
//! an existing one) and prints its public key line. `sign` takes the private
//! key from `--key-file`, else from `COSMO_UPDATE_SIGNING_KEY` (the key, or a
//! key file's whole text), and writes `<latest.json>.sig`, a line for each
//! key given (several while a key is being replaced). With `--keys`, one of
//! them must be in that file when it lists any, since apps built with those
//! keys refuse any other. `verify` checks a signature as the app does.

use cosmo_update_sign as us;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

const KEY_ENV: &str = "COSMO_UPDATE_SIGNING_KEY";

const USAGE: &str = "usage:
  cosmo-update-sign keygen <private-key-file>
  cosmo-update-sign sign <latest.json> [--key-file <file>] [--keys <update-key.pub>] [--out <file>]
  cosmo-update-sign verify <latest.json> --keys <update-key.pub> [--sig <file>]
sign reads the private key from --key-file or COSMO_UPDATE_SIGNING_KEY.";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("cosmo-update-sign: {e}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &[String]) -> Result<(), String> {
    let Some((command, rest)) = args.split_first() else { return Err(USAGE.into()) };
    match command.as_str() {
        "keygen" => keygen(&Opts::parse(rest, &[])?),
        "sign" => sign(&Opts::parse(rest, &["--key-file", "--keys", "--out"])?),
        "verify" => verify(&Opts::parse(rest, &["--keys", "--sig"])?),
        "-h" | "--help" | "help" => {
            println!("{USAGE}");
            Ok(())
        }
        other => Err(format!("unknown command {other}\n{USAGE}")),
    }
}

/// One file and the options a command allows, each with a value.
#[derive(Default)]
struct Opts {
    file: Option<PathBuf>,
    options: Vec<(String, PathBuf)>,
}

impl Opts {
    fn parse(args: &[String], allowed: &[&str]) -> Result<Self, String> {
        let mut opts = Opts::default();
        let mut it = args.iter();
        while let Some(arg) = it.next() {
            if arg.starts_with('-') {
                if !allowed.contains(&arg.as_str()) {
                    return Err(format!("unknown option {arg}\n{USAGE}"));
                }
                let value = it.next().ok_or_else(|| format!("{arg} needs a value"))?;
                opts.options.push((arg.clone(), PathBuf::from(value)));
            } else if opts.file.replace(PathBuf::from(arg)).is_some() {
                return Err(format!("one file at a time\n{USAGE}"));
            }
        }
        if opts.file.is_none() {
            return Err(USAGE.into());
        }
        Ok(opts)
    }

    fn file(&self) -> &Path {
        self.file.as_deref().unwrap_or(Path::new(""))
    }

    fn get(&self, name: &str) -> Option<&Path> {
        self.options.iter().rev().find(|(n, _)| n == name).map(|(_, v)| v.as_path())
    }
}

fn read_text(path: &Path) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))
}

/// `<file>.sig` beside `file`.
fn signature_path(file: &Path) -> PathBuf {
    let mut name = file.file_name().unwrap_or_default().to_os_string();
    name.push(".sig");
    file.with_file_name(name)
}

fn keygen(o: &Opts) -> Result<(), String> {
    let path = o.file();
    let key = us::new_key()?;
    create_private(path, us::private_key_text(&key).as_bytes())?;
    println!("{}", us::public_line(&key.verifying_key()));
    eprintln!(
        "cosmo-update-sign: wrote the private key to {path} (only you can read it).\n\
         Next (packaging/README.md, Update signing): add the line above to packaging/update-key.pub,\n\
         store the key as the GitHub secret: gh secret set {KEY_ENV} < {path}\n\
         and keep a backup of {path} somewhere safe: without it no release can be signed for apps with this key.",
        path = path.display()
    );
    Ok(())
}

/// A new file only this user can read and write (0600 on Unix), never one
/// that is already there.
fn create_private(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => format!("{} is already there: keygen never replaces a file", path.display()),
        _ => format!("{}: {e}", path.display()),
    })?;
    let written = (|| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            // Whatever the umask left.
            file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(e) = written {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(format!("{}: {e}", path.display()));
    }
    Ok(())
}

fn sign(o: &Opts) -> Result<(), String> {
    let manifest_path = o.file();
    let key_text = match o.get("--key-file") {
        Some(p) => read_text(p)?,
        None => std::env::var(KEY_ENV).ok().filter(|v| !v.trim().is_empty()).ok_or_else(|| format!("no signing key: set {KEY_ENV} or pass --key-file"))?,
    };
    let signing = us::parse_private_keys(&key_text).map_err(|e| format!("the signing key: {e}"))?;
    let publics: Vec<_> = signing.iter().map(|k| k.verifying_key()).collect();
    if let Some(keys_path) = o.get("--keys") {
        let keys = us::parse_public_keys(&read_text(keys_path)?).map_err(|e| format!("{}: {e}", keys_path.display()))?;
        let listed = |p: &ed25519_dalek::VerifyingKey| keys.iter().any(|k| k.as_bytes() == p.as_bytes());
        if keys.is_empty() {
            eprintln!("cosmo-update-sign: {} lists no key: apps built from it check no signature", keys_path.display());
        } else if !publics.iter().any(listed) {
            let lines: Vec<String> = publics.iter().map(us::public_line).collect();
            return Err(format!("the signing key (public key {}) is not in {}: apps built with those keys would refuse this release", lines.join(", "), keys_path.display()));
        } else {
            for p in publics.iter().filter(|p| !listed(p)) {
                eprintln!("cosmo-update-sign: {} is not in {}: its signature is for apps built before it left", us::public_line(p), keys_path.display());
            }
        }
    }
    let manifest = std::fs::read(manifest_path).map_err(|e| format!("{}: {e}", manifest_path.display()))?;
    let mut signature = String::new();
    for (key, public) in signing.iter().zip(&publics) {
        let line = us::sign(key, &manifest);
        us::verify(std::slice::from_ref(public), &manifest, &line)?;
        signature.push_str(&line);
    }
    let out = o.get("--out").map(Path::to_path_buf).unwrap_or_else(|| signature_path(manifest_path));
    std::fs::write(&out, signature).map_err(|e| format!("{}: {e}", out.display()))?;
    let lines: Vec<String> = publics.iter().map(us::public_line).collect();
    eprintln!("cosmo-update-sign: signed {} with {} into {}", manifest_path.display(), lines.join(" and "), out.display());
    Ok(())
}

fn verify(o: &Opts) -> Result<(), String> {
    let manifest_path = o.file();
    let keys_path = o.get("--keys").ok_or("verify needs --keys <update-key.pub>")?;
    let keys = us::parse_public_keys(&read_text(keys_path)?).map_err(|e| format!("{}: {e}", keys_path.display()))?;
    if keys.is_empty() {
        return Err(format!("{} lists no key", keys_path.display()));
    }
    let sig_path = o.get("--sig").map(Path::to_path_buf).unwrap_or_else(|| signature_path(manifest_path));
    let manifest = std::fs::read(manifest_path).map_err(|e| format!("{}: {e}", manifest_path.display()))?;
    let by = us::verify(&keys, &manifest, &read_text(&sig_path)?).map_err(|e| format!("{}: {e}", manifest_path.display()))?;
    println!("{} is signed by {}", manifest_path.display(), us::public_line(by));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn options_are_checked() {
        let o = Opts::parse(&args(&["dist/latest.json", "--keys", "k.pub"]), &["--keys"]).unwrap();
        assert_eq!((o.file(), o.get("--keys")), (Path::new("dist/latest.json"), Some(Path::new("k.pub"))));
        assert!(Opts::parse(&args(&["a", "--out", "b"]), &["--keys"]).is_err(), "not allowed here");
        assert!(Opts::parse(&args(&["a", "--keys"]), &["--keys"]).is_err(), "no value");
        assert!(Opts::parse(&args(&["a", "b"]), &[]).is_err(), "two files");
        assert!(Opts::parse(&args(&[]), &[]).is_err(), "no file");
        assert_eq!(signature_path(Path::new("dist/latest.json")), Path::new("dist/latest.json.sig"));
    }

    /// The private file: 0600, never over an existing one. (Filled with a
    /// stand-in, not a key: test keys stay in memory.)
    #[test]
    fn a_private_file_is_only_ours_and_never_replaced() {
        let dir = std::env::temp_dir().join(format!("cosmo-update-sign-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("key");
        create_private(&path, b"stand-in\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(create_private(&path, b"other\n").unwrap_err().contains("already there"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "stand-in\n");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
