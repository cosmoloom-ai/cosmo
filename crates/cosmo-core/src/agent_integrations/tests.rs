use super::*;

fn scratch_home() -> PathBuf {
    let d = std::env::temp_dir().join(crate::model::new_id("cosmo-integ-home"));
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[test]
fn every_file_names_itself_and_stays_out_of_other_terminals() {
    for t in Target::all() {
        assert_eq!(tag_of(t.file_text()), Some((t.label().to_string(), VERSION)), "{}", t.label());
        let text = t.file_text();
        assert!(text.contains("COSMO_PANE_ID") && text.contains("COSMO_ENV"), "{} checks it runs in a Cosmo terminal", t.label());
    }
    assert_eq!(Target::for_agent("kilocode"), Some(Target::Kilo));
    assert_eq!(Target::for_agent("opencode2"), Some(Target::OpenCode));
    assert_eq!(Target::for_agent("claude_code"), None);
    assert_eq!(Target::parse(" Kimi-Code "), Some(Target::Kimi));
    assert!(!Target::Grok.reports_state() && Target::Pi.reports_state());
    // The first version's tag is still read.
    assert_eq!(tag_of("#!/bin/sh\n# COSMO_INTEGRATION_ID=kimi\n# COSMO_INTEGRATION_VERSION=1\n"), Some(("kimi".into(), 1)));
    assert_eq!(tag_of("echo mine\n"), None);
}

#[test]
fn an_agent_that_is_not_installed_gets_nothing() {
    let root = scratch_home();
    let h = Home::at(&root);
    for t in Target::all() {
        assert_eq!(status(t, &h), Status::NoAgent);
        assert!(install(t, &h).is_err());
    }
    assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0, "nothing was created");
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn plugins_install_update_and_go_away() {
    let root = scratch_home();
    std::fs::create_dir_all(root.join(".pi/agent")).unwrap();
    std::fs::create_dir_all(root.join("xdg/kilo")).unwrap();
    let oc = root.join("oc");
    std::fs::create_dir_all(&oc).unwrap();
    let h = Home::at(&root).with_var("OPENCODE_CONFIG_DIR", &oc.display().to_string()).with_var("XDG_CONFIG_HOME", "~/xdg");
    for t in [Target::Pi, Target::Kilo, Target::OpenCode] {
        assert_eq!(status(t, &h), Status::Missing);
        assert_eq!(install(t, &h).unwrap(), vec![t.main_file(&h)]);
        assert_eq!(status(t, &h), Status::Installed);
    }
    assert!(oc.join("plugins/cosmo-agent-state.js").is_file());
    assert!(root.join("xdg/kilo/plugin/cosmo-agent-state.js").is_file(), "XDG_CONFIG_HOME with ~");
    // A copy from the first integration version reads as outdated.
    std::fs::write(Target::Pi.main_file(&h), "// COSMO_INTEGRATION_ID=pi\n// COSMO_INTEGRATION_VERSION=1\n").unwrap();
    assert_eq!(status(Target::Pi, &h), Status::Outdated { installed: 1 });
    install(Target::Pi, &h).unwrap();
    assert_eq!(status(Target::Pi, &h), Status::Installed);
    // The user's own file of that name is never removed.
    let own = Target::Kilo.main_file(&h);
    std::fs::write(&own, "// my plugin\n").unwrap();
    assert_eq!(status(Target::Kilo, &h), Status::Missing);
    assert!(uninstall(Target::Kilo, &h).unwrap().is_empty());
    assert!(own.is_file());
    for t in [Target::Pi, Target::OpenCode] {
        assert_eq!(uninstall(t, &h).unwrap(), vec![t.main_file(&h)]);
        assert_eq!(status(t, &h), Status::Missing);
    }
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn kimi_hooks_live_in_a_removable_block() {
    let root = scratch_home();
    let h = Home::at(&root);
    let dir = root.join(".kimi-code");
    std::fs::create_dir_all(&dir).unwrap();
    let theirs = "default_model = \"k2\"\n\n[[hooks]]\nevent = \"Stop\"\ncommand = \"notify-send done\"\n";
    std::fs::write(dir.join("config.toml"), theirs).unwrap();
    install(Target::Kimi, &h).unwrap();
    let cfg = std::fs::read_to_string(dir.join("config.toml")).unwrap();
    assert!(cfg.starts_with(theirs.trim_end()), "the user's part comes first, untouched");
    assert!(cfg.contains(BLOCK_START) && cfg.contains(BLOCK_END));
    assert_eq!(cfg.matches("[[hooks]]").count(), 1 + KIMI_HOOKS.len());
    let parsed: toml::Value = toml::from_str(&cfg).unwrap();
    assert_eq!(parsed["hooks"][0]["command"].as_str(), Some("notify-send done"));
    let ask = parsed["hooks"].as_array().unwrap().iter().find(|x| x["event"].as_str() == Some("PreToolUse")).unwrap();
    assert_eq!(ask["matcher"].as_str(), Some("^AskUserQuestion$"));
    assert!(ask["command"].as_str().unwrap().ends_with(" blocked"));
    assert!(dir.join("config.toml.cosmo-backup").is_file());
    install(Target::Kimi, &h).unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("config.toml")).unwrap(), cfg, "installing twice changes nothing");
    assert_eq!(status(Target::Kimi, &h), Status::Installed);
    uninstall(Target::Kimi, &h).unwrap();
    assert_eq!(std::fs::read_to_string(dir.join("config.toml")).unwrap(), theirs);
    assert!(!Target::Kimi.main_file(&h).exists());
    // A block written by the first version comes out as well.
    let old = format!("{theirs}\n{}\n[[hooks]]\nevent = \"Stop\"\ncommand = \"x\"\n{}\n", OLD_BLOCK.0, OLD_BLOCK.1);
    assert_eq!(kimi_without_block(&old).unwrap(), theirs);
    assert_eq!(kimi_without_block("plain = 1\n").unwrap(), "plain = 1\n");
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn a_kimi_config_cosmo_cannot_read_or_end_is_left_alone() {
    let root = scratch_home();
    let h = Home::at(&root);
    let dir = root.join(".kimi-code");
    std::fs::create_dir_all(&dir).unwrap();
    let config = dir.join("config.toml");
    // A block whose end line was deleted: removing it would take the rest too.
    let cut = format!("a = 1\n{BLOCK_START}\n[[hooks]]\nevent = \"Stop\"\n\n[mine]\nkeep = true\n");
    std::fs::write(&config, &cut).unwrap();
    assert!(kimi_without_block(&cut).is_err());
    assert!(uninstall(Target::Kimi, &h).is_err());
    assert!(install(Target::Kimi, &h).is_err());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), cut);
    // Not UTF-8: an error, never taken as an empty file.
    std::fs::write(&config, b"a = \"\xff\"\n").unwrap();
    assert!(install(Target::Kimi, &h).is_err());
    assert_eq!(std::fs::read(&config).unwrap(), b"a = \"\xff\"\n");
    // Invalid TOML would stay invalid with the block: refused.
    std::fs::write(&config, "a = [\n").unwrap();
    assert!(install(Target::Kimi, &h).is_err());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), "a = [\n");
    // A config that is a folder can't be read either.
    std::fs::remove_file(&config).unwrap();
    std::fs::create_dir_all(&config).unwrap();
    assert!(install(Target::Kimi, &h).is_err());
    std::fs::remove_dir_all(&root).ok();
}

#[cfg(unix)]
#[test]
fn a_linked_kimi_config_stays_a_link_and_keeps_its_mode() {
    use std::os::unix::fs::PermissionsExt;
    let root = scratch_home();
    let h = Home::at(&root);
    let dir = root.join(".kimi-code");
    std::fs::create_dir_all(&dir).unwrap();
    let real = root.join("dotfiles-kimi.toml");
    std::fs::write(&real, "default_model = \"k2\"\n").unwrap();
    std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o640)).unwrap();
    std::os::unix::fs::symlink(&real, dir.join("config.toml")).unwrap();
    install(Target::Kimi, &h).unwrap();
    assert!(std::fs::symlink_metadata(dir.join("config.toml")).unwrap().file_type().is_symlink());
    assert!(std::fs::read_to_string(&real).unwrap().contains(BLOCK_START));
    assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o640);
    uninstall(Target::Kimi, &h).unwrap();
    assert_eq!(std::fs::read_to_string(&real).unwrap(), "default_model = \"k2\"\n");
    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn grok_gets_a_hooks_file_of_its_own() {
    let root = scratch_home();
    let h = Home::at(&root).with_var("GROK_HOME", &root.join("g").display().to_string());
    std::fs::create_dir_all(root.join("g/hooks")).unwrap();
    std::fs::write(root.join("g/hooks/user.json"), "{}").unwrap();
    install(Target::Grok, &h).unwrap();
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(root.join("g/hooks/cosmo.json")).unwrap()).unwrap();
    let hook = &v["hooks"]["SessionStart"][0]["hooks"][0];
    assert_eq!(hook["type"], "command");
    assert!(hook["command"].as_str().unwrap().ends_with(" session"));
    assert_eq!(status(Target::Grok, &h), Status::Installed);
    uninstall(Target::Grok, &h).unwrap();
    assert!(!root.join("g/hooks/cosmo.json").exists());
    assert!(root.join("g/hooks/user.json").is_file(), "the user's hooks stay");
    std::fs::remove_dir_all(&root).ok();
}
