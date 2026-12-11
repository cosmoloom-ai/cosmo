//! Crew editor (modal): one row per seat — role, agent, model, effort,
//! access, workspace — with standing instructions behind the note icon,
//! templates, and the crew's limits.

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::agents::access_label;
use crate::state::AppState;
use crate::theme::{alpha, pal};
use crate::ui::*;
use cosmo_core::crew::{self, Crew, Seat, Workplace, templates};
use cosmo_core::providers::models::ModelEntry;
use cosmo_core::providers::{AgentKind, Effort, Permission, detect};
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use gpui_kit::*;

pub enum CrewEvent {
    Done,
}

impl EventEmitter<CrewEvent> for CrewEditor {}

struct SeatRow {
    role: Entity<InputState>,
    instructions: Entity<TextareaState>,
    show_note: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Col {
    Agent,
    Model,
    Effort,
    Access,
    Workspace,
}

pub struct CrewEditor {
    state: Entity<AppState>,
    crew: Crew,
    is_new: bool,
    name: Entity<InputState>,
    rows: Vec<SeatRow>,
    /// Open select: (seat index, column).
    open: Option<(usize, Col)>,
    templates_open: bool,
    /// The icon / colour picker under the crew's badge.
    badge_open: bool,
}

impl CrewEditor {
    pub fn new(state: Entity<AppState>, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let existing = id.and_then(|id| state.read(cx).ws.as_ref().and_then(|w| crew::load(&w.store).into_iter().find(|c| c.id == id)));
        let is_new = existing.is_none();
        let mut crew = existing.unwrap_or_else(|| Crew { leader: state.read(cx).config.default_seat("lead"), name: t("crew.new_name"), ..Crew::default() });
        // A new crew shows (and keeps) the badge it will get: not the last
        // crew's icon or colour.
        if crew.badge.is_none() {
            let others: Vec<crew::Badge> = state.read(cx).ws.as_ref().map(|w| crew::load(&w.store).iter().map(Crew::badge).collect()).unwrap_or_default();
            crew.badge = Some(if is_new { crew::Badge::pick(&crew.id, &others) } else { crew.badge() });
        }
        let name = cx.new(|cx| InputState::new(window, cx).placeholder(t("crew.name_placeholder")).default_value(crew.name.clone()));
        let rows = std::iter::once(&crew.leader).chain(crew.members.iter()).map(|s| Self::seat_row(s, window, cx)).collect();
        state.update(cx, |s, cx| s.refresh_models(None, false, cx));
        Self { state, crew, is_new, name, rows, open: None, templates_open: false, badge_open: false }
    }

    pub fn focus_target(&self, cx: &App) -> FocusHandle {
        self.name.read(cx).focus_handle(cx)
    }

    fn seat_row(s: &Seat, window: &mut Window, cx: &mut Context<Self>) -> SeatRow {
        SeatRow {
            role: cx.new(|cx| InputState::new(window, cx).placeholder(t("crew.role_placeholder")).default_value(s.role.clone())),
            instructions: cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 6).placeholder(t("crew.instructions_placeholder")).default_value(s.instructions.clone())),
            show_note: false,
        }
    }

    fn seat_mut(&mut self, ix: usize) -> &mut Seat {
        if ix == 0 { &mut self.crew.leader } else { &mut self.crew.members[ix - 1] }
    }

    fn seat(&self, ix: usize) -> &Seat {
        if ix == 0 { &self.crew.leader } else { &self.crew.members[ix - 1] }
    }

    fn apply_template(&mut self, crew: Crew, window: &mut Window, cx: &mut Context<Self>) {
        let (keep_id, keep_badge) = (self.crew.id.clone(), self.crew.badge);
        self.crew = crew;
        self.crew.id = keep_id;
        self.crew.badge = keep_badge;
        self.rows = std::iter::once(&self.crew.leader).chain(self.crew.members.iter()).cloned().collect::<Vec<_>>().iter().map(|s| Self::seat_row(s, window, cx)).collect();
        let n = self.crew.name.clone();
        self.name.update(cx, |s, cx| s.set_value(n, window, cx));
        self.templates_open = false;
        cx.notify();
    }

    fn add_member(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let seat = Seat { role: format!("member-{}", self.crew.members.len() + 1), model: "default".into(), effort: Effort::Default, permission: Permission::Inherit, ..self.crew.leader.clone() };
        let row = Self::seat_row(&seat, window, cx);
        self.crew.members.push(seat);
        self.rows.push(row);
        cx.notify();
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let mut crew = self.crew.clone();
        crew.name = self.name.read(cx).value().trim().to_string();
        if crew.name.is_empty() {
            crew.name = t("crew.unnamed");
        }
        for (i, r) in self.rows.iter().enumerate() {
            let role = r.role.read(cx).value().trim().to_string();
            let instructions = r.instructions.read(cx).value().to_string();
            let seat = if i == 0 { &mut crew.leader } else { &mut crew.members[i - 1] };
            if !role.is_empty() {
                seat.role = role;
            }
            seat.instructions = instructions;
        }
        crate::ui::note_crews(std::slice::from_ref(&crew));
        let res = crew::upsert(&w.store, crew);
        self.state.update(cx, |s, cx| {
            match res {
                Ok(()) => s.toast(t("crew.saved"), false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            s.changed();
            cx.notify();
        });
        cx.emit(CrewEvent::Done);
    }

    /// The crew's badge in the header; a click opens its icon and colour.
    fn badge_button(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let badge = self.crew.badge();
        let button = hit("crew-badge")
            .rounded(px(8.))
            .p(px(2.))
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("crew.badge")).build(w, cx))
            .child(crew_glyph(badge, 24., cx))
            .on_click(cx.listener(|this, _, _, cx| {
                this.badge_open = !this.badge_open;
                cx.notify();
            }));
        let mut icons = row().flex_wrap().gap(px(4.)).px(px(10.)).pb(px(6.));
        for (i, name) in CREW_ICONS.iter().enumerate() {
            let on = badge.icon as usize == i;
            let tone = crew_tone(badge.tone);
            icons = icons.child(
                hit(("crew-badge-icon", i))
                    .size(px(28.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(6.))
                    .cursor_pointer()
                    .when(on, |d| d.bg(alpha(tone, 0.18)).border_1().border_color(tone))
                    .when(!on, |d| d.hover(|s| s.bg(p.hover)))
                    .child(ico(*name, 16., if on { tone } else { p.fg2 }))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let mut b = this.crew.badge();
                        b.icon = i as u8;
                        this.crew.badge = Some(b);
                        cx.notify();
                    })),
            );
        }
        let mut tones = row().flex_wrap().gap(px(8.)).px(px(12.)).pt(px(2.)).pb(px(8.));
        for i in 0..cosmo_core::crew::BADGE_TONES {
            let on = badge.tone == i;
            tones = tones.child(
                hit(("crew-badge-tone", i as usize))
                    .size(px(18.))
                    .rounded_full()
                    .cursor_pointer()
                    .bg(crew_tone(i))
                    .when(on, |d| d.border_2().border_color(p.fg))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let mut b = this.crew.badge();
                        b.tone = i;
                        this.crew.badge = Some(b);
                        cx.notify();
                    })),
            );
        }
        let items = vec![menu_label(t("crew.badge_icon"), cx), icons.into_any_element(), menu_label(t("crew.badge_color"), cx), tones.into_any_element()];
        col()
            .flex_none()
            .child(button)
            .when(self.badge_open, |d| {
                d.child(menu_w(
                    items,
                    200.,
                    cx.listener(|this, _, _, cx| {
                        this.badge_open = false;
                        cx.notify();
                    }),
                    cx,
                ))
            })
            .into_any_element()
    }

    fn delete(&mut self, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let res = crew::remove(&w.store, &self.crew.id);
        self.state.update(cx, |s, cx| {
            if let Err(e) = res {
                s.toast(format!("{e}"), true);
            }
            s.changed();
            cx.notify();
        });
        cx.emit(CrewEvent::Done);
    }

    #[allow(clippy::too_many_arguments)]
    fn cell(&self, ix: usize, col_: Col, label: String, lead: Option<AnyElement>, width: f32, items: Vec<AnyElement>, cx: &mut Context<Self>) -> AnyElement {
        let open = self.open == Some((ix, col_));
        let id = SharedString::from(format!("cell-{ix}-{}", col_ as u8));
        col()
            .w(px(width))
            .flex_none()
            .child(select(id, label, lead, open, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.open = if this.open == Some((ix, col_)) { None } else { Some((ix, col_)) };
                cx.notify();
            })))
            .when(open, |d| {
                d.child(menu_w(
                    items,
                    width.max(180.),
                    cx.listener(|this, _, _, cx| {
                        this.open = None;
                        cx.notify();
                    }),
                    cx,
                ))
            })
            .into_any_element()
    }

    fn seat_view(&self, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let seat = self.seat(ix).clone();
        let lead = ix == 0;
        let r = &self.rows[ix];
        // Agent.
        let agents: Vec<AnyElement> = AgentKind::all()
            .filter(|k| (detect::installed(*k) == Some(true) && !detect::hidden(*k)) || *k == seat.agent)
            .map(|k| {
                menu_row(SharedString::from(format!("sa-{ix}-{}", k.id())), Some(agent_glyph(k, 14., cx)), k.label(), None, k == seat.agent, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let s = this.seat_mut(ix);
                        if s.agent != k {
                            s.agent = k;
                            s.model = "default".into();
                        }
                        this.open = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        // Model.
        let prov = self.state.read(cx).config.provider(seat.agent);
        let mut models = vec![ModelEntry::new("default", t("picker.default"))];
        if seat.agent.spec().model_flag.is_some() {
            models.extend(prov.model_choices());
        }
        if !seat.model.is_empty() && !models.iter().any(|m| m.id == seat.model) {
            models.push(ModelEntry::new(seat.model.clone(), prov.model_label(&seat.model)));
        }
        let model_items: Vec<AnyElement> = models
            .into_iter()
            .map(|m| {
                let id = m.id.clone();
                menu_item(SharedString::from(format!("sm-{ix}-{}", m.id)), m.label, seat.model == m.id, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.seat_mut(ix).model = id.clone();
                        this.open = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let effort_items: Vec<AnyElement> = Effort::ALL
            .iter()
            .map(|&e| {
                let label = if e == Effort::Default { t("picker.default") } else { t(e.key()) };
                menu_item(SharedString::from(format!("se-{ix}-{e:?}")), label, seat.effort == e, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.seat_mut(ix).effort = e;
                        this.open = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let perms: Vec<Permission> = if lead { Permission::LEADER.to_vec() } else { Permission::MEMBER.to_vec() };
        let access_items: Vec<AnyElement> = perms
            .into_iter()
            .map(|perm| {
                let label = if perm == Permission::Inherit { t("crew.as_lead") } else { access_label(perm) };
                menu_item(SharedString::from(format!("sp-{ix}-{perm:?}")), label, seat.permission == perm, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.seat_mut(ix).permission = perm;
                        this.open = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let wp = self.crew.workplace;
        let ws_items: Vec<AnyElement> = [(Workplace::Shared, "crew.shared"), (Workplace::Worktree, "crew.own_worktree")]
            .into_iter()
            .map(|(w, key)| {
                menu_item(SharedString::from(format!("sw-{ix}-{key}")), t(key), wp == w, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.crew.workplace = w;
                        this.open = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let model_label = if seat.model == "default" || seat.model.is_empty() { t("picker.default") } else { prov.model_label(&seat.model) };
        let effort_label = if seat.effort == Effort::Default { t("picker.default") } else { t(seat.effort.key()) };
        let access_lbl = if seat.permission == Permission::Inherit { t("crew.as_lead") } else { access_label(seat.permission) };
        let ws_label = if wp == Workplace::Worktree { t("crew.own_worktree") } else { t("crew.shared") };
        let show_note = r.show_note;
        let role_cell = if lead {
            row().w(px(120.)).flex_none().gap(px(8.)).child(ico(IconName::Star, 14., p.accent_text)).child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("crew.lead"))).into_any_element()
        } else {
            div().w(px(120.)).flex_none().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).child(Input::new(&r.role).appearance(false).small()).into_any_element()
        };
        let note_btn = div()
            .id(("note", ix))
            .size(px(28.))
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(6.))
            .cursor_pointer()
            .when(show_note, |d| d.bg(p.accent_soft).text_color(p.accent_text))
            .when(!show_note, |d| d.text_color(p.fg3).hover(|s| s.bg(p.hover)))
            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("crew.instructions")).build(w, cx))
            .child(icon(IconName::FileText).size(px(14.)))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.rows[ix].show_note = !this.rows[ix].show_note;
                cx.notify();
            }));
        let agent_lead = Some(agent_glyph(seat.agent, 14., cx));
        let access_lead = Some(ico(IconName::Shield, 14., p.fg3).into_any_element());
        let ws_lead = Some(ico(if wp == Workplace::Worktree { IconName::GitBranch } else { IconName::Folder }, 14., p.fg3).into_any_element());
        col()
            .px(px(20.))
            .py(px(8.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.line)
            .child(
                row()
                    .gap(px(8.))
                    .child(role_cell)
                    .child(self.cell(ix, Col::Agent, seat.agent.label().to_string(), agent_lead, 160., agents, cx))
                    .child(self.cell(ix, Col::Model, model_label, None, 112., model_items, cx))
                    .child(self.cell(ix, Col::Effort, effort_label, None, 100., effort_items, cx))
                    .child(self.cell(ix, Col::Access, access_lbl, access_lead, 140., access_items, cx))
                    .child(if lead {
                        self.cell(ix, Col::Workspace, ws_label, ws_lead, 156., ws_items, cx)
                    } else {
                        row().w(px(156.)).flex_none().h(px(32.)).px(px(10.)).gap(px(8.)).text_size(px(13.)).text_color(p.fg3).child(ico(if wp == Workplace::Worktree { IconName::GitBranch } else { IconName::Folder }, 14., p.fg4)).child(ws_label).into_any_element()
                    })
                    .child(note_btn)
                    .when(!lead, |d| {
                        d.child(icon_button_sized(("rm", ix), IconName::X, t("common.remove"), 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| {
                            this.crew.members.remove(ix - 1);
                            this.rows.remove(ix);
                            this.open = None;
                            cx.notify();
                        })))
                    }),
            )
            .when(show_note, |d| d.child(div().pl(px(128.)).child(Textarea::new(&r.instructions))))
            .into_any_element()
    }
}

impl Render for CrewEditor {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let head = row()
            .px(px(20.))
            .h(px(36.))
            .gap(px(8.))
            .text_size(px(12.))
            .font_weight(FontWeight::MEDIUM)
            .text_color(p.fg3)
            .border_b_1()
            .border_color(p.line)
            .child(div().w(px(120.)).child(t("crew.role")))
            .child(div().w(px(160.)).child(t("picker.agent")))
            .child(div().w(px(112.)).child(t("picker.model")))
            .child(div().w(px(100.)).child(t("picker.effort")))
            .child(div().w(px(140.)).child(t("crew.access")))
            .child(div().w(px(156.)).child(t("crew.workspace")));
        let seats: Vec<AnyElement> = (0..self.rows.len()).map(|i| self.seat_view(i, cx)).collect();
        let tpl_items: Vec<AnyElement> = templates()
            .into_iter()
            .map(|tpl| {
                let crew = tpl.crew.clone();
                menu_item(SharedString::from(format!("tpl-{}", tpl.id)), t(&format!("crewtpl.{}", tpl.id)), false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| this.apply_template(crew.clone(), window, cx)))
                    .into_any_element()
            })
            .collect();
        let templates_btn = col()
            .child(btn("crew-tpl", t("crew.templates"), Btn::Ghost, true, cx).child(ico(IconName::ChevronDown, 12., p.fg3)).on_click(cx.listener(|this, _, _, cx| {
                this.templates_open = !this.templates_open;
                cx.notify();
            })))
            .when(self.templates_open, |d| {
                d.child(menu_w(
                    tpl_items,
                    220.,
                    cx.listener(|this, _, _, cx| {
                        this.templates_open = false;
                        cx.notify();
                    }),
                    cx,
                ))
            });
        let limits = self.crew.limits.clone();
        let stepper = |id: &'static str, icon_: IconName, label: String, cx: &mut Context<Self>, f: fn(&mut Crew, i32)| {
            row()
                .gap(px(2.))
                .child(chip(SharedString::from(format!("{id}-v")), label, Some(icon_), ChipKind::Outline, cx))
                .child(icon_button_sized(SharedString::from(format!("{id}-m")), IconName::Minus, "", 22., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                    f(&mut this.crew, -1);
                    cx.notify();
                })))
                .child(icon_button_sized(SharedString::from(format!("{id}-p")), IconName::Plus, "", 22., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                    f(&mut this.crew, 1);
                    cx.notify();
                })))
        };
        let minutes = stepper("lim-min", IconName::Clock, tf("crew.minutes", &[("n", &limits.max_minutes.to_string())]), cx, |c, d| {
            c.limits.max_minutes = (c.limits.max_minutes as i32 + d * 10).clamp(10, 600) as u32;
        });
        let parallel = stepper("lim-par", IconName::Users, tf("crew.parallel", &[("n", &limits.max_parallel.to_string())]), cx, |c, d| {
            c.limits.max_parallel = (c.limits.max_parallel as i32 + d).clamp(1, 12) as u32;
        });
        let is_new = self.is_new;
        modal(cx)
            .id("crew-editor")
            .w(px(940.))
            .max_h(px(680.))
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    if this.open.take().is_none() && !std::mem::take(&mut this.templates_open) && !std::mem::take(&mut this.badge_open) {
                        cx.emit(CrewEvent::Done);
                    }
                    cx.notify();
                }
            }))
            .child(
                row()
                    .h(px(52.))
                    .flex_none()
                    .pl(px(20.))
                    .pr(px(12.))
                    .gap(px(12.))
                    .border_b_1()
                    .border_color(p.line)
                    .child(self.badge_button(cx))
                    .child(div().w(px(320.)).text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).child(Input::new(&self.name).appearance(false)))
                    .child(div().flex_1())
                    .child(templates_btn)
                    .child(icon_button_sized("crew-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(CrewEvent::Done)))),
            )
            .child(head)
            .child(
                div().id("crew-seats").flex_1().min_h_0().overflow_y_scrollbar().child(col().children(seats).child(
                    row().px(px(20.)).py(px(8.)).child(btn_icon("crew-add", IconName::Plus, t("crew.add_member"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, window, cx| this.add_member(window, cx)))),
                )),
            )
            .child(modal_footer(
                row().gap(px(8.)).child(minutes).child(parallel).when(!is_new, |d| d.child(btn("crew-del", t("common.delete"), Btn::Danger, false, cx).on_click(cx.listener(|this, _, _, cx| this.delete(cx))))),
                row()
                    .gap(px(8.))
                    .child(btn("crew-cancel", t("common.cancel"), Btn::Ghost, false, cx).on_click(cx.listener(|_, _, _, cx| cx.emit(CrewEvent::Done))))
                    .child(btn("crew-save", t("crew.save"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.save(cx)))),
                cx,
            ))
    }
}
