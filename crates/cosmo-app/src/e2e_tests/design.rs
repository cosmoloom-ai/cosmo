//! Design steps and diagrams: a step's × in the Plan stepper, and
//! "Generate" with several diagram kinds (a fake one-shot agent; nothing
//! calls a real model).

use super::*;
use cosmo_core::pipeline::{self, Step};
use crate::state::{Place, ProjectView};

fn go(ui: &mut Ui, place: Place) {
    let st = ui.state();
    ui.cx.update(|_, cx| {
        st.update(cx, |s, cx| {
            s.place = place;
            cx.notify();
        })
    });
    ui.pump(300);
}

/// × on an optional step removes it at once when it holds no work, and
/// asks in the app first when it does (Cancel keeps it, Remove removes it).
#[test]
fn step_x_removes_a_step() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;
    // Architecture has run (work in it); Database is empty.
    pipeline::update_state(&store, |s| {
        s.steps.entry(Step::Architecture).or_default().enabled = true;
        s.steps.entry(Step::Architecture).or_default().ran_at = 1;
        s.steps.entry(Step::Database).or_default().enabled = true;
    })
    .unwrap();
    go(&mut ui, Place::Project(ProjectView::Plan));
    let enabled = |s: Step| pipeline::state(&store).step(s).enabled;

    // Stepper: Manifest, Intent, Requirements, Architecture, Database, Tasks.
    ui.click("step-Database");
    ui.click("rm-step-Database");
    assert!(!enabled(Step::Database), "an empty step goes at once");
    assert!(ui.bounds("confirm-ok").is_none(), "no question for an empty step");

    ui.click("step-Architecture");
    ui.click("rm-step-Architecture");
    assert!(ui.bounds("confirm-ok").is_some(), "a step with work asks first");
    ui.click("confirm-cancel");
    assert!(ui.bounds("confirm-ok").is_none());
    assert!(enabled(Step::Architecture), "Cancel keeps the step");
    ui.click("rm-step-Architecture");
    ui.click("confirm-ok");
    assert!(!enabled(Step::Architecture), "Remove removes it");
    assert!(ui.bounds("rm-step-Architecture").is_none());
    assert!(ui.close());
}

/// A one-shot agent for diagrams: logs each request's first line, fails
/// (no JSON) for the class diagram and draws two boxes for the rest.
fn diagram_agent(dir: &Path) -> PathBuf {
    std::fs::write(
        dir.join("diagram.json"),
        r#"{"version":1,"kind":"c4-container","title":"","nodes":[{"id":"Web","type":"container","label":"Web"},{"id":"Db","type":"database","label":"Db"}],"edges":[{"id":"e1","source":"Web","target":"Db","type":"uses","label":"reads"}]}"#,
    )
    .unwrap();
    if cfg!(windows) {
        let script = dir.join("fake-diagrams.cmd");
        std::fs::write(
            &script,
            "@echo off\r\n\
findstr \"^\" > \"%~dp0prompt.txt\"\r\n\
findstr /B /C:\"Draw a\" \"%~dp0prompt.txt\" >> \"%~dp0order.txt\"\r\n\
findstr /C:\"(kind uml-class)\" \"%~dp0prompt.txt\" >nul && (echo no diagram & exit /b 0)\r\n\
type \"%~dp0diagram.json\"\r\n",
        )
        .unwrap();
        script
    } else {
        let script = dir.join("fake-diagrams.sh");
        std::fs::write(
            &script,
            "#!/bin/sh\n\
D=\"$(dirname \"$0\")\"\n\
cat > \"$D/prompt.txt\"\n\
grep '^Draw a' \"$D/prompt.txt\" >> \"$D/order.txt\"\n\
if grep -qF '(kind uml-class)' \"$D/prompt.txt\"; then echo 'no diagram'; exit 0; fi\n\
cat \"$D/diagram.json\"\n",
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        script
    }
}

/// Three kinds picked: they are made one after another in the listed
/// order; the failing one is marked on its row and the next still runs.
#[test]
fn generate_several_diagrams_in_order_past_a_failure() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&diagram_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;
    go(&mut ui, Place::Project(ProjectView::Diagrams));

    // C4 container is picked already; add class (fails) and package.
    ui.click("kind-uml-package");
    ui.click("kind-uml-class");
    ui.scroll_down("creator");
    ui.click("generate");
    ui.wait("the batch to finish", 60, |ui| ui.bounds("batch-close").is_some());

    let order = std::fs::read_to_string(tools.join("order.txt")).unwrap_or_default();
    let kinds: Vec<&str> = order.lines().filter_map(|l| l.split("(kind ").nth(1)).map(|r| r.split(')').next().unwrap_or("")).collect();
    assert_eq!(kinds, ["c4-container", "uml-class", "uml-package"], "made in the listed order:\n{order}");
    assert!(ui.bounds("batch-done-0").is_some(), "the first is done");
    assert!(ui.bounds("batch-failed-1").is_some(), "the failure shows on its row");
    assert!(ui.bounds("batch-done-2").is_some(), "the one after the failure is made");
    let mut saved: Vec<String> = cosmo_core::diagrams::list(&store).into_iter().map(|(_, d)| d.kind).collect();
    saved.sort();
    assert_eq!(saved, ["c4-container", "uml-package"]);

    // Close opens the first diagram made.
    ui.click("batch-close");
    assert!(ui.bounds("batch-close").is_none());
    assert!(ui.close());
}

/// API Contracts sits under Diagrams: it lists the files in `contracts/`,
/// opens one readable (operations by tag, channels for events) and shows
/// its source.
#[test]
fn api_contracts_are_listed_and_shown() {
    let Some(_g) = setup() else { return };
    let root = repo();
    std::fs::create_dir_all(root.join("contracts")).unwrap();
    std::fs::write(
        root.join("contracts/openapi.yaml"),
        "openapi: 3.0.3\ninfo: {title: Shop, version: 1.0.0}\npaths:\n  /orders:\n    get:\n      tags: [orders]\n      summary: List orders\n      responses:\n        '200': {description: OK}\n    post:\n      tags: [orders]\n      summary: Place an order\n      requestBody:\n        content:\n          application/json:\n            schema: {type: object, properties: {sku: {type: string}}}\n      responses:\n        '201': {description: Created}\n",
    )
    .unwrap();
    std::fs::write(
        root.join("contracts/asyncapi.yaml"),
        "asyncapi: 3.0.0\ninfo: {title: Events, version: 1.0.0}\nchannels:\n  orders:\n    address: orders.placed\n    messages:\n      placed: {payload: {type: object, properties: {id: {type: string}}}}\noperations:\n  onPlaced:\n    action: receive\n    channel: {$ref: '#/channels/orders'}\n",
    )
    .unwrap();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    go(&mut ui, Place::Project(ProjectView::Contracts));

    assert!(ui.bounds("project.contracts").is_some(), "the nav item shows");
    assert!(ui.bounds("contract-0").is_some() && ui.bounds("contract-1").is_some(), "both files are listed under it");
    assert!(ui.bounds("jsui-error").is_none(), "the page draws");
    // asyncapi.yaml sorts first; then the OpenAPI file.
    ui.click("contract-1");
    assert!(ui.bounds("contract-op-0-1").is_some(), "both operations of the tag show");
    ui.click("contract-op-0-1");
    ui.click("contract-0");
    assert!(ui.bounds("contract-op-0-0").is_some(), "the event operation shows");
    ui.click("contract-source");
    assert!(ui.bounds("contract-op-0-0").is_none(), "the source replaces the overview");
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}

/// A blank canvas from the creator: shapes from its palette, a logo from
/// the picker's tree (searched), saved with the diagram.
#[test]
fn a_blank_canvas_takes_shapes_and_logos() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&fake_agent(&tools), &temp("cosmo-ui-wt")), &root);
    let store = ui.read(|s| s.ws.clone()).unwrap().store;
    go(&mut ui, Place::Project(ProjectView::Diagrams));

    ui.click_text("canvas-name");
    ui.type_text("Sketch");
    ui.click("create-canvas");
    let saved = cosmo_core::diagrams::list(&store);
    assert_eq!(saved.iter().map(|(_, d)| d.kind.as_str()).collect::<Vec<_>>(), ["freeform"], "a blank canvas is saved");
    assert!(saved[0].1.nodes.is_empty());

    ui.click("shape-box");
    assert!(ui.bounds("sel-logo").is_some(), "the new box is selected and its logo picker shows");
    ui.click("sel-logo");
    assert!(ui.bounds("logo-group-languages").is_some(), "the picker lists groups");
    ui.click("logo-group-database");
    assert!(ui.bounds("logo-postgresql").is_some(), "a group opens to its logos");
    ui.type_text("mongo");
    assert!(ui.bounds("logo-mongodb").is_some(), "the search finds a logo");
    assert!(ui.bounds("logo-postgresql").is_none(), "and hides the others");
    ui.click("logo-mongodb");
    ui.wait("the logo to be saved", 10, |ui| {
        ui.pump(200);
        cosmo_core::diagrams::list(&store).first().is_some_and(|(_, d)| d.nodes.first().and_then(|n| n.data.tech.as_deref()) == Some("MongoDB"))
    });
    assert!(ui.bounds("jsui-error").is_none());
    assert!(ui.close());
}
