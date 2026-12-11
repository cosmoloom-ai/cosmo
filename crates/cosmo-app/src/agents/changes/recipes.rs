//! AI action recipes (Settings → Git & Source Control → Action
//! recipes): for each Source Control AI action — commit message, pull
//! request details, Fix with AI, Resolve with AI, Fix broken checks,
//! review comment fixes — the agent, model, effort and prompt template,
//! as the global default or as this repository's own override. The
//! template's variables are listed under it; a note names the repositories
//! that override the global recipe. Stored by `cosmo_core::sc_ai::Recipes`.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::ChangesPanel;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::providers::{AgentKind, Effort};
use cosmo_core::sc_ai::{Action, Recipe, Recipes};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputState, Textarea, TextareaState};
use gpui_kit::*;

pub(super) struct RecipeEdit {
    action: Action,
    /// Editing this repository's override instead of the global recipe.
    repo: bool,
    agent: Option<AgentKind>,
    effort: Option<Effort>,
    model: Entity<InputState>,
    template: Entity<TextareaState>,
    all: Recipes,
    agent_menu: bool,
}

impl ChangesPanel {
    pub(super) fn open_recipes(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let model = cx.new(|cx| InputState::new(window, cx).placeholder(t("recipe.model_default")));
        let template = cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 12).placeholder(t("recipe.template_default")));
        self.recipes = Some(RecipeEdit { action: Action::CommitMessage, repo: false, agent: None, effort: None, model, template, all: Recipes::load(), agent_menu: false });
        self.scm_close_menu();
        self.load_recipe(window, cx);
    }

    /// Show the chosen action and scope's recipe in the fields.
    fn load_recipe(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let root = self.root.clone();
        let Some(e) = self.recipes.as_mut() else { return };
        let r = if e.repo { root.as_deref().and_then(|r| e.all.repo(r, e.action)).cloned().unwrap_or_default() } else { e.all.global.get(&e.action).cloned().unwrap_or_default() };
        e.agent = r.agent;
        e.effort = r.effort;
        let (model, template) = (r.model.unwrap_or_default(), r.template.unwrap_or_default());
        e.model.update(cx, |s, cx| s.set_value(model, window, cx));
        e.template.update(cx, |s, cx| s.set_value(template, window, cx));
        cx.notify();
    }

    fn save_recipe(&mut self, cx: &mut Context<Self>) {
        let root = self.root.clone();
        let Some(e) = self.recipes.as_mut() else { return };
        let model = e.model.read(cx).value().trim().to_string();
        let template = e.template.read(cx).value().to_string();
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

    pub(super) fn recipes_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let e = self.recipes.as_ref()?;
        let p = pal(cx);
        let size = window.viewport_size();
        let actions = segmented(cx).children(Action::ALL.iter().enumerate().map(|(i, &a)| {
            seg(("rcp-action", i), t(a.key()), a == e.action, cx)
                .on_click(cx.listener(move |this, _, window, cx| {
                    if let Some(e) = this.recipes.as_mut() {
                        e.action = a;
                    }
                    this.load_recipe(window, cx);
                }))
                .into_any_element()
        }));
        let scope = segmented(cx)
            .child(seg("rcp-global", t("recipe.global"), !e.repo, cx).on_click(cx.listener(|this, _, window, cx| {
                if let Some(e) = this.recipes.as_mut() {
                    e.repo = false;
                }
                this.load_recipe(window, cx);
            })))
            .child(seg("rcp-repo", t("recipe.repo"), e.repo, cx).on_click(cx.listener(|this, _, window, cx| {
                if let Some(e) = this.recipes.as_mut() {
                    e.repo = true;
                }
                this.load_recipe(window, cx);
            })));
        let agent_label = e.agent.map(|a| a.label().to_string()).unwrap_or_else(|| t("recipe.agent_default"));
        let mut agents = vec![menu_item("rcp-agent-none", t("recipe.agent_default"), e.agent.is_none(), cx)
            .on_click(cx.listener(|this, _, _, cx| {
                if let Some(e) = this.recipes.as_mut() {
                    e.agent = None;
                    e.agent_menu = false;
                }
                cx.notify();
            }))
            .into_any_element()];
        for (i, k) in AgentKind::all().enumerate().filter(|(_, k)| e.agent == Some(*k) || !cosmo_core::providers::detect::hidden(*k)) {
            agents.push(
                menu_item(("rcp-agent", i), k.label(), e.agent == Some(k), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(e) = this.recipes.as_mut() {
                            e.agent = Some(k);
                            e.agent_menu = false;
                        }
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        let agent = col().child(select("rcp-agent-pick", agent_label, None, e.agent_menu, cx).on_click(cx.listener(|this, _, _, cx| {
            if let Some(e) = this.recipes.as_mut() {
                e.agent_menu = !e.agent_menu;
            }
            cx.notify();
        }))).when(e.agent_menu, |d| {
            d.child(menu_w(agents, 240., cx.listener(|this, _, _, cx| {
                if let Some(e) = this.recipes.as_mut() {
                    e.agent_menu = false;
                }
                cx.notify();
            }), cx))
        });
        let effort = segmented(cx)
            .child(seg("rcp-eff-none", t("recipe.agent_default"), e.effort.is_none(), cx).on_click(cx.listener(|this, _, _, cx| {
                if let Some(e) = this.recipes.as_mut() {
                    e.effort = None;
                }
                cx.notify();
            })))
            .children(Effort::ALL.iter().skip(1).enumerate().map(|(i, &ef)| {
                seg(("rcp-eff", i), t(ef.key()), e.effort == Some(ef), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(e) = this.recipes.as_mut() {
                            e.effort = Some(ef);
                        }
                        cx.notify();
                    }))
                    .into_any_element()
            }));
        let vars = e.action.variables().iter().map(|v| format!("{{{v}}}")).collect::<Vec<_>>().join("  ");
        let overrides = e.all.overrides();
        let note = (!overrides.is_empty()).then(|| {
            let lines: Vec<String> = overrides.iter().map(|(repo, acts)| format!("{repo}: {}", acts.iter().map(|a| t(a.key())).collect::<Vec<_>>().join(", "))).collect();
            col().gap(px(2.)).p(px(8.)).rounded(px(6.)).bg(p.bg_sunk).text_size(px(11.)).text_color(p.fg3).child(div().font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(t("recipe.overrides"))).children(lines.into_iter().map(|l| div().min_w_0().truncate().child(l)))
        });
        let text_note = (!e.action.is_text()).then(|| muted(t("recipe.launch_note"), cx));
        let body = col()
            .p(px(16.))
            .gap(px(12.))
            .child(div().id("rcp-actions").overflow_x_scroll().child(actions))
            .child(row().gap(px(8.)).child(div().text_size(px(12.)).text_color(p.fg3).child(t("recipe.scope"))).child(scope))
            .child(field(t("recipe.agent"), agent, cx))
            .child(field(t("recipe.model"), text_field(&e.model, false, cx), cx))
            .child(field(t("recipe.effort"), effort, cx))
            .child(field(t("recipe.template"), div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&e.template)), cx))
            .child(div().text_size(px(11.)).text_color(p.fg3).font_family(crate::fonts::MONO).whitespace_normal().child(tf("recipe.variables", &[("vars", &vars)])))
            .children(text_note)
            .children(note);
        let close = icon_button_sized("rcp-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
            this.recipes = None;
            cx.notify();
        }));
        let footer = modal_footer(
            div(),
            row()
                .gap(px(8.))
                .child(btn("rcp-cancel", t("common.close"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.recipes = None;
                    cx.notify();
                })))
                .child(btn("rcp-save", t("recipe.save"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.save_recipe(cx)))),
            cx,
        );
        crate::ui::webview::note_cover();
        Some(
            deferred(
                anchored().position(point(px(0.), px(0.))).child(crate::ui::motion::fade_in(
                    div()
                        .w(size.width)
                        .h(size.height)
                        .bg(p.scrim)
                        .flex()
                        .flex_col()
                        .items_center()
                        .justify_center()
                        .occlude()
                        .child(crate::ui::motion::enter(modal(cx).w(px(620.)).max_h(size.height - px(80.)).child(modal_header(t("recipe.title"), Some(ico(IconName::Sparkles, 16., p.accent_text).into_any_element()), None, close, cx)).child(div().id("rcp-body").flex_1().min_h_0().overflow_y_scrollbar().child(body)).child(footer), "recipe-in", 0., 8., crate::ui::motion::SLOW)),
                    "recipe-scrim-in",
                    crate::ui::motion::QUICK,
                )),
            )
            .with_priority(3)
            .into_any_element(),
        )
    }
}
