//! `cosmo sparse`: sparse-checkout presets (named directory lists
//! per repository) from the command line, and applying one to a worktree.

use anyhow::{Result, anyhow, bail};
use cosmo_core::sparse;
use cosmo_core::worktree_meta;
use std::path::PathBuf;

pub const HELP: &str = "  cosmo sparse list                         the repository's sparse-checkout presets
  cosmo sparse save NAME DIR... [--id ID]   save a preset (repository-relative folders)
  cosmo sparse delete ID|NAME               delete a preset
  cosmo sparse apply ID|NAME [--worktree PATH]
                                            check out only the preset's folders in a worktree
  cosmo sparse show [--worktree PATH]       the folders a worktree checks out
  cosmo sparse off [--worktree PATH]        check out everything again
";

fn value(rest: &[String], flag: &str) -> Option<String> {
    let i = rest.iter().position(|a| a == flag)?;
    rest.get(i + 1).cloned()
}

/// Arguments without the `--flag value` pairs.
fn plain(rest: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut skip = false;
    for a in rest {
        if skip {
            skip = false;
            continue;
        }
        if a.starts_with("--") {
            skip = true;
            continue;
        }
        out.push(a.clone());
    }
    out
}

/// The worktree (`--worktree`, else the current folder's) and its
/// repository's main checkout.
fn target(rest: &[String]) -> Result<(PathBuf, PathBuf)> {
    let start = match value(rest, "--worktree") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_dir()?,
    };
    let wt = worktree_meta::worktree_of(&start).ok_or_else(|| anyhow!("{} is not in a git worktree", start.display()))?;
    let main = worktree_meta::main_checkout(&wt).unwrap_or_else(|| wt.clone());
    Ok((wt, main))
}

pub fn run(rest: &[String]) -> Result<()> {
    let args = plain(rest);
    // `apply` and `off` change the checkout on request: git runs for them
    // (finding the worktree too) even in a workspace not trusted; the
    // reads run only where Cosmo may read git by itself.
    let asked = matches!(args.first().map(String::as_str), Some("apply" | "off" | "disable"));
    cosmo_core::git::asked_if(asked, || run_in(rest, &args))
}

fn run_in(rest: &[String], args: &[String]) -> Result<()> {
    let (wt, repo) = target(rest)?;
    match args.first().map(String::as_str) {
        None | Some("list" | "ls") => {
            let presets = sparse::list(&repo);
            if presets.is_empty() {
                println!("No sparse-checkout presets. Save one with `cosmo sparse save NAME DIR...`.");
            }
            for p in presets {
                println!("{}  {}  {}", p.id, p.name, p.directories.join(", "));
            }
            Ok(())
        }
        Some("save" | "add") => {
            let Some(name) = args.get(1) else { bail!("usage: cosmo sparse save NAME DIR... [--id ID]") };
            let dirs = args[2..].join("\n");
            let p = sparse::save(&repo, value(rest, "--id").as_deref(), name, &dirs)?;
            println!("Saved {} ({}): {}", p.name, p.id, p.directories.join(", "));
            Ok(())
        }
        Some("delete" | "rm") => {
            let Some(key) = args.get(1) else { bail!("usage: cosmo sparse delete ID|NAME") };
            let p = sparse::find(&repo, key).ok_or_else(|| anyhow!("no preset {key}"))?;
            sparse::delete(&repo, &p.id)?;
            println!("Deleted {}.", p.name);
            Ok(())
        }
        Some("apply") => {
            let Some(key) = args.get(1) else { bail!("usage: cosmo sparse apply ID|NAME [--worktree PATH]") };
            let p = sparse::find(&repo, key).ok_or_else(|| anyhow!("no preset {key}"))?;
            sparse::apply(&wt, &p.directories)?;
            println!("{} now checks out {}.", wt.display(), p.directories.join(", "));
            Ok(())
        }
        Some("show") => {
            match sparse::current(&wt) {
                Some(dirs) => println!("{}", dirs.join("\n")),
                None => println!("{} checks out everything.", wt.display()),
            }
            Ok(())
        }
        Some("off" | "disable") => {
            sparse::disable(&wt)?;
            println!("{} checks out everything again.", wt.display());
            Ok(())
        }
        Some(other) => bail!("unknown sparse command `{other}`. Run `cosmo help`."),
    }
}
