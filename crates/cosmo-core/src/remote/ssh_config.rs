//! Reading the user's OpenSSH client configuration (`~/.ssh/config`) the
//! way ssh_config(5) describes it, to offer its hosts as machines and to
//! see where a saved machine really connects. The file is never written.
//!
//! What is read:
//! - one keyword per line, then its arguments, separated by white space or
//!   by optional white space and a single `=`; keywords ignore case;
//!   arguments may be enclosed in double quotes; blank lines and lines
//!   starting with `#` are comments;
//! - `Host` starts a section that applies to the hosts its patterns match
//!   (`*`, `?`, and `!` to exclude); lines before the first `Host` apply to
//!   every host;
//! - `Match` sections depend on things only `ssh` knows when it connects,
//!   so their lines are left out (up to the next `Host`);
//! - `Include` reads the named files where it stands (globs, `~`, paths
//!   relative to `~/.ssh` for the user's file);
//! - for each parameter the first value obtained is used (`IdentityFile`
//!   adds up); `ProxyJump` and `ProxyCommand` compete, the first one given
//!   wins, `none` sets neither; `HostName` expands `%h` and `%%`.

use std::path::{Path, PathBuf};

/// Includes nested deeper than this are not followed (also ends loops).
const MAX_INCLUDE_DEPTH: usize = 12;

/// One section of the configuration: the hosts it is for and what it sets.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Block {
    patterns: Vec<String>,
    /// (keyword in lower case, arguments as written).
    settings: Vec<(String, String)>,
    file: PathBuf,
}

/// A host named in the configuration, with what applies to it.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct HostEntry {
    pub alias: String,
    /// `HostName`, else the alias itself.
    pub hostname: String,
    pub user: Option<String>,
    pub port: Option<u16>,
    pub proxy_jump: Option<String>,
    pub proxy_command: Option<String>,
    pub identity_files: Vec<String>,
    /// The configuration sets `ServerAliveInterval` (Cosmo adds none then).
    pub keepalive: bool,
    /// `GSSAPIAuthentication yes`.
    pub gssapi: bool,
    /// The file whose `Host` line names the alias.
    pub source: PathBuf,
}

/// `~/.ssh/config`.
pub fn user_config() -> Option<PathBuf> {
    crate::home::dir().map(|h| h.join(".ssh").join("config"))
}

fn user_ssh_dir() -> PathBuf {
    crate::home::dir().unwrap_or_default().join(".ssh")
}

/// A line as (keyword in lower case, arguments); `None` for comments and
/// blank lines.
fn keyword_line(line: &str) -> Option<(String, String)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let cut = line.find(|c: char| c == '=' || c.is_whitespace()).unwrap_or(line.len());
    let (keyword, rest) = line.split_at(cut);
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=').map(str::trim_start).unwrap_or(rest);
    Some((keyword.to_ascii_lowercase(), rest.trim_end().to_string()))
}

/// The arguments of a line: split at white space, double quotes keep a
/// group together (and are dropped).
pub fn words(args: &str) -> Vec<String> {
    let mut out = vec![];
    let mut current: Option<String> = None;
    let mut quoted = false;
    for c in args.chars() {
        if c == '"' {
            quoted = !quoted;
            current.get_or_insert_with(String::new);
        } else if c.is_whitespace() && !quoted {
            out.extend(current.take());
        } else {
            current.get_or_insert_with(String::new).push(c);
        }
    }
    out.extend(current);
    out
}

/// `pattern` (with `*` for any run and `?` for one character) matches
/// `name`, ignoring ASCII case.
pub fn glob(pattern: &str, name: &str) -> bool {
    let p: Vec<char> = pattern.chars().map(|c| c.to_ascii_lowercase()).collect();
    let n: Vec<char> = name.chars().map(|c| c.to_ascii_lowercase()).collect();
    let (mut i, mut j) = (0, 0);
    // Where the last `*` was, and how much of `name` it has taken so far.
    let mut star: Option<(usize, usize)> = None;
    while j < n.len() {
        if i < p.len() && (p[i] == '?' || p[i] == n[j]) {
            i += 1;
            j += 1;
        } else if i < p.len() && p[i] == '*' {
            star = Some((i, j));
            i += 1;
        } else if let Some((si, sj)) = star {
            i = si + 1;
            j = sj + 1;
            star = Some((si, sj + 1));
        } else {
            return false;
        }
    }
    p[i..].iter().all(|c| *c == '*')
}

/// A `Host` line's patterns select `alias`: one plain pattern matches and
/// no `!` pattern does.
pub fn block_matches(patterns: &[String], alias: &str) -> bool {
    let (negated, plain): (Vec<&String>, Vec<&String>) = patterns.iter().partition(|p| p.starts_with('!'));
    negated.iter().all(|p| !glob(&p[1..], alias)) && plain.iter().any(|p| glob(p, alias))
}

/// The files an `Include` argument names: `~` is the home folder, a
/// relative path is under `base`, a `*` or `?` in the last part matches
/// files of that folder (in name order).
fn include_targets(arg: &str, base: &Path) -> Vec<PathBuf> {
    let home = || crate::home::dir().unwrap_or_default();
    let path = match arg.strip_prefix('~') {
        Some("") => home(),
        Some(rest) if rest.starts_with(['/', '\\']) => home().join(&rest[1..]),
        _ if Path::new(arg).is_absolute() => PathBuf::from(arg),
        _ => base.join(arg),
    };
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().into_owned()) else { return vec![] };
    if !name.contains(['*', '?']) {
        return vec![path];
    }
    let Some(dir) = path.parent() else { return vec![] };
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut found: Vec<PathBuf> = entries.flatten().map(|e| e.path()).filter(|p| p.is_file() && p.file_name().is_some_and(|f| glob(&name, &f.to_string_lossy()))).collect();
    found.sort();
    found
}

/// The reader's state while it goes through the files.
struct Reader<'a> {
    base: &'a Path,
    blocks: Vec<Block>,
    /// Inside a `Match` section: lines are skipped until the next `Host`.
    skipping: bool,
}

impl Reader<'_> {
    fn read(&mut self, file: &Path, depth: usize) {
        if depth > MAX_INCLUDE_DEPTH {
            return;
        }
        let Ok(text) = std::fs::read_to_string(file) else { return };
        for (keyword, args) in text.lines().filter_map(keyword_line) {
            match keyword.as_str() {
                "host" => {
                    self.skipping = false;
                    self.blocks.push(Block { patterns: words(&args), settings: vec![], file: file.to_path_buf() });
                }
                "match" => self.skipping = true,
                "include" => {
                    for target in words(&args).iter().flat_map(|a| include_targets(a, self.base)) {
                        self.read(&target, depth + 1);
                    }
                }
                _ if self.skipping => {}
                _ => {
                    if let Some(b) = self.blocks.last_mut() {
                        b.settings.push((keyword, args));
                    }
                }
            }
        }
    }
}

/// The configuration at `path` as sections, `Include`s read in place
/// (relative ones under `include_base`). A missing file gives nothing.
pub fn parse_file_in(path: &Path, include_base: &Path) -> Vec<Block> {
    // What comes before the first `Host` applies to every host.
    let everyone = Block { patterns: vec!["*".into()], settings: vec![], file: path.to_path_buf() };
    let mut reader = Reader { base: include_base, blocks: vec![everyone], skipping: false };
    reader.read(path, 0);
    reader.blocks.retain(|b| !b.patterns.is_empty());
    reader.blocks
}

/// [`parse_file_in`] for a file of the user's (includes under `~/.ssh`).
pub fn parse_file(path: &Path) -> Vec<Block> {
    parse_file_in(path, &user_ssh_dir())
}

/// `HostName` with its tokens: `%h` is the alias, `%%` a percent sign.
fn expand_hostname(value: &str, alias: &str) -> String {
    let mut out = String::new();
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match (c, chars.clone().next()) {
            ('%', Some('h')) => {
                out.push_str(alias);
                chars.next();
            }
            ('%', Some('%')) => {
                out.push('%');
                chars.next();
            }
            _ => out.push(c),
        }
    }
    out
}

/// What applies to `alias`, the way `ssh` would see it.
pub fn resolve(blocks: &[Block], alias: &str) -> HostEntry {
    let mut e = HostEntry { alias: alias.to_string(), ..HostEntry::default() };
    let mut hostname: Option<String> = None;
    let mut proxy_set = false;
    let mut source: Option<&Path> = None;
    for block in blocks.iter().filter(|b| block_matches(&b.patterns, alias)) {
        if source.is_none() && block.patterns.iter().any(|p| p.eq_ignore_ascii_case(alias)) {
            source = Some(&block.file);
        }
        for (keyword, args) in &block.settings {
            let first = words(args).into_iter().next().unwrap_or_default();
            let none = first.eq_ignore_ascii_case("none");
            match keyword.as_str() {
                "hostname" => {
                    hostname.get_or_insert(first);
                }
                "user" => {
                    e.user.get_or_insert(first);
                }
                "port" => {
                    if e.port.is_none() {
                        e.port = first.parse().ok();
                    }
                }
                "proxyjump" | "proxycommand" if !proxy_set => {
                    proxy_set = true;
                    let value = (!none).then(|| args.clone());
                    if keyword == "proxyjump" { e.proxy_jump = value } else { e.proxy_command = value }
                }
                "identityfile" if !first.is_empty() => e.identity_files.push(first),
                "serveraliveinterval" => e.keepalive = true,
                "gssapiauthentication" => e.gssapi = e.gssapi || first.eq_ignore_ascii_case("yes"),
                _ => {}
            }
        }
    }
    e.hostname = hostname.map_or_else(|| alias.to_string(), |h| expand_hostname(&h, alias));
    e.source = source.map(Path::to_path_buf).unwrap_or_default();
    e
}

/// Every host a `Host` line names by itself (no wildcard, no `!`), in the
/// order of the files, once, with what applies to it.
pub fn hosts(blocks: &[Block]) -> Vec<HostEntry> {
    let mut seen: Vec<String> = vec![];
    for p in blocks.iter().flat_map(|b| b.patterns.iter()) {
        if !p.contains(['*', '?', '!']) && !seen.iter().any(|s| s.eq_ignore_ascii_case(p)) {
            seen.push(p.clone());
        }
    }
    seen.iter().map(|alias| resolve(blocks, alias)).collect()
}

/// The user's hosts. Reads files.
pub fn user_hosts() -> Vec<HostEntry> {
    user_config().map(|p| hosts(&parse_file(&p))).unwrap_or_default()
}

/// What the user's configuration says for `alias` (a name it does not
/// know stands for itself). Reads files.
pub fn user_resolve(alias: &str) -> HostEntry {
    let blocks = user_config().map(|p| parse_file(&p)).unwrap_or_default();
    resolve(&blocks, alias)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-sshconf-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn put(dir: &Path, name: &str, text: &str) -> PathBuf {
        let p = dir.join(name);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, text).unwrap();
        p
    }

    #[test]
    fn hosts_and_what_applies_to_them() {
        let d = folder("hosts");
        let text = "\
# global settings first
ServerAliveInterval 30
User everyone

Host build b1
    HostName build.internal
    User   deploy
    Port = 2200
    IdentityFile ~/.ssh/build_key
    IdentityFile ~/.ssh/fallback

Host *.lab !secret.lab
    User labuser

Host edge
    HostName=%h.example.net
    ProxyCommand none
    ProxyJump jump.example.net
Match exec \"true\"
    User matched
Host jump.example.net
    GSSAPIAuthentication yes
";
        let cfg = put(&d, "config", text);
        let blocks = parse_file_in(&cfg, &d);
        let found = hosts(&blocks);
        let names: Vec<&str> = found.iter().map(|h| h.alias.as_str()).collect();
        assert_eq!(names, ["build", "b1", "edge", "jump.example.net"]);
        let build = &found[0];
        assert_eq!(build.hostname, "build.internal");
        assert_eq!(build.user.as_deref(), Some("everyone"), "the global value came first");
        assert_eq!(build.port, Some(2200));
        assert_eq!(build.identity_files, ["~/.ssh/build_key", "~/.ssh/fallback"]);
        assert!(build.keepalive);
        assert_eq!(build.source, cfg);
        let edge = &found[2];
        assert_eq!(edge.hostname, "edge.example.net");
        assert_eq!((edge.proxy_jump.as_deref(), edge.proxy_command.as_deref()), (None, None), "`none` came first and wins");
        assert!(found[3].gssapi);
        assert_eq!(found[3].user.as_deref(), Some("everyone"), "the Match section's lines are left out");
        let lab = resolve(&blocks, "a.lab");
        assert_eq!((lab.hostname.as_str(), lab.user.as_deref()), ("a.lab", Some("everyone")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn first_value_wins_and_proxies_compete() {
        let d = folder("order");
        let cfg = put(&d, "config", "Host gw\n  ProxyJump bastion\n  ProxyCommand ssh -W %h:%p other\n  User first\nHost *\n  User second\n  Port 22\n");
        let gw = resolve(&parse_file_in(&cfg, &d), "gw");
        assert_eq!(gw.proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(gw.proxy_command, None);
        assert_eq!((gw.user.as_deref(), gw.port), (Some("first"), Some(22)));
        let unknown = resolve(&parse_file_in(&cfg, &d), "nowhere");
        assert_eq!((unknown.hostname.as_str(), unknown.user.as_deref()), ("nowhere", Some("second")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn includes_are_read_in_place() {
        let d = folder("include");
        put(&d, "conf.d/10-a.conf", "Host alpha\n  HostName a.example\n");
        put(&d, "conf.d/20-b.conf", "Host beta\n  User bee\n");
        put(&d, "conf.d/notes.txt", "Host ignored\n");
        put(&d, "later", "Host gamma\n");
        put(&d, "loop", "Include loop\nHost looped\n");
        let cfg = put(&d, "config", "Include conf.d/*.conf\nHost first\n  User one\nMatch all\n  Include later\nHost last\nInclude loop\n");
        let found = hosts(&parse_file_in(&cfg, &d));
        let names: Vec<&str> = found.iter().map(|h| h.alias.as_str()).collect();
        assert_eq!(names, ["alpha", "beta", "first", "gamma", "last", "looped"]);
        assert_eq!(found[0].hostname, "a.example");
        assert_eq!(found[1].user.as_deref(), Some("bee"));
        assert!(parse_file_in(&d.join("missing"), &d).iter().all(|b| b.settings.is_empty()));
        assert!(hosts(&parse_file_in(&d.join("missing"), &d)).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn lines_words_and_patterns() {
        assert_eq!(keyword_line("  HostName = h.example "), Some(("hostname".into(), "h.example".into())));
        assert_eq!(keyword_line("Port=22"), Some(("port".into(), "22".into())));
        assert_eq!(keyword_line("USER\tme"), Some(("user".into(), "me".into())));
        assert_eq!(keyword_line("   # note"), None);
        assert_eq!(keyword_line(""), None);
        assert_eq!(words(r#"a "b c"  d """#), ["a", "b c", "d", ""]);
        assert!(glob("*.example.com", "WWW.Example.com"));
        assert!(glob("web?", "web1") && !glob("web?", "web10"));
        assert!(glob("*", "") && glob("a*b*c", "aXXbYYc") && !glob("a*b*c", "aXXbYY"));
        assert!(block_matches(&["*".into(), "!secret".into()], "box"));
        assert!(!block_matches(&["*".into(), "!secret".into()], "SECRET"));
        assert!(!block_matches(&["!only-negative".into()], "other"), "a negation alone selects nothing");
        assert_eq!(expand_hostname("%h.lan%%", "pi"), "pi.lan%");
    }
}
