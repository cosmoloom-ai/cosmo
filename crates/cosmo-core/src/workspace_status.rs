//! Lanes of the Workspace Board. Each worktree card sits in one lane: the
//! status kept in its metadata ([`crate::worktree_meta`], set by dragging a
//! card or by an agent with `cosmo worktree set --workspace-status`). A
//! status nobody defines (or none) puts the card in the "in-progress" lane,
//! or the first lane when that one was removed.
//!
//! Cosmo starts with four lanes (Todo, In progress, In review, Done); the
//! user renames, recolours, reorders, adds and removes them. The lanes and
//! the board's column width are a per-computer setting in
//! `<config dir>/workspace-board.json`.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Column width of the board in pixels: default and bounds.
pub const COLUMN_WIDTH_DEFAULT: u32 = 300;
pub const COLUMN_WIDTH_MIN: u32 = 240;
pub const COLUMN_WIDTH_MAX: u32 = 480;

/// Longest lane name kept (in characters).
const LABEL_MAX: usize = 40;

/// The lane cards without a known status go to.
pub const DEFAULT_STATUS: &str = "in-progress";

/// Colour names a lane can use: the app's tones plus its three state
/// colours (running, waiting, done). The UI maps them to the theme.
pub const COLORS: [&str; 11] = ["plain", "blue", "teal", "violet", "orange", "green", "red", "gray", "running", "waiting", "done"];

/// Icon names a lane can use (the UI maps them to its icon set).
pub const ICONS: [&str; 13] = ["ring", "dot", "spinner", "dashed", "ellipsis", "pull-request", "timer", "flag", "alert", "pause", "play", "check", "ban"];

/// Colour and icon of a lane added by the user until they pick others.
const NEW_ICON: &str = "dot";

/// One lane.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatusDef {
    pub id: String,
    pub label: String,
    pub color: String,
    pub icon: String,
}

/// The built-in lanes: id, English name, colour, icon.
const BUILT_IN: [(&str, &str, &str, &str); 4] = [
    ("todo", "Todo", "plain", "ring"),
    ("in-progress", "In progress", "running", "spinner"),
    ("in-review", "In review", "waiting", "pull-request"),
    ("completed", "Done", "done", "check"),
];

impl StatusDef {
    fn built_in((id, label, color, icon): (&str, &str, &str, &str)) -> StatusDef {
        StatusDef { id: id.to_owned(), label: label.to_owned(), color: color.to_owned(), icon: icon.to_owned() }
    }

    /// A built-in lane still under its built-in name (shown translated).
    pub fn is_default_label(&self) -> bool {
        BUILT_IN.iter().any(|(id, label, _, _)| self.id == *id && self.label == *label)
    }
}

/// The lanes a new board has.
pub fn defaults() -> Vec<StatusDef> {
    BUILT_IN.into_iter().map(StatusDef::built_in).collect()
}

/// An id made from a name: lower-case ASCII letters and digits, runs of
/// anything else as one dash.
fn id_from(text: &str) -> String {
    let mut id = String::new();
    for c in text.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            id.push(c);
        } else if !id.is_empty() && !id.ends_with('-') {
            id.push('-');
        }
    }
    while id.ends_with('-') {
        id.pop();
    }
    if id.is_empty() { "status".to_owned() } else { id }
}

/// A name with its whitespace collapsed and its length capped; `fallback`
/// when nothing is left.
fn tidy_label(label: &str, fallback: &str) -> String {
    let words: Vec<&str> = label.split_whitespace().collect();
    if words.is_empty() {
        return fallback.to_owned();
    }
    words.join(" ").chars().take(LABEL_MAX).collect()
}

/// A new id for `label` that none of `taken` has: the name's id, else
/// with `-2`, `-3`… appended.
pub fn make_id(label: &str, taken: &[StatusDef]) -> String {
    let stem = id_from(label);
    let free = |candidate: &str| taken.iter().all(|s| s.id != candidate);
    if free(&stem) {
        return stem;
    }
    (2..)
        .map(|n| format!("{stem}-{n}"))
        .take(1000)
        .find(|c| free(c))
        .unwrap_or_else(|| crate::model::new_id("status"))
}

/// A saved lane list made usable: names tidied (a blank one becomes
/// "Status <n>"), ids unique, colours and icons Cosmo doesn't know
/// replaced (a built-in lane gets its own back, others a colour by
/// position and the plain icon). No lanes at all: the built-in ones.
pub fn normalize(saved: Vec<StatusDef>) -> Vec<StatusDef> {
    let mut lanes: Vec<StatusDef> = Vec::with_capacity(saved.len());
    for (pos, lane) in saved.into_iter().enumerate() {
        let label = tidy_label(&lane.label, &format!("Status {}", lanes.len() + 1));
        let wanted = if lane.id.trim().is_empty() { id_from(&label) } else { id_from(&lane.id) };
        let id = if lanes.iter().any(|l| l.id == wanted) { make_id(&label, &lanes) } else { wanted };
        let built_in = BUILT_IN.iter().find(|b| b.0 == id);
        let color = match COLORS.contains(&lane.color.as_str()) {
            true => lane.color,
            false => built_in.map_or(COLORS[pos % COLORS.len()], |b| b.2).to_owned(),
        };
        let icon = match ICONS.contains(&lane.icon.as_str()) {
            true => lane.icon,
            false => built_in.map_or(NEW_ICON, |b| b.3).to_owned(),
        };
        lanes.push(StatusDef { id, label, color, icon });
    }
    if lanes.is_empty() { defaults() } else { lanes }
}

/// The lane a card with `status` sits in (see the module notes).
pub fn lane_of<'a>(status: Option<&str>, lanes: &'a [StatusDef]) -> Option<&'a StatusDef> {
    let by_id = |id: &str| lanes.iter().find(|l| l.id == id);
    status.and_then(by_id).or_else(|| by_id(DEFAULT_STATUS)).or(lanes.first())
}

pub fn clamp_width(w: u32) -> u32 {
    w.clamp(COLUMN_WIDTH_MIN, COLUMN_WIDTH_MAX)
}

/// The board's settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Board {
    pub statuses: Vec<StatusDef>,
    pub column_width: u32,
}

impl Default for Board {
    fn default() -> Self {
        Board { statuses: defaults(), column_width: COLUMN_WIDTH_DEFAULT }
    }
}

fn settings_file() -> PathBuf {
    crate::config::AppConfig::dir().join("workspace-board.json")
}

/// The next entry of `list` after `current` (the first when unknown).
fn next_in(list: &[&str], current: &str) -> String {
    let at = list.iter().position(|v| *v == current).map_or(0, |i| (i + 1) % list.len());
    list[at].to_owned()
}

impl Board {
    pub fn load() -> Board {
        let saved: Board = crate::store::read_json(&settings_file());
        Board { statuses: normalize(saved.statuses), column_width: clamp_width(saved.column_width) }
    }

    pub fn save(&self) -> anyhow::Result<()> {
        let file = settings_file();
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        crate::store::write_json(&file, self)
    }

    fn lane_mut(&mut self, id: &str) -> Option<&mut StatusDef> {
        self.statuses.iter_mut().find(|l| l.id == id)
    }

    /// A new lane at the end named `label` (numbered when the name is
    /// taken: "New status 2"); returns its id.
    pub fn add(&mut self, label: &str) -> String {
        let taken = |name: &str| self.statuses.iter().any(|l| l.label == name);
        let name = std::iter::once(label.to_owned()).chain((2..).map(|n| format!("{label} {n}"))).find(|n| !taken(n)).unwrap_or_default();
        let id = make_id(&name, &self.statuses);
        let color = COLORS[self.statuses.len() % COLORS.len()].to_owned();
        self.statuses.push(StatusDef { id: id.clone(), label: name, color, icon: NEW_ICON.to_owned() });
        id
    }

    /// Remove a lane; never the last one (a board always has a lane).
    pub fn remove(&mut self, id: &str) -> bool {
        match self.statuses.iter().position(|l| l.id == id) {
            Some(at) if self.statuses.len() > 1 => {
                self.statuses.remove(at);
                true
            }
            _ => false,
        }
    }

    /// Move a lane `by` places (-1 left, 1 right) when there is room.
    pub fn shift(&mut self, id: &str, by: i32) {
        let Some(from) = self.statuses.iter().position(|l| l.id == id) else { return };
        if let Some(to) = from.checked_add_signed(by as isize).filter(|to| *to < self.statuses.len()) {
            self.statuses.swap(from, to);
        }
    }

    pub fn rename(&mut self, id: &str, label: &str) {
        if let Some(lane) = self.lane_mut(id) {
            lane.label = tidy_label(label, &lane.label);
        }
    }

    /// The lane's next colour (the picker cycles through [`COLORS`]).
    pub fn cycle_color(&mut self, id: &str) {
        if let Some(lane) = self.lane_mut(id) {
            lane.color = next_in(&COLORS, &lane.color);
        }
    }

    /// The lane's next icon (through [`ICONS`]).
    pub fn cycle_icon(&mut self, id: &str) {
        if let Some(lane) = self.lane_mut(id) {
            lane.icon = next_in(&ICONS, &lane.icon);
        }
    }
}

/// Board search: every word of `query` appears (any case) in one of the
/// card's `fields` (name, branch, comment, lane…).
pub fn matches(query: &str, fields: &[&str]) -> bool {
    let fields: Vec<String> = fields.iter().map(|f| f.to_lowercase()).collect();
    query.split_whitespace().map(str::to_lowercase).all(|word| fields.iter().any(|f| f.contains(&word)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lane(id: &str, label: &str, color: &str, icon: &str) -> StatusDef {
        StatusDef { id: id.into(), label: label.into(), color: color.into(), icon: icon.into() }
    }

    #[test]
    fn built_in_lanes_and_the_fallback_lane() {
        let d = defaults();
        assert_eq!(d.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), crate::worktree_meta::STATUSES);
        assert!(d.iter().all(|l| COLORS.contains(&l.color.as_str()) && ICONS.contains(&l.icon.as_str())));
        assert!(d.iter().all(StatusDef::is_default_label));
        assert_eq!(lane_of(None, &d).unwrap().id, "in-progress");
        assert_eq!(lane_of(Some("in-review"), &d).unwrap().id, "in-review");
        assert_eq!(lane_of(Some("gone"), &d).unwrap().id, "in-progress");
        let custom = vec![lane("a", "A", "blue", "flag")];
        assert_eq!(lane_of(Some("x"), &custom).unwrap().id, "a");
        assert!(lane_of(None, &[]).is_none());
    }

    #[test]
    fn saved_lists_are_repaired() {
        let n = normalize(vec![lane("", "  Waiting   on QA ", "nope", "nope"), lane("waiting-on-qa", "Again", "red", "flag"), lane("completed", "", "", ""), lane("Ops / Infra", "x", "teal", "dot")]);
        assert_eq!((n[0].id.as_str(), n[0].label.as_str()), ("waiting-on-qa", "Waiting on QA"));
        assert!(COLORS.contains(&n[0].color.as_str()));
        assert_eq!(n[0].icon, NEW_ICON);
        assert_eq!(n[1].id, "again", "a taken id is made from the name");
        assert_eq!((n[1].color.as_str(), n[1].icon.as_str()), ("red", "flag"));
        assert_eq!((n[2].label.as_str(), n[2].color.as_str(), n[2].icon.as_str()), ("Status 3", "done", "check"), "a built-in lane gets its look back");
        assert_eq!(n[3].id, "ops-infra");
        assert_eq!(normalize(vec![]), defaults());
        assert_eq!(tidy_label(&"x".repeat(100), "f").len(), LABEL_MAX);
    }

    #[test]
    fn ids_are_unique() {
        assert_eq!(make_id("Todo", &defaults()), "todo-2");
        assert_eq!(make_id("  !!  ", &[]), "status");
        assert_eq!(id_from("Ready -- to ship!"), "ready-to-ship");
    }

    #[test]
    fn board_edits() {
        let mut b = Board::default();
        assert_eq!(b.add("New status"), "new-status");
        assert_eq!(b.add("New status"), "new-status-2");
        assert_eq!(b.statuses[5].label, "New status 2");
        b.shift("new-status", -1);
        assert_eq!(b.statuses[3].id, "new-status");
        b.shift("todo", -1);
        assert_eq!(b.statuses[0].id, "todo", "no room on the left");
        b.rename("new-status", "  Blocked ");
        assert_eq!(b.statuses[3].label, "Blocked");
        b.rename("new-status", "   ");
        assert_eq!(b.statuses[3].label, "Blocked", "a blank name keeps the old one");
        b.cycle_color("todo");
        assert_eq!(b.statuses[0].color, "blue");
        b.cycle_icon("completed");
        assert_eq!(b.statuses.iter().find(|l| l.id == "completed").unwrap().icon, "ban");
        assert!(b.remove("todo"));
        assert!(!b.remove("todo"));
        let mut one = Board { statuses: vec![lane("a", "A", "blue", "flag")], column_width: 9 };
        assert!(!one.remove("a"));
        assert_eq!(clamp_width(one.column_width), COLUMN_WIDTH_MIN);
        one.column_width = 9999;
        assert_eq!(clamp_width(one.column_width), COLUMN_WIDTH_MAX);
    }

    #[test]
    fn search_matches_every_word() {
        assert!(matches("fix login", &["Fix the login page", "feature/login"]));
        assert!(!matches("fix signup", &["Fix the login page"]));
        assert!(matches("", &["x"]));
    }
}
