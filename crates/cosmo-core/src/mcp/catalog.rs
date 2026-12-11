//! The servers "Add a server" offers, shipped with Cosmo (nothing is
//! fetched). Each is the vendor's own hosted server over streamable HTTP.
//! Most sign in through the browser: they are added without headers and
//! the agent's CLI signs in the first time it connects. One that wants a
//! token instead (`token_header`) opens Custom server with the header
//! filled in, waiting for the token.
//!
//! A few vendors put a region or host in the URL (Datadog, GitLab,
//! Intercom); the default one is listed and can be changed after adding.

/// The sections of the list, in the order they are shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Category {
    Code,
    Cloud,
    Observe,
    Work,
    Business,
}

impl Category {
    pub const ALL: [Category; 5] = [Category::Code, Category::Cloud, Category::Observe, Category::Work, Category::Business];

    /// The locale key of its heading.
    pub fn key(self) -> &'static str {
        match self {
            Category::Code => "mcp.cat_code",
            Category::Cloud => "mcp.cat_cloud",
            Category::Observe => "mcp.cat_observe",
            Category::Work => "mcp.cat_work",
            Category::Business => "mcp.cat_business",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Entry {
    /// The server's name in Cosmo once added.
    pub id: &'static str,
    /// The vendor's name.
    pub name: &'static str,
    /// What agents can do with it, in a line.
    pub line: &'static str,
    pub url: &'static str,
    /// Signing in happens in the browser, through the agent.
    pub browser_sign_in: bool,
    /// The header a token goes in, and what comes before the token.
    pub token_header: Option<(&'static str, &'static str)>,
    pub category: Category,
}

/// A server that signs in through the browser.
const fn hosted(category: Category, id: &'static str, name: &'static str, url: &'static str, line: &'static str) -> Entry {
    Entry { id, name, line, url, browser_sign_in: true, token_header: None, category }
}

use Category::{Business, Cloud, Code, Observe, Work};

pub const CATALOG: &[Entry] = &[
    Entry {
        id: "github",
        name: "GitHub",
        line: "Work with issues and pull requests, search code",
        url: "https://api.githubcopilot.com/mcp/",
        browser_sign_in: false,
        token_header: Some(("Authorization", "Bearer ")),
        category: Code,
    },
    hosted(Code, "gitlab", "GitLab", "https://gitlab.com/api/v4/mcp", "Merge requests, issues and pipelines"),
    Entry {
        id: "context7",
        name: "Context7",
        line: "Up-to-date library docs and code examples",
        url: "https://mcp.context7.com/mcp",
        browser_sign_in: false,
        token_header: None,
        category: Code,
    },
    hosted(Cloud, "cloudflare", "Cloudflare", "https://mcp.cloudflare.com/mcp", "Workers, DNS and other account settings"),
    hosted(Cloud, "neon", "Neon", "https://mcp.neon.tech/mcp", "Serverless Postgres: queries and branches"),
    hosted(Cloud, "netlify", "Netlify", "https://mcp.netlify.com/mcp", "Sites, deploys and their build logs"),
    hosted(Cloud, "supabase", "Supabase", "https://mcp.supabase.com/mcp", "Projects, tables and SQL"),
    hosted(Cloud, "vercel", "Vercel", "https://mcp.vercel.com", "Projects, deployments and runtime logs"),
    hosted(Observe, "datadog", "Datadog", "https://mcp.datadoghq.com/v1/mcp", "Logs, metrics and monitors"),
    hosted(Observe, "posthog", "PostHog", "https://mcp.posthog.com/mcp", "Product analytics, insights and feature flags"),
    hosted(Observe, "sentry", "Sentry", "https://mcp.sentry.dev/mcp", "Issues, stack traces and the events behind them"),
    hosted(Work, "airtable", "Airtable", "https://mcp.airtable.com/mcp", "Bases, tables and records"),
    hosted(Work, "atlassian", "Atlassian", "https://mcp.atlassian.com/v2/mcp", "Jira work items and Confluence pages"),
    hosted(Work, "clickup", "ClickUp", "https://mcp.clickup.com/mcp", "Tasks, lists and docs"),
    hosted(Work, "granola", "Granola", "https://mcp.granola.ai/mcp", "Meeting notes and transcripts"),
    hosted(Work, "linear", "Linear", "https://mcp.linear.app/mcp", "Issues, projects and cycles"),
    hosted(Work, "notion", "Notion", "https://mcp.notion.com/mcp", "Find, read and edit pages and databases"),
    hosted(Work, "todoist", "Todoist", "https://ai.todoist.net/mcp", "Tasks and projects"),
    hosted(Business, "intercom", "Intercom", "https://mcp.intercom.com/mcp", "Conversations, contacts and help articles"),
    hosted(Business, "stripe", "Stripe", "https://mcp.stripe.com", "Customers, payments and subscriptions"),
    hosted(Business, "zapier", "Zapier", "https://mcp.zapier.com/api/v1/connect", "The actions you set up in Zapier"),
];

impl Entry {
    /// What Add saves; with a token header, what Custom server opens with.
    pub fn draft(&self) -> super::Draft {
        let headers = match self.token_header {
            Some((name, prefix)) => vec![(name.to_string(), prefix.to_string())],
            None => vec![],
        };
        super::Draft { name: self.id.to_string(), kind: super::DraftKind::Http { url: self.url.to_string(), headers } }
    }
}

/// The entry whose URL `url` is (a trailing `/` does not count).
pub fn entry_for(url: &str) -> Option<&'static Entry> {
    let wanted = url.trim().trim_end_matches('/');
    CATALOG.iter().find(|e| e.url.trim_end_matches('/').eq_ignore_ascii_case(wanted))
}

/// How a server's name is shown: the vendor's name for a catalogue id
/// (`linear` → `Linear`), else the name as words (`my-tool` → `My tool`).
pub fn title(name: &str) -> String {
    if let Some(e) = CATALOG.iter().find(|e| e.id == name) {
        return e.name.to_string();
    }
    let spaced = name.replace(['-', '_'], " ");
    let mut chars = spaced.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_are_usable_https_servers() {
        let mut ids = std::collections::HashSet::new();
        for e in CATALOG {
            assert!(ids.insert(e.id), "{} twice", e.id);
            assert!(super::super::valid_name(e.id), "{}", e.id);
            assert!(e.url.starts_with("https://"), "{}", e.url);
            assert!(e.draft().validate().is_ok(), "{}", e.id);
            assert!(!(e.browser_sign_in && e.token_header.is_some()), "{}", e.id);
        }
        assert!(Category::ALL.iter().all(|c| CATALOG.iter().any(|e| e.category == *c)), "no empty section");
        // Within a section the order is the vendors' names, after any listed first.
        assert_eq!(CATALOG[0].id, "github");
    }

    #[test]
    fn names_and_lookups() {
        assert_eq!(title("linear"), "Linear");
        assert_eq!(title("my-tool_x"), "My tool x");
        assert_eq!(title(""), "");
        assert_eq!(entry_for("https://mcp.linear.app/mcp/").map(|e| e.id), Some("linear"));
        assert_eq!(entry_for("https://api.githubcopilot.com/mcp").map(|e| e.id), Some("github"));
        assert!(entry_for("https://elsewhere.example/mcp").is_none());
        let gh = CATALOG[0].draft();
        assert_eq!(gh.kind, super::super::DraftKind::Http { url: CATALOG[0].url.into(), headers: vec![("Authorization".into(), "Bearer ".into())] });
    }
}
