//! Project: the optional design artefacts — Plan, Diagrams (listed under
//! the nav item), Screens, Code (the workspace's files in the code viewer),
//! Manifest, Memory, Skills — in a secondary column inside the sheet.

use super::plan::{PlanEvent, PlanView};
use crate::agents::code::CodeViewer;
use crate::pages::diagrams::DiagramsPage;
use crate::pages::{memory::MemoryPage, screens::ScreensPage, skills::SkillsPage, standards::ManifestPage};
use crate::state::{AppState, Place, ProjectView};
use crate::theme::pal;
use crate::ui::*;
use gpui_kit::*;
use std::collections::HashMap;

pub struct ProjectPlace {
    state: Entity<AppState>,
    views: HashMap<ProjectView, AnyView>,
    diagrams: Option<Entity<DiagramsPage>>,
    code: Option<Entity<CodeViewer>>,
    /// The view drawn last (Code reloads its lists when it comes back).
    last: Option<ProjectView>,
    _subs: Vec<Subscription>,
}

impl ProjectPlace {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |_, _, cx| cx.notify());
        Self { state, views: HashMap::new(), diagrams: None, code: None, last: None, _subs: vec![sub] }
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
        if let Some(view) = self.views.get(&v) {
            return view.clone();
        }
        let s = self.state.clone();
        let view: AnyView = match v {
            ProjectView::Plan => {
                let plan = cx.new(|cx| PlanView::new(s, window, cx));
                // "Open" on a step's diagram goes to the Diagrams view.
                self._subs.push(cx.subscribe_in(&plan, window, |this, _, ev: &PlanEvent, window, cx| match ev {
                    PlanEvent::OpenDiagram(key) => {
                        let d = this.diagrams(window, cx);
                        let key = key.clone();
                        d.update(cx, |d, cx| d.open(key, window, cx));
                        this.go(ProjectView::Diagrams, cx);
                    }
                }));
                plan.into()
            }
            ProjectView::Screens => cx.new(|cx| ScreensPage::new(s, window, cx)).into(),
            ProjectView::Manifest => cx.new(|cx| ManifestPage::new(s, window, cx)).into(),
            ProjectView::Memory => cx.new(|cx| MemoryPage::new(s, window, cx)).into(),
            ProjectView::Skills => cx.new(|cx| SkillsPage::new(s, window, cx)).into(),
            ProjectView::Diagrams | ProjectView::Code => unreachable!("handled above"),
        };
        self.views.insert(v, view.clone());
        view
    }

    fn nav(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let current = self.current(cx);
        let diagrams = self.diagrams(window, cx);
        let (list, selected, creating) = {
            let d = diagrams.read(cx);
            (d.list.iter().map(|(n, doc)| (n.clone(), DiagramsPage::title_of(n, doc))).collect::<Vec<_>>(), d.selected.clone(), d.creating)
        };
        let mut nav = col().w(px(200.)).h_full().flex_none().p(px(8.)).gap(px(1.)).border_r_1().border_color(p.sheet_line);
        for v in ProjectView::ALL {
            let on = v == current && !(v == ProjectView::Diagrams && current == ProjectView::Diagrams && selected.is_some() && !creating);
            let active = v == current;
            nav = nav.child(
                div()
                    .id(SharedString::from(v.key()))
                    .h(px(30.))
                    .px(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(10.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .text_size(px(13.))
                    .when(on, |d| d.bg(p.sel).text_color(p.fg).font_weight(FontWeight::MEDIUM))
                    .when(!on, |d| d.text_color(if active { p.fg } else { p.fg2 }).hover(|s| s.bg(p.hover)))
                    .child(ico(v.icon(), 14., if active { p.accent_text } else { p.fg3 }))
                    .child(div().flex_1().child(t(v.key())))
                    .when(v == ProjectView::Diagrams && !list.is_empty(), |d| d.child(div().text_size(px(12.)).text_color(p.fg3).child(list.len().to_string())))
                    .on_click(cx.listener(move |this, _, _, cx| this.go(v, cx))),
            );
            if v == ProjectView::Diagrams && current == ProjectView::Diagrams {
                for (i, (name, title)) in list.iter().enumerate() {
                    let sel = selected.as_deref() == Some(name.as_str()) && !creating;
                    let n = name.clone();
                    let d = diagrams.clone();
                    nav = nav.child(
                        div()
                            .id(("dg", i))
                            .h(px(28.))
                            .pl(px(32.))
                            .pr(px(8.))
                            .flex()
                            .flex_row()
                            .items_center()
                            .rounded(px(6.))
                            .cursor_pointer()
                            .text_size(px(13.))
                            .whitespace_nowrap()
                            .when(sel, |d| d.bg(p.sel).text_color(p.fg).font_weight(FontWeight::MEDIUM))
                            .when(!sel, |d| d.text_color(p.fg2).hover(|s| s.bg(p.hover)))
                            .child(div().truncate().child(title.clone()))
                            .on_click(cx.listener(move |_, _, window, cx| {
                                let n = n.clone();
                                d.update(cx, |d, cx| d.open(n, window, cx));
                            })),
                    );
                }
            }
        }
        nav.into_any_element()
    }
}

impl Render for ProjectPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let current = self.current(cx);
        // Code is its own sidebar item: no Project list beside it.
        let nav = (current != ProjectView::Code).then(|| self.nav(window, cx));
        let view = self.view(current, window, cx);
        self.last = Some(current);
        // A step switch fades the step's page in.
        let view = crate::ui::motion::enter(div().flex_1().h_full().min_w_0().child(view), SharedString::from(format!("project-step-{current:?}")), 0., 4., crate::ui::motion::BASE);
        row().size_full().items_start().children(nav).child(view)
    }
}
