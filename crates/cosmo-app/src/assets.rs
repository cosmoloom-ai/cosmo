//! Assets: Cosmo brand files plus the complete Lucide icon set.

use gpui_kit::*;
use std::borrow::Cow;

pub struct AppAssets;

const BRAND: &[(&str, &[u8])] = &[
    ("brand/mark.svg", include_bytes!("../assets/brand/mark.svg")),
    ("brand/mark-light.svg", include_bytes!("../assets/brand/mark-light.svg")),
    ("brand/mark-ink.svg", include_bytes!("../assets/brand/mark-ink.svg")),
    ("brand/mark-accent.svg", include_bytes!("../assets/brand/mark-accent.svg")),
    ("brand/mark-ink-tight.svg", include_bytes!("../assets/brand/mark-ink-tight.svg")),
    ("brand/mark-accent-tight.svg", include_bytes!("../assets/brand/mark-accent-tight.svg")),
    ("agents/claude.svg", include_bytes!("../assets/agents/claude.svg")),
    ("agents/codex.svg", include_bytes!("../assets/agents/codex.svg")),
    ("agents/antigravity.svg", include_bytes!("../assets/agents/antigravity.svg")),
    ("agents/copilot.svg", include_bytes!("../assets/agents/copilot.svg")),
    ("agents/cursor.svg", include_bytes!("../assets/agents/cursor.svg")),
    ("agents/opencode.svg", include_bytes!("../assets/agents/opencode.svg")),
    ("agents/grok.svg", include_bytes!("../assets/agents/grok.svg")),
    ("agents/kimi.svg", include_bytes!("../assets/agents/kimi.svg")),
    ("agents/qwen.svg", include_bytes!("../assets/agents/qwen.svg")),
    ("agents/kiro.svg", include_bytes!("../assets/agents/kiro.svg")),
    ("agents/goose.svg", include_bytes!("../assets/agents/goose.svg")),
    ("agents/amp.svg", include_bytes!("../assets/agents/amp.svg")),
    ("agents/kilocode.svg", include_bytes!("../assets/agents/kilocode.svg")),
    ("agents/cline.svg", include_bytes!("../assets/agents/cline.svg")),
    ("agents/devin.svg", include_bytes!("../assets/agents/devin.svg")),
    ("agents/mistral.svg", include_bytes!("../assets/agents/mistral.svg")),
    ("agents/qoder.svg", include_bytes!("../assets/agents/qoder.svg")),
    ("agents/zai.svg", include_bytes!("../assets/agents/zai.svg")),
    ("agents/codebuddy.svg", include_bytes!("../assets/agents/codebuddy.svg")),
    ("agents/commandcode.svg", include_bytes!("../assets/agents/commandcode.svg")),
    ("agents/pi.svg", include_bytes!("../assets/agents/pi.svg")),
    ("agents/minimax.svg", include_bytes!("../assets/agents/minimax.svg")),
    ("agents/meta.svg", include_bytes!("../assets/agents/meta.svg")),
    ("agents/hermes.svg", include_bytes!("../assets/agents/hermes.svg")),
    ("agents/atlassian.svg", include_bytes!("../assets/agents/atlassian.svg")),
    ("agents/openclaw.svg", include_bytes!("../assets/agents/openclaw.svg")),
    ("agents/trae.svg", include_bytes!("../assets/agents/trae.svg")),
    ("agents/mimo.svg", include_bytes!("../assets/agents/mimo.svg")),
    ("agents/ollama.svg", include_bytes!("../assets/agents/ollama.svg")),
    ("agents/aider.png", include_bytes!("../assets/agents/aider.png")),
    ("agents/continue.png", include_bytes!("../assets/agents/continue.png")),
    ("agents/factory.png", include_bytes!("../assets/agents/factory.png")),
    ("agents/charm.png", include_bytes!("../assets/agents/charm.png")),
    ("agents/augment.png", include_bytes!("../assets/agents/augment.png")),
    ("agents/codebuff.png", include_bytes!("../assets/agents/codebuff.png")),
    ("agents/primeintellect.png", include_bytes!("../assets/agents/primeintellect.png")),
    ("agents/antigma.png", include_bytes!("../assets/agents/antigma.png")),
    ("agents/autohand.png", include_bytes!("../assets/agents/autohand.png")),
    ("ui/ring-track.svg", include_bytes!("../assets/ui/ring-track.svg")),
    ("ui/ring-arc.svg", include_bytes!("../assets/ui/ring-arc.svg")),
    ("ui/diamond.svg", include_bytes!("../assets/ui/diamond.svg")),
];

impl AssetSource for AppAssets {
    fn load(&self, path: &str) -> Result<Option<Cow<'static, [u8]>>> {
        if let Some((_, bytes)) = BRAND.iter().chain(crate::tech_assets::TECH_SVGS.iter()).find(|(p, _)| *p == path) {
            return Ok(Some(Cow::Borrowed(bytes)));
        }
        gpui_kit::assets::AllAssets.load(path)
    }

    fn list(&self, path: &str) -> Result<Vec<SharedString>> {
        let mut v = gpui_kit::assets::AllAssets.list(path)?;
        v.extend(BRAND.iter().filter(|(p, _)| p.starts_with(path)).map(|(p, _)| SharedString::from(*p)));
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::BRAND;

    /// Every bundled agent mark parses and draws something (the colour ones
    /// use masks and blur filters, which the renderer must handle).
    #[test]
    fn agent_marks_render() {
        for (path, bytes) in BRAND.iter().filter(|(p, _)| p.starts_with("agents/") && p.ends_with(".svg")) {
            let tree = resvg::usvg::Tree::from_data(bytes, &resvg::usvg::Options::default()).unwrap_or_else(|e| panic!("{path}: {e}"));
            let mut pixmap = resvg::tiny_skia::Pixmap::new(48, 48).unwrap();
            resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(2., 2.), &mut pixmap.as_mut());
            let inked = pixmap.pixels().iter().filter(|p| p.alpha() > 0).count();
            assert!(inked > 48 * 48 / 10, "{path} draws almost nothing ({inked} px)");
        }
    }
}
