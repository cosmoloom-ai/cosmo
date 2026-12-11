//! AI action recipes (Settings → Git & Source Control → Action
//! recipes): for each Source Control AI action — commit message, pull
//! request details, Fix with AI, Resolve with AI, Fix broken checks,
//! review comment fixes — the agent, model, effort and prompt template,
//! as the global default or as this repository's own override. The
//! template's variables are listed under it; a note names the repositories
//! that override the global recipe. Stored by `cosmo_core::sc_ai::Recipes`.

use super::ChangesPanel;
use crate::ui::*;
use cosmo_core::providers::{AgentKind, Effort};
use cosmo_core::sc_ai::{Action, Recipe, Recipes};
use gpui_kit::*;

pub(super) struct RecipeEdit {
    pub action: Action,
    /// Editing this repository's override instead of the global recipe.
    pub repo: bool,
    pub agent: Option<AgentKind>,
    pub effort: Option<Effort>,
    /// The model and template as typed; a count that moves when Rust sets
    /// them (the fields follow).
    pub model: String,
    pub template: String,
    pub rev: u64,
    pub all: Recipes,
    pub agent_menu: bool,
}

impl ChangesPanel {
    pub(super) fn open_recipes(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.recipes = Some(RecipeEdit { action: Action::CommitMessage, repo: false, agent: None, effort: None, model: String::new(), template: String::new(), rev: 0, all: Recipes::load(), agent_menu: false });
        self.scm_close_menu();
        self.load_recipe(window, cx);
    }

    /// Show the chosen action and scope's recipe in the fields.
    pub(super) fn load_recipe(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let root = self.root.clone();
        let Some(e) = self.recipes.as_mut() else { return };
        let r = if e.repo { root.as_deref().and_then(|r| e.all.repo(r, e.action)).cloned().unwrap_or_default() } else { e.all.global.get(&e.action).cloned().unwrap_or_default() };
        e.agent = r.agent;
        e.effort = r.effort;
        let _ = window;
        e.model = r.model.unwrap_or_default();
        e.template = r.template.unwrap_or_default();
        e.rev += 1;
        cx.notify();
    }

    pub(super) fn save_recipe(&mut self, cx: &mut Context<Self>) {
        let root = self.root.clone();
        let Some(e) = self.recipes.as_mut() else { return };
        let model = e.model.trim().to_string();
        let template = e.template.clone();
        let r = Recipe { agent: e.agent, model: Some(model).filter(|m| !m.is_empty()), effort: e.effort, template: Some(template).filter(|t| !t.trim().is_empty()) };
        match (e.repo, root.as_deref()) {
            (true, Some(root)) => e.all.set_repo(root, e.action, r),
            _ => e.all.set_global(e.action, r),
        }
        let res = e.all.save();
        match res {
            Ok(()) => self.toast(t("recipe.saved"), false, cx),
            Err(err) => self.toast(format!("{err:#}"), true, cx),
        }
        cx.notify();
    }
}
