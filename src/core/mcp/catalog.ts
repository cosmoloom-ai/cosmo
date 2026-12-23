import type { Draft } from './model'

/**
 * The servers "Add a server" offers, shipped with Cosmo (nothing is fetched). Each is the vendor's own hosted server over streamable
 * HTTP. Most sign in through the browser: they are added without headers and the agent's CLI signs in the first time it connects.
 * One that wants a token instead (`token_header`) opens Custom server with the header filled in, waiting for the token.
 *
 * A few vendors put a region or host in the URL (Datadog, GitLab, Intercom); the default one is listed and can be changed after adding.
 */

/** The sections of the list, in the order they are shown. */
const CATEGORIES = ['code', 'cloud', 'observe', 'work', 'business'] as const
export type Category = (typeof CATEGORIES)[number]
export const Category = {
  ALL: CATEGORIES,
  /** The locale key of its heading. */
  key: (c: Category): string => `mcp.cat_${c}`,
}

export interface Entry {
  /** The server's name in Cosmo once added. */
  id: string
  /** The vendor's name. */
  name: string
  /** What agents can do with it, in a line. */
  line: string
  url: string
  /** Signing in happens in the browser, through the agent. */
  browser_sign_in: boolean
  /** The header a token goes in, and what comes before the token. */
  token_header: [name: string, prefix: string] | null
  category: Category
}

type Row = [id: string, name: string, url: string, line: string, other?: Partial<Entry>]

const ROWS: Record<Category, Row[]> = {
  code: [
    ['github', 'GitHub', 'https://api.githubcopilot.com/mcp/', 'Work with issues and pull requests, search code', { browser_sign_in: false, token_header: ['Authorization', 'Bearer '] }],
    ['gitlab', 'GitLab', 'https://gitlab.com/api/v4/mcp', 'Merge requests, issues and pipelines'],
    ['context7', 'Context7', 'https://mcp.context7.com/mcp', 'Up-to-date library docs and code examples', { browser_sign_in: false }],
  ],
  cloud: [
    ['cloudflare', 'Cloudflare', 'https://mcp.cloudflare.com/mcp', 'Workers, DNS and other account settings'],
    ['neon', 'Neon', 'https://mcp.neon.tech/mcp', 'Serverless Postgres: queries and branches'],
    ['netlify', 'Netlify', 'https://mcp.netlify.com/mcp', 'Sites, deploys and their build logs'],
    ['supabase', 'Supabase', 'https://mcp.supabase.com/mcp', 'Projects, tables and SQL'],
    ['vercel', 'Vercel', 'https://mcp.vercel.com', 'Projects, deployments and runtime logs'],
  ],
  observe: [
    ['datadog', 'Datadog', 'https://mcp.datadoghq.com/v1/mcp', 'Logs, metrics and monitors'],
    ['posthog', 'PostHog', 'https://mcp.posthog.com/mcp', 'Product analytics, insights and feature flags'],
    ['sentry', 'Sentry', 'https://mcp.sentry.dev/mcp', 'Issues, stack traces and the events behind them'],
  ],
  work: [
    ['airtable', 'Airtable', 'https://mcp.airtable.com/mcp', 'Bases, tables and records'],
    ['atlassian', 'Atlassian', 'https://mcp.atlassian.com/v2/mcp', 'Jira work items and Confluence pages'],
    ['clickup', 'ClickUp', 'https://mcp.clickup.com/mcp', 'Tasks, lists and docs'],
    ['granola', 'Granola', 'https://mcp.granola.ai/mcp', 'Meeting notes and transcripts'],
    ['linear', 'Linear', 'https://mcp.linear.app/mcp', 'Issues, projects and cycles'],
    ['notion', 'Notion', 'https://mcp.notion.com/mcp', 'Find, read and edit pages and databases'],
    ['todoist', 'Todoist', 'https://ai.todoist.net/mcp', 'Tasks and projects'],
  ],
  business: [
    ['intercom', 'Intercom', 'https://mcp.intercom.com/mcp', 'Conversations, contacts and help articles'],
    ['stripe', 'Stripe', 'https://mcp.stripe.com', 'Customers, payments and subscriptions'],
    ['zapier', 'Zapier', 'https://mcp.zapier.com/api/v1/connect', 'The actions you set up in Zapier'],
  ],
}

export const CATALOG: readonly Entry[] = CATEGORIES.flatMap((category) =>
  ROWS[category].map(([id, name, url, line, other]): Entry => ({ id, name, line, url, browser_sign_in: true, token_header: null, category, ...other })),
)

export const Entry = {
  /** What Add saves; with a token header, what Custom server opens with. */
  draft: (e: Entry): Draft => ({ name: e.id, kind: { kind: 'http', url: e.url, headers: e.token_header ? [e.token_header] : [] } }),
}

const comparable = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase()

/** The entry whose URL `url` is (a trailing `/` does not count). */
export const entryFor = (url: string): Entry | null => CATALOG.find((e) => comparable(e.url) === comparable(url)) ?? null

/** How a server's name is shown: the vendor's name for a catalogue id (`linear` → `Linear`), else the name as words (`my-tool` → `My tool`). */
export function title(name: string): string {
  const listed = CATALOG.find((e) => e.id === name)
  if (listed) return listed.name
  const spaced = name.replace(/[-_]/g, ' ')
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
