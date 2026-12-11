//! Markdown slash menu (`rich-markdown/commands`: the slash command
//! catalog and its filter), for the Markdown source editor: `/` at the start
//! of a line opens the block menu (headings, body text, lists, checklist,
//! quote, code block, divider, table, Mermaid, collapsible section, math
//! block, image); typing filters it by name or alias, and the choice
//! replaces the `/word` with the block's Markdown.
//!
//! This is the part of the rich (WYSIWYG) Markdown editor Cosmo has:
//! GPUI Component has no rich-text editing surface, so blocks are written as
//! Markdown and seen in the preview (Ctrl+Shift+M).

use crate::i18n::t;
use gpui_kit::component::input::{CompletionProvider, Rope, RopeExt as _};
use gpui_kit::*;
use lsp_types::{CompletionContext, CompletionItem, CompletionItemKind, CompletionResponse, CompletionTextEdit, Range, TextEdit};

/// A block: its label key, aliases, and the Markdown it inserts.
pub struct Block {
    pub key: &'static str,
    pub aliases: &'static [&'static str],
    pub text: &'static str,
}

/// Catalog, in its order.
pub const BLOCKS: &[Block] = &[
    Block { key: "md.slash_h1", aliases: &["h1", "heading", "title"], text: "# " },
    Block { key: "md.slash_h2", aliases: &["h2", "heading", "subtitle"], text: "## " },
    Block { key: "md.slash_h3", aliases: &["h3", "heading"], text: "### " },
    Block { key: "md.slash_text", aliases: &["plain", "paragraph"], text: "" },
    Block { key: "md.slash_bullets", aliases: &["bullet", "ul", "list"], text: "- " },
    Block { key: "md.slash_numbers", aliases: &["ordered", "ol", "list"], text: "1. " },
    Block { key: "md.slash_checklist", aliases: &["todo", "task", "checkbox"], text: "- [ ] " },
    Block { key: "md.slash_quote", aliases: &["blockquote"], text: "> " },
    Block { key: "md.slash_code", aliases: &["snippet", "code"], text: "```\n\n```\n" },
    Block { key: "md.slash_divider", aliases: &["rule", "hr"], text: "---\n" },
    Block { key: "md.slash_table", aliases: &["grid", "columns", "rows"], text: "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n" },
    Block { key: "md.slash_mermaid", aliases: &["diagram", "flowchart", "chart", "graph"], text: "```mermaid\nflowchart TD\n  A --> B\n```\n" },
    Block { key: "md.slash_details", aliases: &["details", "collapse", "toggle"], text: "<details>\n<summary>Summary</summary>\n\n</details>\n" },
    Block { key: "md.slash_math", aliases: &["latex", "equation", "formula"], text: "$$\n\n$$\n" },
    Block { key: "md.slash_image", aliases: &["img", "picture"], text: "![](image.png)" },
];

/// The `/query` the line before the caret is (only blanks before the
/// slash): the slash's byte offset in the line and the query.
pub fn slash_query(line_before: &str) -> Option<(usize, &str)> {
    let trimmed = line_before.trim_start();
    let query = trimmed.strip_prefix('/')?;
    if query.chars().any(|c| c.is_whitespace() || c == '/') {
        return None;
    }
    Some((line_before.len() - trimmed.len(), query))
}

/// The blocks whose name or an alias contains the query (filter).
pub fn matches(query: &str, label: impl Fn(&Block) -> String) -> Vec<&'static Block> {
    let q = query.to_lowercase();
    BLOCKS.iter().filter(|b| q.is_empty() || label(b).to_lowercase().contains(&q) || b.aliases.iter().any(|a| a.contains(q.as_str()))).collect()
}

/// The editor's completion provider for Markdown files.
pub struct SlashMenu;

impl CompletionProvider for SlashMenu {
    fn completions(&self, text: &Rope, offset: usize, _trigger: CompletionContext, _window: &mut Window, _cx: &mut App) -> Task<anyhow::Result<CompletionResponse>> {
        let pos = text.offset_to_position(offset);
        let line_start = text.line_start_offset(pos.line as usize);
        let before = text.slice(line_start..offset).to_string();
        let Some((slash, query)) = slash_query(&before) else { return Task::ready(Ok(CompletionResponse::Array(vec![]))) };
        let start = text.offset_to_position(line_start + slash);
        let items = matches(query, |b| t(b.key))
            .into_iter()
            .map(|b| CompletionItem {
                label: t(b.key),
                kind: Some(CompletionItemKind::SNIPPET),
                detail: Some(b.text.lines().next().unwrap_or("").to_string()),
                // Matches come from names and aliases, so no label prefix is
                // painted as the match.
                filter_text: Some(String::new()),
                text_edit: Some(CompletionTextEdit::Edit(TextEdit { range: Range { start, end: pos }, new_text: b.text.to_string() })),
                ..Default::default()
            })
            .collect();
        Task::ready(Ok(CompletionResponse::Array(items)))
    }

    fn is_completion_trigger(&self, _offset: usize, new_text: &str, _cx: &mut App) -> bool {
        // `/` opens it; letters typed after it filter it again.
        new_text == "/" || (!new_text.is_empty() && new_text.chars().all(|c| c.is_alphanumeric() || c == '-'))
    }
}

#[cfg(test)]
mod tests {
    use super::{BLOCKS, matches, slash_query};

    #[test]
    fn slash_opens_only_at_the_start_of_a_line() {
        assert_eq!(slash_query("/"), Some((0, "")));
        assert_eq!(slash_query("  /tab"), Some((2, "tab")));
        assert_eq!(slash_query("text /h1"), None);
        assert_eq!(slash_query("/two words"), None);
        assert_eq!(slash_query("a/b"), None);
    }

    #[test]
    fn the_query_filters_by_name_and_alias() {
        let label = |b: &super::Block| b.key.trim_start_matches("md.slash_").to_string();
        assert_eq!(matches("", label).len(), BLOCKS.len());
        let todo: Vec<&str> = matches("todo", label).iter().map(|b| b.key).collect();
        assert_eq!(todo, vec!["md.slash_checklist"]);
        let diagram: Vec<&str> = matches("Flow", label).iter().map(|b| b.key).collect();
        assert_eq!(diagram, vec!["md.slash_mermaid"]);
    }
}
