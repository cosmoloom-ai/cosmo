//! New diagram: pick one or more kinds, then start blank, let the default
//! agent draw them (one shot each, one after another, with progress per
//! kind), hand them to an agent as a task, or paste a hardware source /
//! model summary (format recognised from the text) and import it.

use super::{DiagramsPage, kind_icon};
use crate::pages::{report, ws};
use crate::state::UiRequest;
use crate::ui::*;
use cosmo_core::diagrams::import::{self, Format, Labels};
use cosmo_core::diagrams::{Group, Kind};
use gpui_kit::*;
use serde::Serialize;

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
    /// Where results strayed from the Manifest's platform, shown when the batch ends.
    pub warnings: Vec<String>,
}

impl DiagramsPage {
    pub(super) fn ask_new(&mut self, cx: &mut Context<Self>) {
        let kinds = self.picked_kinds();
        if kinds.is_empty() {
            report::<()>(&self.state, Err(anyhow::anyhow!(t("diagrams.pick_kind"))), None, cx);
            return;
        }
        let subject = self.subject.clone();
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

    pub(super) fn open_source_file(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: false, prompt: Some(t("diagrams.open_file").into()) });
        cx.spawn_in(window, async move |this, cx| {
            let Ok(Ok(Some(paths))) = rx.await else { return };
            let Some(path) = paths.into_iter().next() else { return };
            let too_big = std::fs::metadata(&path).map(|m| m.len() > (import::MAX_IMPORT_CHARS as u64) * 4).unwrap_or(true);
            let text = if too_big { None } else { std::fs::read_to_string(&path).ok() };
            let _ = this.update_in(cx, |this, _, cx| match text {
                Some(text) => {
                    // The paste box starts again with the file's text.
                    this.paste_format = import::detect(&text);
                    this.paste = text;
                    this.fields_n += 1;
                    cx.notify();
                }
                None => this.state.update(cx, |s, cx| {
                    s.toast(t("diagrams.open_failed"), true);
                    cx.notify();
                }),
            });
        })
        .detach();
    }

    pub(super) fn run_import(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.paste.clone();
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
                        this.paste.clear();
                        this.fields_n += 1;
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
        self.batch = Some(Batch { items: kinds.into_iter().map(|k| (k, ItemState::Queued)).collect(), cancel: false, running: true, warnings: vec![] });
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
    fn next_item(&mut self, cx: &mut Context<Self>) -> Option<(usize, Kind, Option<Task<Option<anyhow::Result<(cosmo_core::diagrams::Diagram, Option<String>)>>>>)> {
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

    fn finish_item(&mut self, ix: usize, kind: Kind, res: anyhow::Result<(cosmo_core::diagrams::Diagram, Option<String>)>, cx: &mut Context<Self>) {
        let (_, name) = self.subject_name(kind, cx);
        let state = match res.and_then(|(d, warning)| {
            let key = self.save_new(d, &name, cx)?;
            if let (Some(w), Some(b)) = (warning, self.batch.as_mut()) {
                b.warnings.push(w);
            }
            Ok(key)
        }) {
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
        // After the summary toast, so the platform notice is the one that stays.
        let warning = (!b.warnings.is_empty()).then(|| b.warnings.join(" "));
        // One kind: as before — it opens, or its error shows and the creator stays.
        if total == 1 {
            let item = b.items[0].1.clone();
            self.batch = None;
            match item {
                ItemState::Done(key) => {
                    report(&self.state, Ok(()), Some(t("diagrams.created")), cx);
                    self.platform_notice(warning, cx);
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
        self.platform_notice(warning, cx);
        cx.notify();
    }

    /// Close the finished list: the first diagram made opens.
    pub(super) fn close_batch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let first = self.batch.take().and_then(|b| b.items.into_iter().find_map(|it| if let ItemState::Done(k) = it.1 { Some(k) } else { None }));
        match first {
            Some(key) => self.open(key, window, cx),
            None => cx.notify(),
        }
    }

    /// Progress of a "Generate": one row per kind.
    pub(crate) fn batch_snap(&self) -> Option<BatchSnap> {
        let b = self.batch.as_ref()?;
        let total = b.items.len();
        let finished = b.items.iter().filter(|it| !matches!(it.1, ItemState::Queued | ItemState::Generating)).count();
        let queued = b.items.iter().any(|it| it.1 == ItemState::Queued);
        let items = b
            .items
            .iter()
            .map(|(k, st)| {
                let (state, status, label, color) = match st {
                    ItemState::Queued => ("queued", "idle", t("diagrams.item_queued"), "fg3"),
                    ItemState::Generating => ("generating", "working", t("diagrams.item_generating"), "fg2"),
                    ItemState::Done(_) => ("done", "done", t("diagrams.item_done"), "fg2"),
                    ItemState::Failed(_) => ("failed", "error", t("diagrams.item_failed"), "st_err"),
                    ItemState::Cancelled => ("cancelled", "idle", t("diagrams.item_cancelled"), "fg3"),
                };
                BatchItem {
                    icon: kind_icon(*k),
                    label: t(&k.key()),
                    state,
                    status,
                    state_label: label,
                    color,
                    error: match st {
                        ItemState::Failed(e) => Some(e.chars().take(240).collect()),
                        _ => None,
                    },
                    open: match st {
                        ItemState::Done(key) => Some(key.clone()),
                        _ => None,
                    },
                }
            })
            .collect();
        Some(BatchSnap {
            running: b.running,
            title: if b.running { t("diagrams.batch_title") } else { t("project.diagrams") },
            progress: tf("diagrams.batch_progress", &[("done", &finished.to_string()), ("n", &total.to_string())]),
            can_cancel: b.running && queued && !b.cancel,
            items,
        })
    }

    /// The creator: kinds by group, the subject, Generate / blank / ask, and
    /// the import box.
    pub(crate) fn creator_snap(&self) -> CreatorSnap {
        let groups = Group::ALL
            .iter()
            .map(|&g| KindGroup {
                label: t(g.key()),
                kinds: Kind::ALL
                    .into_iter()
                    // the blank canvas has its own card above the kinds
                    .filter(|k| k.group() == g && *k != Kind::Freeform)
                    .map(|k| KindCard { id: k.id(), icon: kind_icon(k), label: t(&k.key()), desc: t(&format!("{}.desc", k.key())), sel: self.kinds.contains(&k) })
                    .collect(),
            })
            .collect();
        let n = self.kinds.len();
        CreatorSnap {
            groups,
            n: self.fields_n,
            subject: self.subject.clone(),
            paste: self.paste.clone(),
            generate_label: if n > 1 { tf("diagrams.generate_n", &[("n", &n.to_string())]) } else { t("diagrams.generate") },
            detected: self.paste_format.map(|f| f.name().to_string()),
            format_label: self.paste_format.map(|f| f.name().to_string()).unwrap_or_else(|| t("diagrams.format")),
            formats: Format::ALL.iter().map(|f| FormatSnap { name: f.name().to_string(), on: self.paste_format == Some(*f) }).collect(),
            note: self.paste_note.clone().map(|(text, err)| Note { text, err }),
        }
    }
}

#[derive(Serialize)]
pub(crate) struct BatchItem {
    icon: &'static str,
    label: String,
    state: &'static str,
    status: &'static str,
    state_label: String,
    color: &'static str,
    error: Option<String>,
    open: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct BatchSnap {
    running: bool,
    title: String,
    progress: String,
    can_cancel: bool,
    items: Vec<BatchItem>,
}

#[derive(Serialize)]
pub(crate) struct KindCard {
    id: &'static str,
    icon: &'static str,
    label: String,
    desc: String,
    sel: bool,
}

#[derive(Serialize)]
pub(crate) struct KindGroup {
    label: String,
    kinds: Vec<KindCard>,
}

#[derive(Serialize)]
pub(crate) struct FormatSnap {
    name: String,
    on: bool,
}

#[derive(Serialize)]
pub(crate) struct Note {
    text: String,
    err: bool,
}

#[derive(Serialize)]
pub(crate) struct CreatorSnap {
    groups: Vec<KindGroup>,
    n: u64,
    subject: String,
    paste: String,
    generate_label: String,
    detected: Option<String>,
    format_label: String,
    formats: Vec<FormatSnap>,
    note: Option<Note>,
}

/// The words for an importer warning.
pub(super) fn warning_text(w: &import::Warning) -> String {
    let mut s = t(&format!("diagrams.warn_{}", w.code));
    if s.starts_with("diagrams.warn_") {
        s = w.code.clone();
    }
    s.replace("{n}", &w.n.map(|n| n.to_string()).unwrap_or_default()).replace("{name}", w.name.as_deref().unwrap_or(""))
}
