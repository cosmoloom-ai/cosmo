//! Project › Skills: this project's plugins (built-in and its own) and
//! skills, and "Sync to project", which puts the active skills where every
//! agent reads them in this project after the plan was reviewed. Installing
//! skills and plugins for every project is in Settings → Skills / Plugins.
//!
//! Drawn by the UI script `ui/surfaces/skills.js`; this entity is its
//! controller (the fields are the script's: their text comes with the
//! callbacks that use it).

use super::{report, ws};
use crate::jsui;
use crate::places::natives::{self, on};
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::events::Domain;
use cosmo_core::plugins::{self, Plugin};
use cosmo_core::skill_places::{self, Action, Plan, Reason, Scope};
use cosmo_core::skills::{self, Skill, SkillSource};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::PathBuf;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Plugins,
    Skills,
}

/// A skill being written (a new one, or a workspace skill edited).
struct Edit {
    n: u64,
    name: String,
    description: String,
    body: String,
}

pub struct SkillsPage {
    state: Entity<AppState>,
    tab: Tab,
    plugins: Vec<Plugin>,
    skills: Vec<Skill>,
    selected: Option<String>,
    edit: Option<Edit>,
    edits: u64,
    /// Bumped after a plugin was made (its name field starts empty again).
    plugin_n: u64,
    /// Locations a project sync would change.
    project_pending: usize,
    /// Install review: the plan and the left-alone copies to replace.
    review: Option<(Plan, BTreeSet<PathBuf>)>,
    reviews: u64,
    focus: FocusHandle,
    watch: Watch,
    /// Moves on with every read of the plugins and skills: only the latest
    /// background read is kept.
    loads: u64,
    _subs: Vec<Subscription>,
}

/// When a Project page reads its files again. The app's revision moves on
/// every change in the project (constantly while agents edit code); a page
/// reads again only when its own domain moved, or when the app said files
/// changed with nothing moving on disk (it wrote some itself).
pub(super) struct Watch {
    domain: Domain,
    revision: u64,
    domains: [u64; Domain::ALL.len()],
}

impl Watch {
    pub(super) fn new(domain: Domain, s: &AppState) -> Self {
        Self { domain, revision: s.revision, domains: Domain::ALL.map(|d| s.domain(d)) }
    }

    /// Whether the page should read again since it last asked.
    pub(super) fn moved(&mut self, s: &AppState) -> bool {
        if s.revision == self.revision {
            return false;
        }
        let now = Self::new(self.domain, s);
        let i = Domain::ALL.iter().position(|d| *d == self.domain).unwrap_or(0);
        let moved = now.domains[i] != self.domains[i] || now.domains == self.domains;
        *self = now;
        moved
    }
}

#[derive(Serialize)]
struct PluginRow {
    id: String,
    name: String,
    version: String,
    description: String,
    built_in: bool,
    enabled: bool,
    locked: bool,
    skills: Vec<String>,
    hooks: usize,
}

#[derive(Serialize)]
struct SkillRow {
    name: String,
    description: String,
    src: String,
    tone: &'static str,
}

#[derive(Serialize)]
struct OpenSkill {
    name: String,
    description: String,
    body: String,
    editable: bool,
    references: Vec<String>,
}

#[derive(Serialize)]
struct EditProps {
    n: u64,
    name: String,
    description: String,
    body: String,
}

#[derive(Serialize)]
struct OpRow {
    skill: String,
    action: String,
    left: bool,
    on: bool,
    path: PathBuf,
}

#[derive(Serialize)]
struct Section {
    root: String,
    agents: String,
    rows: Vec<OpRow>,
    same: usize,
}

#[derive(Serialize)]
struct Review {
    n: u64,
    sections: Vec<Section>,
    pending: usize,
}

#[derive(Serialize)]
struct Props {
    tab: &'static str,
    plugins: Vec<PluginRow>,
    skills: Vec<SkillRow>,
    selected: Option<String>,
    open: Option<OpenSkill>,
    edit: Option<EditProps>,
    plugin_n: u64,
    pending: usize,
    review: Option<Review>,
}

#[derive(Deserialize)]
struct Name {
    name: Option<String>,
}

#[derive(Deserialize)]
struct Toggle {
    id: String,
    on: bool,
}

#[derive(Deserialize)]
struct Replace {
    path: PathBuf,
    on: bool,
}

#[derive(Deserialize)]
struct Written {
    name: String,
    description: String,
    body: String,
}

/// How a plan's destination root reads: `.agents/skills` in a project,
/// `~/.agents/skills` on this computer.
fn root_label(plan: &Plan, root: &std::path::Path) -> String {
    match (plan.scope, root.strip_prefix(&plan.base)) {
        (Scope::Project, Ok(rel)) => rel.display().to_string().replace('\\', "/"),
        (Scope::Global, Ok(rel)) => format!("~/{}", rel.display().to_string().replace('\\', "/")),
        _ => root.display().to_string(),
    }
}

fn action_label(a: Action) -> String {
    t(match a {
        Action::Install => "skills.act_install",
        Action::Update => "skills.act_update",
        Action::Link => "skills.act_link",
        Action::NoChange => "skills.act_none",
        Action::Remove => "skills.act_remove",
        Action::LeftAlone(Reason::Changed) => "skills.left_changed",
        Action::LeftAlone(Reason::Other) => "skills.left_other",
    })
}

/// The review as the script draws it: every location, the agents that read
/// it, and what happens to each skill there.
fn review_props(plan: &Plan, replace: &BTreeSet<PathBuf>, n: u64) -> Review {
    let mut sections = vec![];
    for d in &plan.destinations {
        let ops: Vec<_> = plan.at(d).collect();
        if ops.is_empty() {
            continue;
        }
        let same = ops.iter().filter(|o| o.action == Action::NoChange).count();
        let rows = ops
            .iter()
            .filter(|o| o.action != Action::NoChange)
            .map(|op| OpRow { skill: op.skill.clone(), action: action_label(op.action), left: matches!(op.action, Action::LeftAlone(_)), on: replace.contains(&op.path), path: op.path.clone() })
            .collect();
        sections.push(Section { root: root_label(plan, &d.root), agents: d.agents.join(", "), rows, same });
    }
    Review { n, sections, pending: plan.pending() + replace.len() }
}

impl SkillsPage {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        // Skills and plugins live under `.cosmo` (the design domain).
        let watch = Watch::new(Domain::Design, state.read(cx));
        let sub = cx.observe(&state, |this, state, cx| {
            if this.watch.moved(state.read(cx)) {
                this.refresh(cx);
            }
        });
        let focus = cx.focus_handle();
        natives::put_focus("skills", &focus);
        let mut this = Self {
            state,
            tab: Tab::Plugins,
            plugins: vec![],
            skills: vec![],
            selected: None,
            edit: None,
            edits: 0,
            plugin_n: 0,
            project_pending: 0,
            review: None,
            reviews: 0,
            focus,
            watch,
            loads: 0,
            _subs: vec![sub],
        };
        this.reload(cx);
        this.count_pending(cx);
        this
    }

    /// Read the plugins and skills now (the page changed them, or opened).
    fn reload(&mut self, cx: &mut Context<Self>) {
        self.loads += 1;
        if let Some(w) = ws(&self.state, cx) {
            self.plugins = plugins::load(&w.store);
            self.skills = plugins::active_skills(&w.store);
        }
        cx.notify();
    }

    /// Read them in the background (they changed on disk), so a page in a
    /// hidden tab never stalls the window; a newer read wins.
    fn refresh(&mut self, cx: &mut Context<Self>) {
        let Some(store) = ws(&self.state, cx).map(|w| w.store) else { return };
        self.loads += 1;
        let n = self.loads;
        let job = blocking(cx, move || (plugins::load(&store), plugins::active_skills(&store)));
        cx.spawn(async move |this, cx| {
            if let Some((plugins, skills)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if this.loads == n {
                        (this.plugins, this.skills) = (plugins, skills);
                        cx.notify();
                    }
                });
            }
        })
        .detach();
    }

    /// The skills changed (a plugin, a workspace skill): refresh Cosmo's own
    /// copies and the agent instructions, then see what a sync would change.
    /// The agents' folders change only after the user reviewed the plan.
    fn sync(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let res = skills::write_project_files(&w.store, &w.root, &plugins::active_skills(&w.store));
        report(&self.state, res, None, cx);
        self.count_pending(cx);
    }

    /// What syncing this project and updating this computer would change.
    fn count_pending(&mut self, cx: &mut Context<Self>) {
        let Some((root, skills)) = ws(&self.state, cx).map(|w| (w.root.clone(), plugins::active_skills(&w.store))) else { return };
        // Only a project whose agent folders already hold Cosmo's skills counts.
        let job = blocking(cx, move || skill_places::plan(Scope::Project, &root, &skills, skill_places::Mode::Update).pending());
        cx.spawn(async move |this, cx| {
            if let Some(n) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.project_pending = n;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// Plan putting the skills in this project's agent folders and show the
    /// plan; nothing is written until Apply.
    fn open_review(&mut self, cx: &mut Context<Self>) {
        let Some((root, skills)) = ws(&self.state, cx).map(|w| (w.root.clone(), plugins::active_skills(&w.store))) else { return };
        let job = blocking(cx, move || skill_places::plan(Scope::Project, &root, &skills, skill_places::Mode::Install));
        cx.spawn(async move |this, cx| {
            if let Some(plan) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.review = Some((plan, BTreeSet::new()));
                    this.reviews += 1;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn apply_review(&mut self, cx: &mut Context<Self>) {
        let Some((plan, replace)) = self.review.take() else { return };
        let Some((store, root, skills)) = ws(&self.state, cx).map(|w| (w.store.clone(), w.root.clone(), plugins::active_skills(&w.store))) else { return };
        let state = self.state.clone();
        let job = blocking(cx, move || {
            skills::write_project_files(&store, &root, &skills)?;
            skill_places::apply(&plan, &replace)
        });
        cx.notify();
        cx.spawn(async move |this, cx| {
            let Some(res) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                let msg = res.as_ref().ok().map(crate::overlays::extensions::applied_message);
                report(&state, res, msg, cx);
                this.count_pending(cx);
            });
        })
        .detach();
    }

    /// The review closed: the keyboard goes back to the page.
    fn close_review(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.review = None;
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn toggle_plugin(&mut self, id: String, on: bool, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        report(&self.state, plugins::set_enabled(&w.store, &id, on), None, cx);
        self.reload(cx);
        self.sync(cx);
    }

    fn new_plugin(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        if name.trim().is_empty() {
            return;
        }
        if let Some(id) = report(&self.state, plugins::scaffold(&w.store, &name), Some(t("plugins.created")), cx) {
            crate::ui::system::reveal(&w.store.plugins_dir().join(id).join("plugin.json"), cx);
        }
        self.plugin_n += 1;
        self.reload(cx);
    }

    fn edit_skill(&mut self, skill: Option<Skill>, cx: &mut Context<Self>) {
        let (name, description, body) = skill.map(|s| (s.name, s.description, s.body)).unwrap_or_default();
        self.edits += 1;
        self.edit = Some(Edit { n: self.edits, name, description, body });
        cx.notify();
    }

    fn save_skill(&mut self, w: Written, cx: &mut Context<Self>) {
        let Some(ws) = ws(&self.state, cx) else { return };
        if w.name.trim().is_empty() {
            return;
        }
        match report(&self.state, skills::save_workspace_skill(&ws.store, &w.name, &w.description, &w.body), Some(t("common.saved")), cx) {
            Some(name) => {
                self.selected = Some(name);
                self.edit = None;
            }
            // Kept as typed (the fields start from it again only on a new edit).
            None => {
                if let Some(e) = self.edit.as_mut() {
                    (e.name, e.description, e.body) = (w.name, w.description, w.body);
                }
            }
        }
        self.reload(cx);
        self.sync(cx);
    }

    fn delete_skill(&mut self, name: String, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        report(&self.state, skills::delete_workspace_skill(&w.store, &name), None, cx);
        self.selected = None;
        self.reload(cx);
        self.sync(cx);
    }

    fn props(&self) -> Props {
        let plugins = self
            .plugins
            .iter()
            .map(|pl| PluginRow {
                id: pl.manifest.id.clone(),
                name: pl.manifest.name.clone(),
                version: pl.manifest.version.clone(),
                description: pl.manifest.description.clone(),
                built_in: pl.built_in,
                enabled: pl.enabled,
                locked: pl.manifest.id == "cosmo-core",
                skills: pl.manifest.skills.clone(),
                hooks: pl.manifest.hooks.len(),
            })
            .collect();
        let skills = self
            .skills
            .iter()
            .map(|s| {
                let (src, tone) = match &s.source {
                    SkillSource::BuiltIn => (t("skills.src_builtin"), "accent"),
                    SkillSource::Workspace => (t("skills.src_workspace"), "info"),
                    SkillSource::Plugin(id) => (id.clone(), "neutral"),
                };
                SkillRow { name: s.name.clone(), description: s.description.clone(), src, tone }
            })
            .collect();
        let open = self.selected.as_ref().and_then(|n| self.skills.iter().find(|s| &s.name == n)).map(|s| OpenSkill {
            name: s.name.clone(),
            description: s.description.clone(),
            body: s.body.clone(),
            editable: s.source == SkillSource::Workspace,
            references: s.references.clone(),
        });
        Props {
            tab: if self.tab == Tab::Plugins { "plugins" } else { "skills" },
            plugins,
            skills,
            selected: self.selected.clone(),
            open,
            edit: self.edit.as_ref().map(|e| EditProps { n: e.n, name: e.name.clone(), description: e.description.clone(), body: e.body.clone() }),
            plugin_n: self.plugin_n,
            pending: self.project_pending,
            review: self.review.as_ref().map(|(plan, replace)| review_props(plan, replace, self.reviews)),
        }
    }
}

impl Render for SkillsPage {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        jsui::surface("skills", "skills-page")
            .props(self.props())
            .on("tab", on(&me, |this, p: Value, _, cx| {
                this.tab = if p.get("tab").and_then(|t| t.as_str()) == Some("skills") { Tab::Skills } else { Tab::Plugins };
                cx.notify();
            }))
            .on("select", on(&me, |this, p: Name, _, cx| {
                this.selected = p.name;
                this.edit = None;
                cx.notify();
            }))
            .on("plugin", on(&me, |this, p: Toggle, _, cx| this.toggle_plugin(p.id, p.on, cx)))
            .on("new_plugin", on(&me, |this, p: Name, _, cx| this.new_plugin(p.name.unwrap_or_default(), cx)))
            .on("edit", on(&me, |this, p: Name, _, cx| {
                let skill = p.name.and_then(|n| this.skills.iter().find(|s| s.name == n).cloned());
                this.edit_skill(skill, cx);
            }))
            .on("cancel", on(&me, |this, _: Value, _, cx| {
                this.edit = None;
                cx.notify();
            }))
            .on("save", on(&me, |this, p: Written, _, cx| this.save_skill(p, cx)))
            .on("delete", on(&me, |this, p: Name, _, cx| this.delete_skill(p.name.unwrap_or_default(), cx)))
            .on("settings", on(&me, |this, _: Value, _, cx| {
                this.state.update(cx, |s, cx| {
                    s.request(crate::state::UiRequest::Settings);
                    cx.notify();
                });
            }))
            .on("review", on(&me, |this, _: Value, _, cx| this.open_review(cx)))
            .on("review_close", on(&me, |this, _: Value, window, cx| this.close_review(window, cx)))
            .on("review_apply", on(&me, |this, _: Value, window, cx| {
                window.focus(&this.focus, cx);
                this.apply_review(cx);
            }))
            .on("replace", on(&me, |this, p: Replace, _, cx| {
                if let Some((_, set)) = this.review.as_mut() {
                    if p.on {
                        set.insert(p.path);
                    } else {
                        set.remove(&p.path);
                    }
                }
                cx.notify();
            }))
    }
}
