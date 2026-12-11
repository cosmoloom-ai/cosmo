//! New diagram: pick one or more kinds, then start blank, let the default
//! agent draw them (one shot each, one after another, with progress per
//! kind), hand them to an agent as a task, or paste a hardware source /
//! model summary (format recognised from the text) and import it.

use super::{DiagramsPage, kind_icon};
use crate::pages::{report, ws};
use crate::state::UiRequest;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::diagrams::import::{self, Format, Labels};
use cosmo_core::diagrams::{Group, Kind};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::Textarea;
use gpui_kit::*;

/// Where one kind of a "Generate" stands.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum ItemState {
    Queued,
    Generating,
    /// Saved under this key.
    Done(String),
    Failed(String),
    Cancelled,
}

/// The kinds of one "Generate", made one after another in order.
pub(crate) struct Batch {
    pub items: Vec<(Kind, ItemState)>,
    /// Cancel the rest: the one being made finishes, the queued ones do not start.
    pub cancel: bool,
    pub running: bool,
}

impl DiagramsPage {
    fn ask_new(&mut self, cx: &mut Context<Self>) {
        let kinds = self.picked_kinds();
        if kinds.is_empty() {
            report::<()>(&self.state, Err(anyhow::anyhow!(t("diagrams.pick_kind"))), None, cx);
            return;
        }
        let subject = self.subject.read(cx).value().to_string();
        let what = if subject.trim().is_empty() { "the whole system".to_string() } else { subject.clone() };
        let file = |kind: Kind| cosmo_core::model::slug(&format!("{} {subject}", kind.id()));
        let prompt = if let [kind] = kinds[..] {
            format!(
                "Draw a {} diagram (kind `{}`) of {what} and save it as `.cosmo/diagrams/{}.json` in the Cosmo diagram format v1 \
(nodes with id, type, label, description, data; edges with id, source, target, type, label, data; omit positions). \
Allowed node types: {}. Allowed edge types: {}. Base it on the code and the project's requirements; never guess numbers.",
                t(&kind.key()),
                kind.id(),
                file(kind),
                kind.rules().0.join(", "),
                kind.rules().1.join(", ")
            )
        } else {
            let list: Vec<String> = kinds
                .iter()
                .map(|&k| format!("- a {} diagram (kind `{}`) saved as `.cosmo/diagrams/{}.json`; node types: {}; edge types: {}", t(&k.key()), k.id(), file(k), k.rules().0.join(", "), k.rules().1.join(", ")))
                .collect();
            format!(
                "Draw these diagrams of {what}, one file each, in the Cosmo diagram format v1 \
(nodes with id, type, label, description, data; edges with id, source, target, type, label, data; omit positions):\n{}\n\
Base them on the code and the project's requirements; never guess numbers.",
                list.join("\n")
            )
        };
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(prompt));
            cx.notify();
        });
    }

    fn open_source_file(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some(t("diagrams.open_file").into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(path) = paths.into_iter().next() else { return };
            let too_big = std::fs::metadata(&path).map(|m| m.len() > (import::MAX_IMPORT_CHARS as u64) * 4).unwrap_or(true);
            let text = if too_big { None } else { std::fs::read_to_string(&path).ok() };
            let _ = this.update_in(cx, |this, window, cx| match text {
                Some(text) => {
                    this.paste.update(cx, |s, cx| s.set_value(text, window, cx));
                }
                None => this.state.update(cx, |s, cx| {
                    s.toast(t("diagrams.open_failed"), true);
                    cx.notify();
                }),
            });
        })
        .detach();
    }

    fn run_import(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.paste.read(cx).value().to_string();
        let Some(format) = self.paste_format else {
            self.paste_note = Some((t("diagrams.import_unknown"), true));
            cx.notify();
            return;
        };
        let (inputs, outputs, device) = (t("diagrams.inputs"), t("diagrams.outputs"), t("diagrams.unknown_device"));
        self.busy = Some(t("diagrams.importing").into());
        cx.notify();
        let job = blocking(cx, move || {
            let dev = move |bus: &str| device.replace("{bus}", bus);
            let labels = Labels { inputs: &inputs, outputs: &outputs, unknown_device: &dev };
            import::import(&text, format, &labels)
        });
        cx.spawn_in(window, async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err("interrupted".into()));
            let _ = this.update_in(cx, |this, window, cx| {
                this.busy = None;
                match res {
                    Ok(Some(mut r)) => {
                        let title = format!("{} · {}", r.name, format.name());
                        r.diagram.title = title.clone();
                        let mut note = tf("diagrams.imported", &[("items", &r.items.to_string()), ("links", &r.links.to_string())]);
                        if r.omitted > 0 {
                            note.push_str(&format!(" · {}", tf("diagrams.omitted", &[("n", &r.omitted.to_string())])));
                        }
                        let warnings: Vec<String> = r.warnings.iter().map(warning_text).collect();
                        if !warnings.is_empty() {
                            note.push_str(&format!("\n{}", warnings.join("\n")));
                        }
                        this.state.update(cx, |s, cx| {
                            s.toast(note, false);
                            cx.notify();
                        });
                        this.paste_note = None;
                        this.paste.update(cx, |s, cx| s.set_value("", window, cx));
                        this.add_diagram(r.diagram, &title, window, cx);
                    }
                    Ok(None) => this.paste_note = Some((tf("diagrams.import_none", &[("format", format.name())]), true)),
                    Err(e) => this.paste_note = Some((e, true)),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// "Generate": each picked kind in order through the one-diagram path;
    /// a failure is noted on its row and the next one starts.
    pub(crate) fn create_ai(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.batch.as_ref().is_some_and(|b| b.running) || ws(&self.state, cx).is_none() {
            return;
        }
        let kinds = self.picked_kinds();
        if kinds.is_empty() {
            report::<()>(&self.state, Err(anyhow::anyhow!(t("diagrams.pick_kind"))), None, cx);
            return;
        }
        self.batch = Some(Batch { items: kinds.into_iter().map(|k| (k, ItemState::Queued)).collect(), cancel: false, running: true });
        cx.notify();
        cx.spawn_in(window, async move |this, cx| {
            loop {
                let Ok(Some((ix, kind, job))) = this.update(cx, |this, cx| this.next_item(cx)) else { break };
                let res = match job {
                    Some(job) => job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted"))),
                    None => Err(anyhow::anyhow!("no workspace")),
                };
                if this.update(cx, |this, cx| this.finish_item(ix, kind, res, cx)).is_err() {
                    return;
                }
            }
            let _ = this.update_in(cx, |this, window, cx| this.finish_batch(window, cx));
        })
        .detach();
    }

    /// Start the next queued kind (none when cancelled or all made).
    #[allow(clippy::type_complexity)]
    fn next_item(&mut self, cx: &mut Context<Self>) -> Option<(usize, Kind, Option<Task<Option<anyhow::Result<cosmo_core::diagrams::Diagram>>>>)> {
        let b = self.batch.as_mut()?;
        if b.cancel {
            for it in b.items.iter_mut().filter(|it| it.1 == ItemState::Queued) {
                it.1 = ItemState::Cancelled;
            }
            return None;
        }
        let ix = b.items.iter().position(|it| it.1 == ItemState::Queued)?;
        b.items[ix].1 = ItemState::Generating;
        let kind = b.items[ix].0;
        cx.notify();
        Some((ix, kind, self.generate_one(kind, cx)))
    }

    fn finish_item(&mut self, ix: usize, kind: Kind, res: anyhow::Result<cosmo_core::diagrams::Diagram>, cx: &mut Context<Self>) {
        let (_, name) = self.subject_name(kind, cx);
        let state = match res.and_then(|d| self.save_new(d, &name, cx)) {
            Ok(key) => ItemState::Done(key),
            Err(e) => ItemState::Failed(format!("{e}")),
        };
        if let Some(it) = self.batch.as_mut().and_then(|b| b.items.get_mut(ix)) {
            it.1 = state;
        }
        cx.notify();
    }

    fn finish_batch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(b) = self.batch.as_mut() else { return };
        b.running = false;
        let total = b.items.len();
        let made: Vec<String> = b.items.iter().filter_map(|it| if let ItemState::Done(k) = &it.1 { Some(k.clone()) } else { None }).collect();
        // One kind: as before — it opens, or its error shows and the creator stays.
        if total == 1 {
            let item = b.items[0].1.clone();
            self.batch = None;
            match item {
                ItemState::Done(key) => {
                    report(&self.state, Ok(()), Some(t("diagrams.created")), cx);
                    if self.creating {
                        self.open(key, window, cx);
                    }
                }
                ItemState::Failed(e) => {
                    report::<()>(&self.state, Err(anyhow::anyhow!(e)), None, cx);
                }
                _ => {}
            }
            cx.notify();
            return;
        }
        let msg = if made.len() == total { tf("diagrams.batch_done", &[("n", &total.to_string())]) } else { tf("diagrams.batch_some", &[("n", &made.len().to_string()), ("total", &total.to_string())]) };
        self.state.update(cx, |s, cx| {
            s.toast(msg, made.is_empty());
            cx.notify();
        });
        cx.notify();
    }

    /// Close the finished list: the first diagram made opens.
    fn close_batch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let first = self.batch.take().and_then(|b| b.items.into_iter().find_map(|it| if let ItemState::Done(k) = it.1 { Some(k) } else { None }));
        match first {
            Some(key) => self.open(key, window, cx),
            None => cx.notify(),
        }
    }

    /// Progress of a "Generate": one row per kind.
    pub(crate) fn batch_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(b) = self.batch.as_ref() else { return div().into_any_element() };
        let total = b.items.len();
        let finished = b.items.iter().filter(|it| !matches!(it.1, ItemState::Queued | ItemState::Generating)).count();
        let queued = b.items.iter().any(|it| it.1 == ItemState::Queued);
        let head = row()
            .gap(px(8.))
            .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(if b.running { t("diagrams.batch_title") } else { t("project.diagrams") }))
            .child(muted(tf("diagrams.batch_progress", &[("done", &finished.to_string()), ("n", &total.to_string())]), cx))
            .child(div().flex_1())
            .when(b.running && queued && !b.cancel, |d| {
                d.child(btn("batch-cancel", t("diagrams.cancel_rest"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    if let Some(b) = this.batch.as_mut() {
                        b.cancel = true;
                    }
                    cx.notify();
                })))
            })
            .when(!b.running, |d| d.child(btn("batch-close", t("common.close"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, w, cx| this.close_batch(w, cx)))));
        let rows: Vec<AnyElement> = b
            .items
            .iter()
            .enumerate()
            .map(|(i, (k, st))| {
                let (mark, label, tag_id, color): (AnyElement, String, &str, Hsla) = match st {
                    ItemState::Queued => (status_dot(Status::Idle, cx).into_any_element(), t("diagrams.item_queued"), "queued", p.fg3),
                    ItemState::Generating => (working_dots(cx).into_any_element(), t("diagrams.item_generating"), "generating", p.fg2),
                    ItemState::Done(_) => (status_dot(Status::Done, cx).into_any_element(), t("diagrams.item_done"), "done", p.fg2),
                    ItemState::Failed(_) => (status_dot(Status::Error, cx).into_any_element(), t("diagrams.item_failed"), "failed", p.st_err),
                    ItemState::Cancelled => (status_dot(Status::Idle, cx).into_any_element(), t("diagrams.item_cancelled"), "cancelled", p.fg3),
                };
                let error = match st {
                    ItemState::Failed(e) => Some(e.chars().take(240).collect::<String>()),
                    _ => None,
                };
                let open = match st {
                    ItemState::Done(key) => Some(key.clone()),
                    _ => None,
                };
                div()
                    .id(("batch-item", i))
                    .p(px(12.))
                    .rounded(px(8.))
                    .bg(p.sheet)
                    .border_1()
                    .border_color(p.line)
                    .when(open.is_some(), |d| d.cursor_pointer().hover(|s| s.bg(p.hover)))
                    .child(
                        row()
                            .gap(px(10.))
                            .items_start()
                            .child(ico(kind_icon(*k), 16., p.fg3))
                            .child(
                                col()
                                    .flex_1()
                                    .min_w_0()
                                    .gap(px(2.))
                                    .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(t(&k.key())))
                                    .children(error.map(|e| div().text_size(px(12.)).line_height(px(17.)).text_color(p.st_err).whitespace_normal().child(e))),
                            )
                            .child(hit(SharedString::from(format!("batch-{tag_id}-{i}"))).flex().flex_row().items_center().gap(px(6.)).flex_none().text_size(px(12.)).text_color(color).child(mark).child(label)),
                    )
                    .when_some(open, |d, key| d.on_click(cx.listener(move |this, _, w, cx| {
                        this.batch = None;
                        this.open(key.clone(), w, cx);
                    })))
                    .into_any_element()
            })
            .collect();
        scroll("batch").child(col().max_w(px(640.)).w_full().mx_auto().p(px(28.)).gap(px(12.)).child(head).child(col().gap(px(8.)).children(rows))).into_any_element()
    }

    pub(crate) fn creator(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let groups: Vec<AnyElement> = Group::ALL
            .iter()
            .map(|&g| {
                let cards: Vec<AnyElement> = Kind::ALL
                    .into_iter()
                    .filter(|k| k.group() == g)
                    .map(|k| {
                        let sel = self.kinds.contains(&k);
                        hit(SharedString::from(format!("kind-{}", k.id())))
                            .p(px(12.))
                            .rounded(px(8.))
                            .bg(if sel { p.sel } else { p.sheet })
                            .border_1()
                            .border_color(if sel { crate::theme::alpha(p.accent, 0.5) } else { p.line })
                            .cursor_pointer()
                            .hover(|s| s.bg(p.hover))
                            .child(
                                row()
                                    .gap(px(10.))
                                    .items_start()
                                    .child(ico(kind_icon(k), 16., if sel { p.accent_text } else { p.fg3 }))
                                    .child(
                                        col()
                                            .gap(px(2.))
                                            .min_w_0()
                                            .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(t(&k.key())))
                                            .child(div().text_size(px(12.)).text_color(p.fg3).child(t(&format!("{}.desc", k.key())))),
                                    ),
                            )
                            .on_click(cx.listener(move |this, _, _, cx| this.toggle_kind(k, cx)))
                            .into_any_element()
                    })
                    .collect();
                col().gap(px(8.)).child(section_label(t(g.key()), cx)).child(div().grid().grid_cols(3).gap(px(8.)).children(cards)).into_any_element()
            })
            .collect();
        let focused = is_focused(&self.subject, window, cx);
        let n = self.kinds.len();
        let generate_label = if n > 1 { tf("diagrams.generate_n", &[("n", &n.to_string())]) } else { t("diagrams.generate") };
        let start = col()
            .gap(px(10.))
            .child(text_field(&self.subject, focused, cx))
            .child(
                row()
                    .gap(px(8.))
                    .child(div().flex_1().text_size(px(12.)).text_color(p.fg3).child(t("diagrams.generate_hint")))
                    .child(btn_icon("blank", IconName::FilePlus, t("diagrams.blank"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, w, cx| this.create_blank(w, cx))))
                    .child(btn_icon("ask-new-diagram", IconName::Bot, t("diagrams.ask_agent"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, _, cx| this.ask_new(cx))))
                    .child(btn_icon("generate", IconName::Sparkles, generate_label, Btn::Primary, false, cx).on_click(cx.listener(|this, _, w, cx| this.create_ai(w, cx)))),
            );
        let detected = match self.paste_format {
            Some(f) => tag(f.name(), Tone::Accent, cx).into_any_element(),
            None => div().text_size(px(12.)).text_color(p.fg3).child(t("diagrams.paste_formats")).into_any_element(),
        };
        let open = self.menu == Some(super::Menu::Field("import_format"));
        let format_items: Vec<AnyElement> = Format::ALL
            .iter()
            .enumerate()
            .map(|(i, f)| {
                let f = *f;
                menu_item(("fmt", i), f.name(), self.paste_format == Some(f), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.paste_format = Some(f);
                        this.menu = None;
                        cx.notify();
                    }))
                    .into_any_element()
            })
            .collect();
        let import_box = col()
            .gap(px(10.))
            .child(
                row()
                    .gap(px(8.))
                    .child(section_label(t("diagrams.import"), cx))
                    .child(detected)
                    .child(div().flex_1())
                    .child(
                        col()
                            .child(dropdown("fmt-choose", self.paste_format.map(|f| f.name().to_string()).unwrap_or_else(|| t("diagrams.format")), Some(IconName::FileCode), cx).w(px(240.)).on_click(cx.listener(|this, _, _, cx| {
                                let m = super::Menu::Field("import_format");
                                this.menu = if this.menu.as_ref() == Some(&m) { None } else { Some(m) };
                                cx.notify();
                            })))
                            .when(open, |d| d.child(menu_w(format_items, 240., Self::close_menu(cx), cx))),
                    )
                    .child(btn_icon("open-file", IconName::FolderOpen, t("diagrams.open_file"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, w, cx| this.open_source_file(w, cx)))),
            )
            .child(hit("paste").rounded(px(8.)).border_1().border_color(p.line_strong).p(px(4.)).font_family(crate::fonts::MONO).text_size(px(12.)).child(Textarea::new(&self.paste)))
            .child(
                row()
                    .gap(px(8.))
                    .children(self.paste_note.clone().map(|(text, err)| div().flex_1().text_size(px(12.)).text_color(if err { p.st_err } else { p.fg2 }).child(text)))
                    .child(div().flex_1())
                    .child(btn_icon("do-import", IconName::Import, t("diagrams.import"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, w, cx| this.run_import(w, cx)))),
            );
        scroll("creator")
            .child(
                col()
                    .max_w(px(940.))
                    .w_full()
                    .mx_auto()
                    .p(px(28.))
                    .gap(px(20.))
                    .children(groups)
                    .child(start)
                    .child(div().h(px(1.)).bg(p.line))
                    .child(import_box),
            )
            .into_any_element()
    }
}

/// The words for an importer warning.
pub(super) fn warning_text(w: &import::Warning) -> String {
    let mut s = t(&format!("diagrams.warn_{}", w.code));
    if s.starts_with("diagrams.warn_") {
        s = w.code.clone();
    }
    s.replace("{n}", &w.n.map(|n| n.to_string()).unwrap_or_default()).replace("{name}", w.name.as_deref().unwrap_or(""))
}
