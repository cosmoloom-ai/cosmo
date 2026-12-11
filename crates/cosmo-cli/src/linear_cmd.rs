//! `cosmo linear`: Linear for agents — connect with a
//! personal API token (read from stdin, kept in the OS keychain), list and
//! search issues, read one with its comments, the teams with their states
//! and members, and the writes (status, assignee, priority, comment, new
//! issue). `--current` is the Linear issue linked to this worktree.

use crate::{Ctx, Usage, json_mode, opt, print_json};
use anyhow::{Result, anyhow, bail};
use cosmo_core::integrations::{self as integ, Connection, Credential, Keychain, Provider, Ureq, linear};
use serde_json::json;

pub const HELP: &str = "  printf %s \"$LINEAR_API_KEY\" | cosmo linear connect
                                     save a personal API token (verified first) in the OS keychain
  cosmo linear list [--filter assigned|created|open|completed] [--team KEY] [--limit N]
  cosmo linear search <text> [--limit N]
  cosmo linear issue <ID|--current>  an issue with its description and comments
  cosmo linear team list | states --team KEY | members --team KEY
  cosmo linear status set <ID|--current> --to \"In Progress\"
  cosmo linear assignee set <ID|--current> --me | --user NAME | --none
  cosmo linear priority set <ID|--current> --to urgent|high|medium|low|none
  cosmo linear comment add <ID|--current> --body TEXT
  cosmo linear create --team KEY --title TEXT [--description TEXT] [--priority P]
  cosmo linear branch <ID|--current> Linear's suggested branch name for the issue
";

fn usage() -> anyhow::Error {
    anyhow!(Usage(format!("usage:\n{HELP}")))
}

fn client_token() -> Result<String> {
    integ::credential(&Keychain, Provider::Linear).map(|c| c.secret).map_err(|e| anyhow!(e.message()))
}

/// Arguments without `--flag value` pairs and bare flags.
fn words(rest: &[String]) -> Vec<String> {
    let valued = ["--filter", "--team", "--limit", "--to", "--user", "--body", "--title", "--description", "--priority"];
    let mut out = vec![];
    let mut skip = false;
    for a in rest {
        if skip {
            skip = false;
        } else if valued.contains(&a.as_str()) {
            skip = true;
        } else if !a.starts_with("--") {
            out.push(a.clone());
        }
    }
    out
}

/// The issue named by the arguments: an identifier / URL, or `--current`
/// (the Linear link of this worktree).
fn issue_ref(c: &Ctx, rest: &[String], at: usize) -> Result<String> {
    if rest.iter().any(|a| a == "--current") {
        let cwd = std::env::current_dir()?;
        let links = cosmo_core::work_items::list(&c.store, &cwd);
        return links.into_iter().find(|r| r.source == cosmo_core::work_items::Source::Linear).map(|r| r.key).ok_or_else(|| anyhow!("no Linear issue is linked to this worktree; pass an issue id like ENG-123"));
    }
    let w = words(rest);
    let raw = w.get(at).ok_or_else(usage)?;
    linear::parse_identifier(raw).ok_or_else(|| anyhow!("not a Linear issue id: {raw}"))
}

fn print_issue_line(i: &linear::Issue) {
    let mut bits = vec![i.state_name().to_string()];
    if i.priority > 0 {
        bits.push(linear::priority_label(i.priority).to_string());
    }
    if !i.assignee_name().is_empty() {
        bits.push(i.assignee_name().to_string());
    }
    println!("{:<10} {}  [{}]", i.identifier, i.title, bits.into_iter().filter(|b| !b.is_empty()).collect::<Vec<_>>().join(", "));
}

pub fn run(c: &Ctx, rest: &[String]) -> Result<()> {
    let sub = rest.first().map(String::as_str).ok_or_else(usage)?;
    let args = &rest[1..];
    let limit = opt(args, "--limit").and_then(|v| v.parse().ok()).unwrap_or(25usize);
    match sub {
        "connect" => {
            let mut token = String::new();
            std::io::Read::read_to_string(&mut std::io::stdin(), &mut token)?;
            let token = token.trim().to_string();
            if token.is_empty() {
                bail!("pipe the token on stdin: printf %s \"$LINEAR_API_KEY\" | cosmo linear connect");
            }
            let cred = Credential { conn: Connection { provider: Some(Provider::Linear), ..Default::default() }, secret: token };
            let conn = integ::connect(&Ureq, &Keychain, &cred).map_err(|e| anyhow!(e.message()))?;
            if json_mode() {
                return print_json(&json!({ "connected": true, "account": conn.account }));
            }
            println!("Connected to Linear as {}.", conn.account);
            Ok(())
        }
        "list" | "list-issues" => {
            let filter = match opt(args, "--filter") {
                Some(f) => linear::Filter::parse(&f).ok_or_else(|| anyhow!(Usage("--filter takes assigned, created, open or completed".into())))?,
                None => linear::Filter::Assigned,
            };
            let token = client_token()?;
            let cl = linear::Client::new(&Ureq, &token);
            let team = match opt(args, "--team") {
                Some(t) => Some(cl.find_team(&t).map_err(|e| anyhow!(e.message()))?.id),
                None => None,
            };
            let page = cl.issues(filter, team.as_deref(), limit, None).map_err(|e| anyhow!(e.message()))?;
            if json_mode() {
                return print_json(&json!({ "issues": page.issues, "next": page.next }));
            }
            if page.issues.is_empty() {
                println!("No issues.");
            }
            page.issues.iter().for_each(print_issue_line);
            Ok(())
        }
        "search" => {
            let q = words(args).join(" ");
            if q.trim().is_empty() {
                return Err(usage());
            }
            let list = linear::Client::new(&Ureq, &client_token()?).search(&q, limit).map_err(|e| anyhow!(e.message()))?;
            if json_mode() {
                return print_json(&json!({ "issues": list }));
            }
            list.iter().for_each(print_issue_line);
            Ok(())
        }
        "issue" | "show" => {
            let id = issue_ref(c, args, 0)?;
            let d = linear::Client::new(&Ureq, &client_token()?).issue(&id).map_err(|e| anyhow!(e.message()))?;
            if json_mode() {
                return print_json(&json!({ "issue": d.issue, "description": d.description, "comments": d.comments, "branch": linear::branch_name(&d.issue) }));
            }
            println!("{} {}\n{}", d.issue.identifier, d.issue.title, d.issue.url);
            println!("Status: {}  Priority: {}  Assignee: {}", d.issue.state_name(), linear::priority_label(d.issue.priority), if d.issue.assignee_name().is_empty() { "—" } else { d.issue.assignee_name() });
            println!("Branch: {}", linear::branch_name(&d.issue));
            if !d.description.trim().is_empty() {
                println!("\n{}", d.description.trim());
            }
            for cm in &d.comments {
                println!("\n— {} ({})\n{}", cm.user.as_ref().map(|u| u.display_name.as_str()).unwrap_or(""), cm.created_at, cm.body.trim());
            }
            Ok(())
        }
        "branch" => {
            let id = issue_ref(c, args, 0)?;
            let d = linear::Client::new(&Ureq, &client_token()?).issue(&id).map_err(|e| anyhow!(e.message()))?;
            println!("{}", linear::branch_name(&d.issue));
            Ok(())
        }
        "team" | "teams" => {
            let cl = linear::Client::new(&Ureq, &client_token()?);
            match args.first().map(String::as_str).unwrap_or("list") {
                "list" => {
                    let teams = cl.teams().map_err(|e| anyhow!(e.message()))?;
                    if json_mode() {
                        return print_json(&json!({ "teams": teams }));
                    }
                    teams.iter().for_each(|t| println!("{:<8} {}", t.key, t.name));
                    Ok(())
                }
                which @ ("states" | "members") => {
                    let team = cl.find_team(&opt(args, "--team").ok_or_else(usage)?).map_err(|e| anyhow!(e.message()))?;
                    if which == "states" {
                        let s = cl.team_states(&team.id).map_err(|e| anyhow!(e.message()))?;
                        if json_mode() {
                            return print_json(&json!({ "states": s }));
                        }
                        s.iter().for_each(|x| println!("{:<20} {}", x.name, x.kind));
                    } else {
                        let m = cl.team_members(&team.id).map_err(|e| anyhow!(e.message()))?;
                        if json_mode() {
                            return print_json(&json!({ "members": m }));
                        }
                        m.iter().for_each(|x| println!("{:<20} {}", x.display_name, x.name));
                    }
                    Ok(())
                }
                _ => Err(usage()),
            }
        }
        "status" | "assignee" | "priority" | "comment" => {
            if args.first().map(String::as_str) != Some(if sub == "comment" { "add" } else { "set" }) {
                return Err(usage());
            }
            let id = issue_ref(c, args, 1)?;
            let cl = linear::Client::new(&Ureq, &client_token()?);
            let d = cl.issue(&id).map_err(|e| anyhow!(e.message()))?;
            let change = match sub {
                "status" => {
                    let to = opt(args, "--to").ok_or_else(usage)?;
                    let st = d.states.iter().find(|s| s.name.eq_ignore_ascii_case(&to) || s.id == to).ok_or_else(|| anyhow!("no state named {to}; states: {}", d.states.iter().map(|s| s.name.as_str()).collect::<Vec<_>>().join(", ")))?;
                    linear::Change { state: Some(st.id.clone()), ..Default::default() }
                }
                "assignee" => {
                    let who = if args.iter().any(|a| a == "--none") {
                        None
                    } else if args.iter().any(|a| a == "--me") {
                        Some(cl.viewer().map_err(|e| anyhow!(e.message()))?.id)
                    } else {
                        let name = opt(args, "--user").ok_or_else(usage)?;
                        Some(d.members.iter().find(|m| m.display_name.eq_ignore_ascii_case(&name) || m.name.eq_ignore_ascii_case(&name) || m.id == name).map(|m| m.id.clone()).ok_or_else(|| anyhow!("no team member named {name}"))?)
                    };
                    linear::Change { assignee: Some(who), ..Default::default() }
                }
                "priority" => {
                    let p = opt(args, "--to").and_then(|v| linear::parse_priority(&v)).ok_or_else(|| anyhow!(Usage("--to takes urgent, high, medium, low or none".into())))?;
                    linear::Change { priority: Some(p), ..Default::default() }
                }
                _ => {
                    let body = opt(args, "--body").filter(|b| !b.trim().is_empty()).ok_or_else(usage)?;
                    cl.comment(&d.issue.id, &body).map_err(|e| anyhow!(e.message()))?;
                    if json_mode() {
                        return print_json(&json!({ "ok": true, "issue": d.issue.identifier }));
                    }
                    println!("Commented on {}.", d.issue.identifier);
                    return Ok(());
                }
            };
            let out = cl.update(&d.issue.id, &change).map_err(|e| anyhow!(e.message()))?;
            if json_mode() {
                return print_json(&json!({ "ok": true, "issue": out }));
            }
            print_issue_line(&out);
            Ok(())
        }
        "create" | "save-issue" => {
            let cl = linear::Client::new(&Ureq, &client_token()?);
            let team = cl.find_team(&opt(args, "--team").ok_or_else(usage)?).map_err(|e| anyhow!(e.message()))?;
            let title = opt(args, "--title").filter(|t| !t.trim().is_empty()).ok_or_else(usage)?;
            let priority = opt(args, "--priority").map(|p| linear::parse_priority(&p).ok_or_else(|| anyhow!(Usage("--priority takes urgent, high, medium, low or none".into())))).transpose()?;
            let new = linear::NewIssue { team: team.id, title, description: opt(args, "--description").unwrap_or_default(), priority, ..Default::default() };
            let i = cl.create(&new).map_err(|e| anyhow!(e.message()))?;
            if json_mode() {
                return print_json(&json!({ "issue": i }));
            }
            println!("Created {} {}\n{}", i.identifier, i.title, i.url);
            Ok(())
        }
        "help" | "--help" | "-h" => {
            print!("{HELP}");
            Ok(())
        }
        _ => Err(usage()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_drop_flags_and_their_values() {
        let a: Vec<String> = ["set", "ENG-1", "--to", "In Progress", "--me"].iter().map(|s| s.to_string()).collect();
        assert_eq!(words(&a), ["set", "ENG-1"]);
    }
}
