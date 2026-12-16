//! Manifest: the engineering rules agents follow, picked per project type
//! (Web, Mobile, Desktop, Library, CLI, Embedded, FPGA, AI/ML), each rule
//! Required or Recommended. Web, Mobile and Desktop also fix the platform
//! every diagram, screen, requirement and task is made for. The first page
//! of the Plan (placed by `places::plan`). Optional: without a manifest agents work like a plain
//! editor. A workspace can hold several projects (folder + presets); agents
//! get the rules of the project their task touches. Nothing is enforced.

use super::skills::Watch;
use super::{report, ws};
use crate::jsui;
use crate::places::natives::{self, on};
use crate::state::AppState;
use crate::ui::*;
use cosmo_core::events::Domain;
use cosmo_core::manifest::{self, Group, Level, Manifest, Platform, Preset, Project, Scope};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub struct ManifestPage {
    state: Entity<AppState>,
    manifest: Manifest,
    scope: Scope,
    /// Presets ticked in the picker (applied with "Apply").
    pick: Vec<Preset>,
    /// The rule whose instructions and note are open.
    open: Option<&'static str>,
    /// The fields' text (the script's fields: the note of the open rule,
    /// the project's name and folders), and their round (`n`): a new round
    /// starts them from the manifest again.
    note: String,
    name: String,
    folder: String,
    fields_n: u64,
    suggested: Vec<Preset>,
    found: Option<Vec<manifest::scan::Suggestion>>,
    scanning: bool,
    watch: Watch,
    /// Moves on with every read of the manifest: only the latest is kept.
    loads: u64,
    _subs: Vec<Subscription>,
}

#[derive(Serialize)]
struct ScopeRow {
    title: String,
    sub: String,
    count: usize,
}

#[derive(Serialize)]
struct ProjectRow {
    name: String,
    sub: String,
    count: usize,
}

#[derive(Serialize)]
struct PresetTile {
    id: String,
    label: String,
    desc: String,
    sel: bool,
    suggested: bool,
}

#[derive(Serialize)]
struct Found {
    name: String,
    path: String,
    markers: String,
    presets: Vec<String>,
}

#[derive(Serialize)]
struct RuleCard {
    code: &'static str,
    title: &'static str,
    summary: &'static str,
    instructions: &'static str,
    enabled: bool,
    required: bool,
    note: String,
    has_note: bool,
    open: bool,
}

#[derive(Serialize)]
struct GroupRows {
    label: String,
    rules: Vec<RuleCard>,
}

#[derive(Serialize)]
struct ProjectEdit {
    n: u64,
    name: String,
    folders: String,
}

#[derive(Serialize)]
struct Props {
    in_use: bool,
    active: usize,
    scope: Option<usize>,
    ws: ScopeRow,
    projects: Vec<ProjectRow>,
    scanning: bool,
    presets: Vec<PresetTile>,
    pick_any: bool,
    /// The platforms the ticked presets fix ("" when none does).
    platform: String,
    changed: bool,
    apply_label: String,
    found: Option<Vec<Found>>,
    project: Option<ProjectEdit>,
    note_n: u64,
    pick_first: bool,
    groups: Vec<GroupRows>,
}

#[derive(Deserialize)]
struct Ix {
    i: Option<usize>,
}

#[derive(Deserialize)]
struct Code {
    code: String,
}

#[derive(Deserialize)]
struct RuleOn {
    code: String,
    on: bool,
}

#[derive(Deserialize)]
struct RuleLevel {
    code: String,
    required: bool,
}

#[derive(Deserialize)]
struct Typed {
    which: String,
    text: String,
}

impl ManifestPage {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        // The manifest lives under `.cosmo` (the design domain).
        let watch = Watch::new(Domain::Design, state.read(cx));
        let subs = vec![cx.observe(&state, |this, state, cx| {
            if this.watch.moved(state.read(cx)) {
                this.refresh(cx);
            }
        })];
        let mut this = Self {
            state,
            manifest: Manifest::default(),
            scope: None,
            pick: vec![],
            open: None,
            note: String::new(),
            name: String::new(),
            folder: String::new(),
            fields_n: 0,
            suggested: vec![],
            found: None,
            scanning: false,
            watch,
            loads: 0,
            _subs: subs,
        };
        this.reload(cx);
        this.suggest(cx);
        this
    }

    /// Start the fields from the manifest again (another scope or rule).
    fn load_inputs(&mut self) {
        self.note = self.open.map(|c| self.manifest.choice_in(self.scope, c).note).unwrap_or_default();
        (self.name, self.folder) = self.scope.and_then(|i| self.manifest.projects.get(i)).map(|p| (p.name.clone(), p.paths.join(", "))).unwrap_or_default();
        self.fields_n += 1;
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.loads += 1;
        if let Some(w) = ws(&self.state, cx) {
            self.take(manifest::load(&w.store));
        }
        cx.notify();
    }

    /// Read the manifest in the background (it changed on disk), so a page
    /// in a hidden tab never stalls the window. Dropped when a newer read
    /// started or the page changed the manifest meanwhile (its own save
    /// brings another read).
    fn refresh(&mut self, cx: &mut Context<Self>) {
        let Some(store) = ws(&self.state, cx).map(|w| w.store) else { return };
        self.loads += 1;
        let (n, before) = (self.loads, self.manifest.clone());
        let job = blocking(cx, move || manifest::load(&store));
        cx.spawn(async move |this, cx| {
            if let Some(m) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if this.loads == n && this.manifest == before {
                        this.take(m);
                        cx.notify();
                    }
                });
            }
        })
        .detach();
    }

    /// Show a manifest read from disk (the fields start from it again when
    /// it differs).
    fn take(&mut self, m: Manifest) {
        if m != self.manifest {
            self.manifest = m;
            if self.scope.is_some_and(|i| i >= self.manifest.projects.len()) {
                self.scope = None;
            }
            self.pick = self.manifest.scope_presets(self.scope).to_vec();
            self.load_inputs();
        }
    }

    /// The presets the workspace's files point at (for the "Suggested" tag).
    fn suggest(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let job = blocking(cx, move || manifest::scan::detect(&w.root, |_| false).root);
        cx.spawn(async move |this, cx| {
            if let Some(root) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.suggested = root;
                    if !this.manifest.in_use() && this.pick.is_empty() {
                        this.pick = this.suggested.clone();
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn find_projects(&mut self, cx: &mut Context<Self>) {
        let Some(w) = ws(&self.state, cx) else { return };
        let m = self.manifest.clone();
        self.scanning = true;
        cx.notify();
        let job = blocking(cx, move || manifest::scan::detect(&w.root, |p| m.project_for(p).is_some()).projects);
        cx.spawn(async move |this, cx| {
            let found = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.scanning = false;
                if found.is_empty() {
                    report(&this.state, Ok(()), Some(t("rules.no_projects_found")), cx);
                }
                this.found = Some(found);
                cx.notify();
            });
        })
        .detach();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = ws(&self.state, cx)
            && let Err(e) = manifest::save(&w.store, &self.manifest)
        {
            self.state.update(cx, |s, cx| {
                s.toast(format!("{e:#}"), true);
                cx.notify();
            });
        }
        cx.notify();
    }

    fn save_inputs(&mut self, cx: &mut Context<Self>) {
        let note = self.note.trim().to_string();
        if let Some(code) = self.open {
            let c = self.manifest.choice_in_mut(self.scope, code);
            if c.note != note {
                c.note = note;
                self.save(cx);
            }
        }
        if let Some(i) = self.scope
            && i < self.manifest.projects.len()
        {
            let name = self.name.trim().to_string();
            let folders: Vec<String> = self.folder.split(',').map(|s| s.trim().replace('\\', "/")).filter(|s| !s.is_empty()).collect();
            let p = &mut self.manifest.projects[i];
            if (!name.is_empty() && p.name != name) || p.paths != folders {
                if !name.is_empty() {
                    p.name = name;
                }
                p.paths = folders;
                self.save(cx);
            }
        }
    }

    fn select_scope(&mut self, scope: Scope, cx: &mut Context<Self>) {
        self.save_inputs(cx);
        self.scope = scope;
        self.open = None;
        self.pick = self.manifest.scope_presets(scope).to_vec();
        self.load_inputs();
        cx.notify();
    }

    fn apply_presets(&mut self, cx: &mut Context<Self>) {
        let presets = self.pick.clone();
        self.manifest.set_presets(self.scope, &presets);
        let names: Vec<String> = presets.iter().map(|p| t(p.key())).collect();
        if let Some(w) = ws(&self.state, cx) {
            report(&self.state, manifest::save(&w.store, &self.manifest), Some(tf("rules.applied", &[("preset", &names.join(", "))])), cx);
        }
        cx.notify();
    }

    fn remove_manifest(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = ws(&self.state, cx) {
            report(&self.state, manifest::clear(&w.store), Some(t("rules.removed")), cx);
        }
        self.manifest = Manifest::default();
        self.scope = None;
        self.pick = self.suggested.clone();
        cx.notify();
    }

    fn add_project(&mut self, name: &str, path: &str, presets: Vec<Preset>, cx: &mut Context<Self>) {
        let taken: Vec<String> = self.manifest.projects.iter().map(|p| p.id.clone()).collect();
        self.manifest.projects.push(Project::new(name, path, presets, &taken));
        let i = self.manifest.projects.len() - 1;
        self.save(cx);
        self.select_scope(Some(i), cx);
    }

    fn delete_project(&mut self, i: usize, cx: &mut Context<Self>) {
        if i < self.manifest.projects.len() {
            self.manifest.projects.remove(i);
            self.save(cx);
        }
        self.select_scope(None, cx);
    }

    fn toggle_preset(&mut self, i: usize, cx: &mut Context<Self>) {
        let Some(&pr) = Preset::ALL.get(i) else { return };
        if let Some(i) = self.pick.iter().position(|x| *x == pr) {
            self.pick.remove(i);
        } else {
            self.pick.push(pr);
        }
        cx.notify();
    }

    fn open_rule(&mut self, code: &str, cx: &mut Context<Self>) {
        let Some(rule) = manifest::rule(code) else { return };
        self.save_inputs(cx);
        self.open = if self.open == Some(rule.code) { None } else { Some(rule.code) };
        self.load_inputs();
        cx.notify();
    }

    fn props(&self) -> Props {
        let m = &self.manifest;
        let scope = self.scope.filter(|i| *i < m.projects.len());
        let ws = ScopeRow {
            title: if m.projects.is_empty() { t("rules.whole_workspace") } else { t("rules.rest_of_workspace") },
            sub: m.presets.iter().map(|p| t(p.key())).collect::<Vec<_>>().join(", "),
            count: m.active_count_in(None),
        };
        let projects = m
            .projects
            .iter()
            .enumerate()
            .map(|(i, pr)| ProjectRow { name: pr.name.clone(), sub: if pr.paths.is_empty() { t("rules.no_folder") } else { pr.paths.join(", ") }, count: m.active_count_in(Some(i)) })
            .collect();
        let presets = Preset::ALL
            .iter()
            .map(|&pr| PresetTile { id: format!("{pr:?}"), label: t(pr.key()), desc: t(&format!("{}.desc", pr.key())), sel: self.pick.contains(&pr), suggested: self.suggested.contains(&pr) })
            .collect();
        let found = self.found.as_ref().map(|f| {
            f.iter().map(|s| Found { name: s.name.clone(), path: s.path.clone(), markers: s.markers.join(", "), presets: s.presets.iter().map(|p| t(p.key())).collect() }).collect()
        });
        let scope_presets = m.scope_presets(self.scope).to_vec();
        let offered = m.offered(self.scope);
        let mut groups = vec![];
        for group in Group::ALL {
            if !group.offered(&scope_presets) {
                continue;
            }
            let rules: Vec<RuleCard> = offered
                .iter()
                .filter(|r| r.group == group)
                .map(|r| {
                    let c = m.choice_in(self.scope, r.code);
                    RuleCard {
                        code: r.code,
                        title: r.title,
                        summary: r.summary,
                        instructions: r.instructions,
                        enabled: c.enabled,
                        required: c.level == Level::Required,
                        has_note: !c.note.trim().is_empty(),
                        note: if self.open == Some(r.code) { self.note.clone() } else { c.note },
                        open: self.open == Some(r.code),
                    }
                })
                .collect();
            if !rules.is_empty() {
                groups.push(GroupRows { label: t(group.key()), rules });
            }
        }
        Props {
            in_use: m.in_use(),
            active: m.active_count(),
            scope,
            ws,
            projects,
            scanning: self.scanning,
            presets,
            pick_any: !self.pick.is_empty(),
            platform: {
                let mut ps: Vec<Platform> = self.pick.iter().filter_map(|p| Platform::of(*p)).collect();
                ps.sort();
                ps.dedup();
                ps.iter().map(|p| t(p.key())).collect::<Vec<_>>().join(" + ")
            },
            changed: self.pick != scope_presets,
            apply_label: if scope_presets.is_empty() { t("rules.use_presets") } else { t("rules.apply") },
            found,
            project: scope.map(|_| ProjectEdit { n: self.fields_n, name: self.name.clone(), folders: self.folder.clone() }),
            note_n: self.fields_n,
            pick_first: scope_presets.is_empty() && m.active_count_in(self.scope) == 0,
            groups,
        }
    }
}

impl Render for ManifestPage {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        jsui::surface("manifest", "manifest-page")
            .props(self.props())
            .on("scope", on(&me, |this, p: Ix, _, cx| this.select_scope(p.i, cx)))
            .on("preset", on(&me, |this, p: Ix, _, cx| this.toggle_preset(p.i.unwrap_or(usize::MAX), cx)))
            .on("apply", on(&me, |this, _: Value, _, cx| this.apply_presets(cx)))
            .on("remove", on(&me, |this, _: Value, _, cx| this.remove_manifest(cx)))
            .on("add_project", on(&me, |this, _: Value, _, cx| {
                let name = t("rules.new_project");
                this.add_project(&name, "", vec![], cx);
            }))
            .on("find", on(&me, |this, _: Value, _, cx| this.find_projects(cx)))
            .on("dismiss_found", on(&me, |this, _: Value, _, cx| {
                this.found = None;
                cx.notify();
            }))
            .on("add_found", on(&me, |this, p: Ix, _, cx| {
                let Some(s) = p.i.and_then(|i| this.found.as_ref()?.get(i).cloned()) else { return };
                if let Some(f) = this.found.as_mut() {
                    f.retain(|x| x.path != s.path);
                }
                this.add_project(&s.name, &s.path, s.presets.clone(), cx);
            }))
            .on("del_project", on(&me, |this, p: Ix, _, cx| {
                if let Some(i) = p.i {
                    this.delete_project(i, cx);
                }
            }))
            .on("rule", on(&me, |this, p: RuleOn, _, cx| {
                if let Some(rule) = manifest::rule(&p.code) {
                    this.manifest.choice_in_mut(this.scope, rule.code).enabled = p.on;
                    this.save(cx);
                }
            }))
            .on("level", on(&me, |this, p: RuleLevel, _, cx| {
                if let Some(rule) = manifest::rule(&p.code) {
                    this.manifest.choice_in_mut(this.scope, rule.code).level = if p.required { Level::Required } else { Level::Recommended };
                    this.save(cx);
                }
            }))
            .on("open", on(&me, |this, p: Code, _, cx| this.open_rule(&p.code, cx)))
            .on("input", on(&me, |this, p: Typed, _, _| match p.which.as_str() {
                "note" => this.note = p.text,
                "name" => this.name = p.text,
                _ => this.folder = p.text,
            }))
            .on("commit", on(&me, |this, _: Value, _, cx| this.save_inputs(cx)))
    }
}
