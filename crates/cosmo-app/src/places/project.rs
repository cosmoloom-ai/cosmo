//! Project: the optional design artefacts, as a tree in a secondary column
//! inside the sheet — Plan (it opens and closes) with its pages (Manifest,
//! Intent, Requirements, the design steps, Tasks) and Diagrams (listed
//! under their item), API Contracts (likewise) and Screens under it; then
//! Memory, Skills and Notes (the user's own). Code (the workspace's files in
//! the code viewer) has its own sidebar item.
//! `ProjectView::Manifest` (the palette, `cosmo open manifest`) opens the
//! Plan's Manifest page.
//!
//! Drawn by the UI script `ui/surfaces/project.js` (the column); the open
//! view is a Rust view placed in it (`project-view`).

use super::natives::{self, on};
use super::plan::{Page, PageItem, PlanEvent, PlanView};
use crate::agents::code::CodeViewer;
use crate::jsui;
use crate::pages::contracts::{ContractsEvent, ContractsPage};
use crate::pages::diagrams::DiagramsPage;
use crate::pages::{memory::MemoryPage, screens::ScreensPage, skills::SkillsPage};
use crate::state::{AppState, Place, ProjectView};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Serialize)]
struct NavItem {
    key: &'static str,
    view: String,
    icon: &'static str,
    on: bool,
    active: bool,
    count: usize,
    /// Drawn in the Plan's branch of the tree.
    under_plan: bool,
}

#[derive(Serialize)]
struct DiagramItem {
    name: String,
    title: String,
    sel: bool,
}

#[derive(Serialize)]
struct PlanItem {
    #[serde(flatten)]
    item: PageItem,
    sel: bool,
}

#[derive(Serialize)]
struct ContractItem {
    rel: String,
    name: String,
    /// "openapi", "asyncapi" or "other" (the row's icon).
    spec: cosmo_core::contracts::Spec,
    sel: bool,
}

#[derive(Serialize)]
struct Props {
    current: String,
    nav: Option<Vec<NavItem>>,
    diagrams: Vec<DiagramItem>,
    contracts: Vec<ContractItem>,
    plan: Vec<PlanItem>,
}

/// The Project list (Manifest is a page of Plan; Code has its own sidebar item).
const NAV: [ProjectView; 7] = [ProjectView::Plan, ProjectView::Diagrams, ProjectView::Contracts, ProjectView::Screens, ProjectView::Memory, ProjectView::Skills, ProjectView::Notes];

#[derive(Deserialize)]
struct Go {
    view: String,
}

#[derive(Deserialize)]
struct Open {
    name: String,
}

#[derive(Deserialize)]
struct OpenContract {
    rel: String,
}

#[derive(Deserialize)]
struct PageArg {
    page: String,
}

fn view_icon(v: ProjectView) -> &'static str {
    match v {
        ProjectView::Plan => "list-checks",
        ProjectView::Diagrams => "shapes",
        ProjectView::Contracts => "plug",
        ProjectView::Screens => "monitor",
        ProjectView::Code => "file-code",
        ProjectView::Manifest => "file-text",
        ProjectView::Memory => "book-open",
        ProjectView::Skills => "puzzle",
        ProjectView::Notes => "notebook-pen",
    }
}

pub struct ProjectPlace {
    state: Entity<AppState>,
    views: HashMap<ProjectView, AnyView>,
    diagrams: Option<Entity<DiagramsPage>>,
    contracts: Option<Entity<ContractsPage>>,
    plan: Option<Entity<PlanView>>,
    code: Option<Entity<CodeViewer>>,
    /// The view drawn last (Code reloads its lists when it comes back).
    last: Option<ProjectView>,
    _subs: Vec<Subscription>,
}

impl ProjectPlace {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        Self { state, views: HashMap::new(), diagrams: None, contracts: None, plan: None, code: None, last: None, _subs: vec![sub] }
    }

    fn current(&self, cx: &App) -> ProjectView {
        match self.state.read(cx).place {
            Place::Project(v) => v,
            _ => ProjectView::Plan,
        }
    }

    fn go(&mut self, v: ProjectView, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.place = Place::Project(v);
            cx.notify();
        });
    }

    fn diagrams(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Entity<DiagramsPage> {
        if let Some(d) = &self.diagrams {
            return d.clone();
        }
        let d = cx.new(|cx| DiagramsPage::new(self.state.clone(), window, cx));
        self._subs.push(cx.observe(&d, |_, _, cx| cx.notify()));
        self.diagrams = Some(d.clone());
        d
    }

    fn contracts(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Entity<ContractsPage> {
        if let Some(c) = &self.contracts {
            return c.clone();
        }
        let c = cx.new(|cx| ContractsPage::new(self.state.clone(), window, cx));
        self._subs.push(cx.observe(&c, |_, _, cx| cx.notify()));
        // "Edit" opens the file in the code viewer.
        self._subs.push(cx.subscribe_in(&c, window, |this, _, ev: &ContractsEvent, window, cx| match ev {
            ContractsEvent::OpenCode(rel) => this.open_code(rel.clone(), None, window, cx),
        }));
        self.contracts = Some(c.clone());
        c
    }

    fn plan(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Entity<PlanView> {
        if let Some(p) = &self.plan {
            return p.clone();
        }
        let plan = cx.new(|cx| PlanView::new(self.state.clone(), window, cx));
        // "Open" on a step's diagram goes to the Diagrams view.
        self._subs.push(cx.subscribe_in(&plan, window, |this, _, ev: &PlanEvent, window, cx| match ev {
            PlanEvent::OpenDiagram(key) => {
                let d = this.diagrams(window, cx);
                let key = key.clone();
                d.update(cx, |d, cx| d.open(key, window, cx));
                this.go(ProjectView::Diagrams, cx);
            }
        }));
        // Its pages are listed here: a page change redraws the list.
        self._subs.push(cx.observe(&plan, |_, _, cx| cx.notify()));
        self.plan = Some(plan.clone());
        plan
    }

    /// Show a page of the Plan.
    fn plan_page(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        let plan = self.plan(window, cx);
        plan.update(cx, |p, cx| p.show(page, cx));
        self.go(ProjectView::Plan, cx);
    }

    /// Start a new diagram (palette).
    pub fn new_diagram(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let d = self.diagrams(window, cx);
        d.update(cx, |d, cx| d.start_new(cx));
        self.go(ProjectView::Diagrams, cx);
    }

    /// Code with Quick Open on top (Ctrl+P from anywhere).
    pub fn quick_open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.state.read(cx).ws.is_none() {
            return;
        }
        self.code(window, cx);
        self.go(ProjectView::Code, cx);
        if let Some(c) = self.code.clone() {
            c.update(cx, |c, cx| c.open_quick(window, cx));
        }
    }

    /// Code with Search in files (Ctrl+Shift+F from anywhere).
    pub fn find_in_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.state.read(cx).ws.is_none() {
            return;
        }
        self.code(window, cx);
        self.go(ProjectView::Code, cx);
        if let Some(c) = self.code.clone() {
            c.update(cx, |c, cx| c.find_in_files(None, window, cx));
        }
    }

    /// Code with `rel` (a path in the workspace, `/`-separated) open at
    /// `line`: a file path Ctrl/Cmd+clicked in a terminal.
    pub fn open_code(&mut self, rel: String, line: Option<u32>, window: &mut Window, cx: &mut Context<Self>) {
        if self.state.read(cx).ws.is_none() {
            return;
        }
        self.code(window, cx);
        self.go(ProjectView::Code, cx);
        if let Some(c) = self.code.clone() {
            c.update(cx, |c, cx| c.open_at(rel, line, None, cx));
        }
    }

    /// The workspace in the code viewer (no session: lines go to the agent
    /// or crew picked from its menu, or to a new task).
    fn code(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyView {
        if let Some(c) = &self.code {
            if self.last != Some(ProjectView::Code) {
                c.update(cx, |c, cx| c.reload(cx));
            }
            return c.clone().into();
        }
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()).unwrap_or_default();
        let s = self.state.clone();
        let c = cx.new(|cx| CodeViewer::new(s, None, root, None, window, cx));
        self.code = Some(c.clone());
        c.into()
    }

    fn view(&mut self, v: ProjectView, window: &mut Window, cx: &mut Context<Self>) -> AnyView {
        if v == ProjectView::Diagrams {
            return self.diagrams(window, cx).into();
        }
        if v == ProjectView::Code {
            return self.code(window, cx);
        }
        if v == ProjectView::Plan {
            return self.plan(window, cx).into();
        }
        if v == ProjectView::Contracts {
            return self.contracts(window, cx).into();
        }
        if let Some(view) = self.views.get(&v) {
            return view.clone();
        }
        let s = self.state.clone();
        let view: AnyView = match v {
            ProjectView::Screens => cx.new(|cx| ScreensPage::new(s, window, cx)).into(),
            ProjectView::Memory => cx.new(|cx| MemoryPage::new(s, window, cx)).into(),
            ProjectView::Skills => cx.new(|cx| SkillsPage::new(s, window, cx)).into(),
            ProjectView::Notes => cx.new(|cx| MemoryPage::notes(s, window, cx)).into(),
            ProjectView::Plan | ProjectView::Diagrams | ProjectView::Contracts | ProjectView::Code | ProjectView::Manifest => unreachable!("handled above"),
        };
        self.views.insert(v, view.clone());
        view
    }

    fn nav(&mut self, window: &mut Window, cx: &mut Context<Self>) -> (Vec<NavItem>, Vec<DiagramItem>, Vec<ContractItem>, Vec<PlanItem>) {
        let current = self.current(cx);
        // The Plan's pages are always listed: they are the flow's steps.
        let plan = self.plan(window, cx);
        let (page, items) = {
            let p = plan.read(cx);
            (p.page(), p.page_items(cx))
        };
        let plan_items = items.into_iter().map(|item| PlanItem { sel: current == ProjectView::Plan && Page::from_key(&item.page) == Some(page), item }).collect();
        let contracts = self.contracts(window, cx);
        let diagrams = self.diagrams(window, cx);
        let c = contracts.read(cx);
        let d = diagrams.read(cx);
        let open_diagram = d.selected.is_some() && !d.creating;
        let nav = NAV
            .iter()
            .map(|&v| NavItem {
                key: v.key(),
                view: format!("{v:?}"),
                icon: view_icon(v),
                // A list under the item marks the open one instead.
                on: v == current && v != ProjectView::Plan && !(v == ProjectView::Diagrams && open_diagram) && !(v == ProjectView::Contracts && c.selected.is_some()),
                active: v == current,
                count: match v {
                    ProjectView::Diagrams => d.list.len(),
                    ProjectView::Contracts => c.list.len(),
                    _ => 0,
                },
                under_plan: matches!(v, ProjectView::Diagrams | ProjectView::Contracts | ProjectView::Screens),
            })
            .collect();
        let files = if current == ProjectView::Contracts {
            c.list.iter().map(|f| ContractItem { rel: f.rel.clone(), name: f.name.clone(), spec: f.spec, sel: c.selected.as_deref() == Some(f.rel.as_str()) }).collect()
        } else {
            vec![]
        };
        let list = if current == ProjectView::Diagrams {
            d.list.iter().map(|(n, doc)| DiagramItem { name: n.clone(), title: DiagramsPage::title_of(n, doc), sel: d.selected.as_deref() == Some(n.as_str()) && !d.creating }).collect()
        } else {
            vec![]
        };
        (nav, list, files, plan_items)
    }
}

impl Render for ProjectPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut current = self.current(cx);
        // The Manifest is the Plan's first page now.
        if current == ProjectView::Manifest {
            self.plan_page(Page::Manifest, window, cx);
            current = ProjectView::Plan;
        }
        // Code is its own sidebar item: no Project list beside it.
        let (nav, diagrams, contracts, plan) = if current != ProjectView::Code {
            let (nav, list, files, plan) = self.nav(window, cx);
            (Some(nav), list, files, plan)
        } else {
            (None, vec![], vec![], vec![])
        };
        let view = self.view(current, window, cx);
        natives::put_view("project-view", view);
        self.last = Some(current);
        let me = cx.entity().downgrade();
        jsui::surface("project", "project-place")
            .props(Props { current: format!("{current:?}"), nav, diagrams, contracts, plan })
            .on("go", on(&me, |this, p: Go, _, cx| {
                if let Some(v) = ProjectView::ALL.into_iter().chain([ProjectView::Code]).find(|v| format!("{v:?}") == p.view) {
                    this.go(v, cx);
                }
            }))
            .on("plan_page", on(&me, |this, p: PageArg, window, cx| {
                if let Some(page) = Page::from_key(&p.page) {
                    this.plan_page(page, window, cx);
                }
            }))
            .on("diagram", on(&me, |this, p: Open, window, cx| {
                let d = this.diagrams(window, cx);
                d.update(cx, |d, cx| d.open(p.name, window, cx));
            }))
            .on("contract", on(&me, |this, p: OpenContract, window, cx| {
                let c = this.contracts(window, cx);
                c.update(cx, |c, cx| c.open(p.rel, cx));
            }))
    }
}
