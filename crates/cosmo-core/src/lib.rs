//! Cosmo core: everything that is not UI.
//!
//! Layering (inner → outer): `model` → `store` → services (`memory`, `tasks`,
//! `inbox`, `crew`, `manifest`, `skills`, `plugins`, `pipeline`, `diagrams`)
//! → adapters (`providers`, `term`, `git`, `gh`) → `orchestrator`, which wires the
//! agent runtime and the message bus together. The UI crate depends on this
//! crate; this crate never depends on the UI.
//!
//! The `terminal` feature (default) adds the agent terminals (`term`, `vt`,
//! libghostty-vt), the plain shell terminals (`shells`) and the
//! `orchestrator`. The `cosmo` CLI builds without it.
//!
//! Change notifications are per domain ([`events`]); a file watcher
//! ([`watch`]) bumps them when `.cosmo/` or the repository changes on disk.
//! Slow work (git, gh, keychain, worktree setup) has background variants in
//! [`bg`] and [`worktrees`].

pub mod accounts;
pub mod agent_auth;
#[cfg(feature = "terminal")]
pub mod activity;
pub mod agent_integrations;
pub mod agent_report;
#[cfg(feature = "terminal")]
pub mod attention;
pub mod attribution;
pub mod checkpoints;
pub mod computer;
pub mod automations;
pub mod awake;
pub mod bg;
pub mod bus;
pub mod cleanup;
pub mod cli_path;
pub mod config;
pub mod contracts;
pub mod copy_mode;
pub mod control;
pub mod control_socket;
pub mod coordinator;
pub mod crew;
pub mod detect;
pub mod diagrams;
pub mod doctor;
pub mod editor_settings;
pub mod emulator;
pub mod events;
pub mod gates;
pub mod files;
pub mod foreground;
pub mod gh;
pub mod gh_actions;
pub mod git;
pub mod git_ops;
pub mod groups;
pub mod home;
pub mod pane_api;
pub mod perf;
pub mod i18n;
pub mod inbox;
#[cfg(feature = "terminal")]
pub mod inline_images;
pub mod integrations;
pub mod keybindings;
pub mod links;
pub mod manifest;
pub mod mcp;
pub mod memory;
pub mod merge_conflicts;
pub mod mermaid_parse;
pub mod model;
pub mod oneshot;
#[cfg(feature = "terminal")]
pub mod orchestrator;
pub mod panes;
pub mod pipeline;
pub mod plugin_catalog;
pub mod plugin_runtime;
pub mod plugins;
pub mod ports;
pub mod process;
pub mod project_env;
pub mod providers;
#[cfg(feature = "terminal")]
pub mod ptyd;
pub mod remote;
pub mod resources;
pub mod review_notes;
pub mod sc_ai;
pub mod screens;
pub mod screenshot;
pub mod search;
pub mod session;
#[cfg(feature = "terminal")]
pub mod shells;
#[cfg(feature = "terminal")]
pub mod shell_agents;
pub mod skill_places;
pub mod skills;
pub mod source_control;
pub mod sparse;
pub mod store;
pub mod tabs;
pub mod task_folders;
pub mod tasks;
pub mod tech;
pub mod term_settings;
pub mod term_themes;
#[cfg(feature = "terminal")]
pub mod term;
pub mod trust;
pub mod update;
pub mod user_plugins;
#[cfg(feature = "terminal")]
pub mod vt;
pub mod watch;
pub mod work_items;
pub mod workspace;
pub mod workspace_status;
pub mod open_in;
pub mod worktree_create;
pub mod worktree_meta;
pub mod worktree_setup;
pub mod worktrees;
pub mod yaml_lite;

pub use anyhow::{Result, anyhow, bail};
