//! Crew editor (modal): one row per seat — role, agent, model, effort,
//! access, workspace — with standing instructions behind the note icon,
//! templates, and the crew's limits.

use crate::agents::access_label;
use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::ui::crew_tone;
use cosmo_core::crew::{self, Crew, Seat, Workplace, templates};
use cosmo_core::providers::models::ModelEntry;
use cosmo_core::providers::{AgentKind, Effort, Permission, detect};
use gpui_kit::component::input::{InputState, TextareaState};
use gpui_kit::*;
use serde::Serialize;

pub enum CrewEvent {
    Done,
}

impl EventEmitter<CrewEvent> for CrewEditor {}

struct SeatRow {
    role: Entity<InputState>,
    instructions: Entity<TextareaState>,
    show_note: bool,
}

pub struct CrewEditor {
    state: Entity<AppState>,
    crew: Crew,
    is_new: bool,
    name: Entity<InputState>,
    rows: Vec<SeatRow>,
}

impl CrewEditor {
    pub fn new(state: Entity<AppState>, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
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
        Self { state, crew, is_new, name, rows }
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

    fn handle(&mut self, msg: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            Msg::Agent { ix, id } => {
                if let Some(k) = AgentKind::from_id(&id)
                    && ix < self.rows.len()
                {
                    let s = self.seat_mut(ix);
                    if s.agent != k {
                        s.agent = k;
                        s.model = "default".into();
                    }
                }
            }
            Msg::Model { ix, id } if ix < self.rows.len() => self.seat_mut(ix).model = id,
            Msg::Effort { ix, e } if ix < self.rows.len() => {
                if let Some(e) = Effort::ALL.get(e) {
                    self.seat_mut(ix).effort = *e;
                }
            }
            Msg::Access { ix, p } if ix < self.rows.len() => {
                if let Some(perm) = Self::perms(ix).get(p) {
                    self.seat_mut(ix).permission = *perm;
                }
            }
            Msg::Workplace { worktree } => self.crew.workplace = if worktree { Workplace::Worktree } else { Workplace::Shared },
            Msg::Note { ix } if ix < self.rows.len() => self.rows[ix].show_note = !self.rows[ix].show_note,
            Msg::Remove { ix } if ix > 0 && ix < self.rows.len() => {
                self.crew.members.remove(ix - 1);
                self.rows.remove(ix);
            }
            Msg::Add => return self.add_member(window, cx),
            Msg::Template { id } => {
                if let Some(tpl) = templates().into_iter().find(|t| t.id == id) {
                    return self.apply_template(tpl.crew, window, cx);
                }
            }
            Msg::Icon { i } => {
                let mut b = self.crew.badge();
                b.icon = i.min(CREW_ICON_NAMES.len() - 1) as u8;
                self.crew.badge = Some(b);
            }
            Msg::Tone { i } => {
                let mut b = self.crew.badge();
                b.tone = i.min(cosmo_core::crew::BADGE_TONES as usize - 1) as u8;
                self.crew.badge = Some(b);
            }
            Msg::Minutes { d } => self.crew.limits.max_minutes = (self.crew.limits.max_minutes as i32 + d.signum() * 10).clamp(10, 600) as u32,
            Msg::Parallel { d } => self.crew.limits.max_parallel = (self.crew.limits.max_parallel as i32 + d.signum()).clamp(1, 12) as u32,
            Msg::Save => return self.save(cx),
            Msg::Delete => return self.delete(cx),
            Msg::Close => return cx.emit(CrewEvent::Done),
            _ => {}
        }
        cx.notify();
    }

    /// The access modes a seat offers (the lead cannot follow itself).
    fn perms(ix: usize) -> &'static [Permission] {
        if ix == 0 { &Permission::LEADER } else { &Permission::MEMBER }
    }

    fn seat_props(&self, ix: usize, cx: &App) -> SeatProps {
        let seat = self.seat(ix).clone();
        let prov = self.state.read(cx).config.provider(seat.agent);
        let agents = AgentKind::all()
            .filter(|k| (detect::installed(*k) == Some(true) && !detect::hidden(*k)) || *k == seat.agent)
            .map(|k| Opt { id: k.id().to_string(), label: k.label().to_string(), selected: k == seat.agent })
            .collect();
        let mut models = vec![ModelEntry::new("default", t("picker.default"))];
        if seat.agent.spec().model_flag.is_some() {
            models.extend(prov.model_choices());
        }
        if !seat.model.is_empty() && !models.iter().any(|m| m.id == seat.model) {
            models.push(ModelEntry::new(seat.model.clone(), prov.model_label(&seat.model)));
        }
        let wp = self.crew.workplace;
        let inherit = |perm: Permission| if perm == Permission::Inherit { t("crew.as_lead") } else { access_label(perm) };
        SeatProps {
            lead: ix == 0,
            show_note: self.rows[ix].show_note,
            agent: seat.agent.id().to_string(),
            agent_label: seat.agent.label().to_string(),
            agents,
            model_label: if seat.model == "default" || seat.model.is_empty() { t("picker.default") } else { prov.model_label(&seat.model) },
            models: models.into_iter().map(|m| Opt { selected: seat.model == m.id, id: m.id, label: m.label }).collect(),
            effort_label: if seat.effort == Effort::Default { t("picker.default") } else { t(seat.effort.key()) },
            efforts: Effort::ALL.iter().map(|e| Opt { id: format!("{e:?}"), label: if *e == Effort::Default { t("picker.default") } else { t(e.key()) }, selected: seat.effort == *e }).collect(),
            access_label: inherit(seat.permission),
            access: Self::perms(ix).iter().map(|p| Opt { id: format!("{p:?}"), label: inherit(*p), selected: seat.permission == *p }).collect(),
            worktree: wp == Workplace::Worktree,
        }
    }

    fn props(&self, cx: &App) -> Props {
        let badge = self.crew.badge().clamped();
        Props {
            is_new: self.is_new,
            icon: badge.icon as usize,
            tone: badge.tone as usize,
            icons: CREW_ICON_NAMES.to_vec(),
            tones: (0..cosmo_core::crew::BADGE_TONES).map(|i| crate::overlays::task_natives::hex(crew_tone(i))).collect(),
            seats: (0..self.rows.len()).map(|i| self.seat_props(i, cx)).collect(),
            templates: templates().into_iter().map(|tpl| Opt { label: t(&format!("crewtpl.{}", tpl.id)), id: tpl.id.to_string(), selected: false }).collect(),
            minutes: tf("crew.minutes", &[("n", &self.crew.limits.max_minutes.to_string())]),
            parallel: tf("crew.parallel", &[("n", &self.crew.limits.max_parallel.to_string())]),
        }
    }
}

/// The Lucide names of [`crate::ui::CREW_ICONS`], in order.
const CREW_ICON_NAMES: [&str; cosmo_core::crew::BADGE_ICONS as usize] = ["users", "rocket", "zap", "compass", "flame", "leaf", "atom", "anchor", "gem", "mountain", "telescope", "puzzle"];

/// What the editor's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Agent { ix: usize, id: String },
    Model { ix: usize, id: String },
    Effort { ix: usize, e: usize },
    Access { ix: usize, p: usize },
    Workplace { worktree: bool },
    Note { ix: usize },
    Remove { ix: usize },
    Add,
    Template { id: String },
    Icon { i: usize },
    Tone { i: usize },
    Minutes { d: i32 },
    Parallel { d: i32 },
    Save,
    Delete,
    Close,
}

#[derive(Serialize)]
struct Opt {
    id: String,
    label: String,
    selected: bool,
}

#[derive(Serialize)]
struct SeatProps {
    lead: bool,
    show_note: bool,
    agent: String,
    agent_label: String,
    agents: Vec<Opt>,
    model_label: String,
    models: Vec<Opt>,
    effort_label: String,
    efforts: Vec<Opt>,
    access_label: String,
    access: Vec<Opt>,
    /// The crew works in its own worktree (else in the shared checkout).
    worktree: bool,
}

#[derive(Serialize)]
struct Props {
    is_new: bool,
    /// The badge: an index into `icons` and one into `tones`.
    icon: usize,
    tone: usize,
    icons: Vec<&'static str>,
    tones: Vec<String>,
    seats: Vec<SeatProps>,
    templates: Vec<Opt>,
    minutes: String,
    parallel: String,
}

impl Render for CrewEditor {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put("crew-name", &self.name);
        for (i, r) in self.rows.iter().enumerate() {
            crate::overlays::task_natives::put(format!("crew-role-{i}"), &r.role);
            crate::overlays::task_natives::put_area(format!("crew-note-{i}"), &r.instructions);
        }
        let me = cx.entity().downgrade();
        crate::jsui::surface("crew", "crew-surface").props(self.props(cx)).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("crew editor: {e}")),
        })
    }
}
