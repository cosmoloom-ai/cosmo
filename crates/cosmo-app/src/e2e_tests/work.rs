//! The work surfaces one by one (open, main action, close): the file tree,
//! the code viewer's Markdown, table and PDF views, a notebook, Search in
//! files, image annotation over the chat and the Changes panel beside a
//! session. Local files and git only; the session uses the fake agent.

use super::*;

/// A repository with the files the viewers show.
fn work_repo() -> PathBuf {
    let root = repo();
    std::fs::write(root.join("README.md"), "# Shop\n\nA small shop.\n\n## Parts\n\n- `src/` the server\n").unwrap();
    std::fs::create_dir_all(root.join("data")).unwrap();
    let mut csv = String::from("id,name,price\n");
    for i in 0..40 {
        csv.push_str(&format!("{i},item {i},{}.50\n", i * 2));
    }
    std::fs::write(root.join("data").join("table.csv"), csv).unwrap();
    std::fs::create_dir_all(root.join("notebooks")).unwrap();
    let nb = serde_json::json!({
        "cells": [
            { "cell_type": "markdown", "metadata": {}, "source": ["# Analysis\n"] },
            { "cell_type": "code", "execution_count": null, "metadata": {}, "outputs": [], "source": ["print('hi')"] }
        ],
        "metadata": {}, "nbformat": 4, "nbformat_minor": 5
    });
    std::fs::write(root.join("notebooks").join("a.ipynb"), serde_json::to_string_pretty(&nb).unwrap()).unwrap();
    std::fs::create_dir_all(root.join("src")).unwrap();
    std::fs::write(root.join("src").join("needle.rs"), "fn needle() {}\n").unwrap();
    git(&root, &["add", "-A"]);
    git(&root, &["commit", "-qm", "files"]);
    root
}

/// Project › Code with its file tree on screen.
fn code_place(ui: &mut Ui) {
    ui.click("nav-code");
    ui.wait("the file tree", 20, |ui| ui.bounds("cv-f-README.md").is_some());
}

/// File tree: a folder opens and shows its files, a new folder is made in
/// place inside the picked folder (typed name, Enter) and renamed from its
/// menu, Collapse all folds the tree again.
#[test]
fn file_tree_opens_folders_makes_and_renames_one() {
    let Some(_g) = setup() else { return };
    let root = work_repo();
    let mut ui = Ui::open(config(&fake_agent(&temp("cosmo-ui-tools")), &temp("cosmo-ui-wt")), &root);
    code_place(&mut ui);

    assert!(ui.bounds("cv-f-data/table.csv").is_none(), "folders start folded");
    ui.click("cv-d-data");
    ui.wait("the folder's file", 10, |ui| ui.bounds("cv-f-data/table.csv").is_some());

    ui.click("ft-new-folder");
    ui.wait("the name field", 10, |ui| ui.bounds("cv-inline").is_some());
    ui.type_text("made");
    ui.keys("enter");
    let made = root.join("data").join("made");
    ui.wait("the new folder", 10, |ui| made.is_dir() && ui.bounds("cv-d-data/made").is_some());

    // Renamed from its menu (Delete would use the system's trash).
    ui.right_click("cv-d-data/made");
    assert!(ui.bounds("tm-delete").is_some(), "the folder's menu");
    ui.click("tm-rename");
    ui.wait("the rename field", 10, |ui| ui.bounds("cv-inline").is_some());
    ui.type_text("renamed");
    ui.keys("enter");
    let renamed = root.join("data").join("renamed");
    ui.wait("the folder renamed", 10, |ui| renamed.is_dir() && !made.exists() && ui.bounds("cv-d-data/renamed").is_some());

    ui.click("ft-collapse");
    ui.wait("the tree folded", 10, |ui| ui.bounds("cv-f-data/table.csv").is_none());
    assert!(ui.close());
}

/// The code viewer: Markdown opens in Preview with its contents, Source
/// shows the text, the More menu opens and closes; a table opens as a grid
/// with its toolbar (a sort from its menu), Source shows the text; a PDF
/// shows its text with Open in PDF viewer.
#[test]
fn code_viewer_markdown_table_and_pdf() {
    let Some(_g) = setup() else { return };
    let root = work_repo();
    // A two-page PDF with text.
    let mut pdf = Vec::new();
    {
        let mut objs: Vec<Vec<u8>> = vec![b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(), b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec()];
        objs.push(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec());
        let content = b"BT /F1 18 Tf 72 720 Td (Manual page one) Tj ET";
        let mut s = format!("<< /Length {} >>\nstream\n", content.len()).into_bytes();
        s.extend_from_slice(content);
        s.extend_from_slice(b"\nendstream");
        objs.push(s);
        objs.push(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec());
        pdf.extend_from_slice(b"%PDF-1.4\n");
        let mut offsets = vec![];
        for (n, o) in objs.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{} 0 obj\n", n + 1).as_bytes());
            pdf.extend_from_slice(o);
            pdf.extend_from_slice(b"\nendobj\n");
        }
        let x = pdf.len();
        pdf.extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", objs.len() + 1).as_bytes());
        for o in offsets {
            pdf.extend_from_slice(format!("{o:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(format!("trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{x}\n%%EOF\n", objs.len() + 1).as_bytes());
    }
    std::fs::write(root.join("manual.pdf"), pdf).unwrap();
    let mut ui = Ui::open(config(&fake_agent(&temp("cosmo-ui-tools")), &temp("cosmo-ui-wt")), &root);
    code_place(&mut ui);

    // Markdown: Preview with its contents, Source without them.
    ui.click("cv-f-README.md");
    ui.wait("the Markdown preview", 10, |ui| ui.bounds("md-toc").is_some());
    ui.click("cv-md-source");
    ui.wait("the source", 10, |ui| ui.bounds("md-toc").is_none());
    ui.click("cv-md-preview");
    ui.wait("the preview again", 10, |ui| ui.bounds("md-toc").is_some());
    ui.click("cv-more");
    assert!(ui.bounds("cm-wrap").is_some(), "the More menu opened");
    ui.click("cm-copy-path");
    assert!(ui.bounds("cm-wrap").is_none(), "a pick closes the menu");

    // A table: the grid and its toolbar; a sort from its menu; Source.
    ui.click("cv-d-data");
    ui.wait("the table file", 10, |ui| ui.bounds("cv-f-data/table.csv").is_some());
    ui.click("cv-f-data/table.csv");
    ui.wait("the table", 10, |ui| ui.bounds("csv-delim").is_some());
    ui.click("csv-sort-menu");
    ui.click("csv-sort-desc");
    assert!(ui.bounds("csv-sort-desc").is_none(), "the sort menu closed");
    ui.click("cv-csv-raw");
    ui.wait("the table's source", 10, |ui| ui.bounds("csv-delim").is_none());
    ui.click("cv-csv-table");
    ui.wait("the grid again", 10, |ui| ui.bounds("csv-delim").is_some());

    // A PDF: its text, and the way to the system's viewer.
    ui.click("cv-f-manual.pdf");
    ui.wait("the PDF's text", 20, |ui| ui.bounds("pdf-open").is_some());
    assert!(ui.close());
}

/// A notebook: its cells and toolbar; + Code adds a cell (picked, its
/// tools shown), its × deletes it again.
#[test]
fn notebook_adds_and_deletes_a_cell() {
    let Some(_g) = setup() else { return };
    let root = work_repo();
    let mut ui = Ui::open(config(&fake_agent(&temp("cosmo-ui-tools")), &temp("cosmo-ui-wt")), &root);
    code_place(&mut ui);
    ui.click("cv-d-notebooks");
    ui.wait("the notebook file", 10, |ui| ui.bounds("cv-f-notebooks/a.ipynb").is_some());
    ui.click("cv-f-notebooks/a.ipynb");
    ui.wait("the notebook", 20, |ui| ui.bounds("nb-run-all").is_some() && ui.bounds("nb-cell-3").is_some());
    assert!(ui.bounds("nb-cell-2").is_some(), "both cells are drawn");

    ui.click("nb-add-code");
    ui.wait("the new cell", 10, |ui| ui.bounds("nb-cell-4").is_some());
    ui.click("nb-del-4");
    ui.wait("the cell deleted", 10, |ui| ui.bounds("nb-cell-4").is_none());
    assert!(ui.bounds("nb-cell-3").is_some(), "the other cells stay");
    assert!(ui.close());
}

/// Search in files: the query finds the match, a click on it opens the
/// file, the back button returns to the tree.
#[test]
fn file_search_finds_opens_and_goes_back() {
    let Some(_g) = setup() else { return };
    let root = work_repo();
    let mut ui = Ui::open(config(&fake_agent(&temp("cosmo-ui-tools")), &temp("cosmo-ui-wt")), &root);
    code_place(&mut ui);
    ui.click("ft-search");
    ui.wait("the search panel", 10, |ui| ui.bounds("search-panel").is_some());
    ui.click_text("se-query");
    ui.type_text("needle");
    ui.wait("the match", 20, |ui| ui.bounds("sm-1").is_some());
    ui.click("sm-1");
    ui.pump(300);
    ui.click("se-close");
    ui.wait("the tree again", 10, |ui| ui.bounds("search-panel").is_none() && ui.bounds("cv-f-README.md").is_some());
    // The match's file is the open one (its row is picked in the tree).
    assert!(ui.bounds("cv-f-src/needle.rs").is_some(), "the opened file's folder unfolded");
    assert!(ui.close());
}

/// Image annotation: an image named in the draft (relative to the
/// session's folder) shows as a picture with Annotate; the dialog opens
/// over the window, a click places a pin, Escape closes it without
/// touching the session, Add to message puts the marked copy in the draft.
#[test]
fn annotate_an_image_from_the_draft() {
    let Some(_g) = setup() else { return };
    let root = repo();
    image::RgbImage::from_pixel(64, 40, image::Rgb([40, 120, 200])).save(root.join("shot.png")).unwrap();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session at its prompt", 60, |ui| ui.runs().first().is_some_and(|r| !r.starting && r.state == RunState::Idle));
    ui.click("v-chat");
    ui.click_text("composer");
    ui.type_text("Look @shot.png ");
    ui.wait("the picture with Annotate", 10, |ui| ui.bounds("annotate-0").is_some());

    ui.click("annotate-0");
    ui.wait("the annotation dialog", 10, |ui| ui.bounds("annotate-done").is_some());
    let canvas = ui.bounds("annotate-canvas").expect("the picture");
    let window = ui.cx.update(|window, _| window.viewport_size());
    assert!(canvas.size.width > gpui_kit::px(10.) && canvas.origin.x >= gpui_kit::px(0.) && canvas.origin.x + canvas.size.width <= window.width, "the picture fits the window: {canvas:?}");
    ui.keys("escape");
    ui.wait("the dialog closed", 10, |ui| ui.bounds("annotate-done").is_none());
    let run = ui.runs()[0].clone();
    assert!(run.state.is_live(), "Escape closed the dialog, not the session");

    ui.click("annotate-0");
    ui.wait("the dialog again", 10, |ui| ui.bounds("annotate-canvas").is_some());
    ui.click("annotate-canvas");
    ui.click("annotate-done");
    ui.wait("the marked copy in the draft", 20, |ui| ui.bounds("annotate-done").is_none());
    assert!(ui.bounds("annotate-0").is_some(), "the marked picture waits above the message");
    assert!(ui.close());
}

/// The Changes panel beside a session: the header button opens it with the
/// changed file, a click shows its diff (with the options menu), the
/// button closes it again.
#[test]
fn changes_panel_beside_a_session() {
    let Some(_g) = setup() else { return };
    let root = repo();
    let tools = temp("cosmo-ui-tools");
    let mut ui = Ui::open(config(&turn_agent(&tools), &temp("cosmo-ui-wt")), &root);
    ui.keys("ctrl-shift-t");
    ui.click("pl-main");
    ui.click("la-start");
    ui.wait("the session at its prompt", 60, |ui| ui.runs().first().is_some_and(|r| !r.starting && r.state == RunState::Idle));
    std::fs::write(root.join("main.rs"), "fn main() {\n    println!(\"changed\");\n}\n").unwrap();

    if ui.bounds("changes-panel").is_some() {
        ui.click("changes-toggle");
        ui.wait("the panel closed", 10, |ui| ui.bounds("changes-panel").is_none());
    }
    ui.click("changes-toggle");
    ui.wait("the panel with the changed file", 20, |ui| ui.bounds("changes-panel").is_some() && ui.bounds("ch-file-0").is_some());
    ui.click("ch-file-0");
    ui.click("dv-more");
    ui.wait("the diff options", 10, |ui| ui.bounds("dv-wrap").is_some());
    ui.click("dv-wrap");
    ui.click("changes-toggle");
    ui.wait("the panel closed again", 10, |ui| ui.bounds("changes-panel").is_none());
    assert!(ui.close());
}
