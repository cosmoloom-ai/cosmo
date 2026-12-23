import fsp from 'node:fs/promises'
import { shell } from 'electron'
import * as home from '../../core/home'
import { HistoryAgent, Roots, scan, search, type SearchHit, SessionSummary } from '../../core/session/history'
import { clip } from '../../core/session/types'
import type { OldSession } from '../../shared/history'
import type { SessionKey } from '../../shared/session'
import type { App } from '../app'

const DAYS = 90
const MOST = 500
const FOUND = 100
/** Of a prompt, in characters. */
const PROMPT = 600

/** The conversations the agents keep on this computer: to find an old one and go on with it. */
export const historyFeature = (app: App) => {
  /** Those the window was told of, by their file: it can name no other. */
  const known = new Map<string, SessionSummary>()
  let searching: AbortController | null = null

  const read = (path: string): SessionSummary => {
    const summary = known.get(path)
    if (!summary) throw new Error(`no conversation ${path}`)
    return summary
  }

  /** The open workspace it ran in; of one within another, the inner one. */
  const rootOf = (summary: SessionSummary): string | null =>
    app.workspaces.all().map(({ root }) => root).filter((root) => SessionSummary.inside(summary, root)).sort((a, b) => b.length - a.length)[0] ?? null

  async function tell(list: readonly (SessionSummary | SearchHit)[]): Promise<OldSession[]> {
    const open = new Map(app.workspaces.all().flatMap(({ root }) => app.sessions.of(root).runs().map(({ id, session }) => [session, { root, id }] as const)))
    const summaries = list.map((one) => ('session' in one ? one.session : one))
    const folders = [...new Map(summaries.map((one) => [one.cwd, one])).values()]
    const about = new Map(await Promise.all(folders.map(async (one) => [one.cwd, { gone: !(await fsp.stat(one.cwd).catch(() => null))?.isDirectory(), root: rootOf(one) }] as const)))
    return list.map((one, i) => {
      const summary = summaries[i]!
      const { agent, id, path, title, cwd, branch, model, first_prompt, last_prompt, updated, subagents } = summary
      known.set(path, summary)
      return {
        path, agent: HistoryAgent.kind(agent), id, title, folder: home.short(cwd), branch, model, updated, subagents,
        first: clip(first_prompt, PROMPT), last: last_prompt === first_prompt ? '' : clip(last_prompt, PROMPT),
        command: SessionSummary.resumeCommand(summary), open: open.get(id) ?? null, ...about.get(cwd)!,
        found: 'session' in one ? { text: one.snippet, user: one.user, count: one.count } : null
      }
    })
  }

  return {
    call: {
      /** Those of the last months, the last used first. */
      list: async (): Promise<OldSession[]> => tell(await scan(Roots.user(), DAYS, MOST)),
      /** Those with a message that has all the words; null when the next search came before it was done. */
      search: async (query: string, folder: string | null): Promise<OldSession[] | null> => {
        searching?.abort()
        const { signal } = (searching = new AbortController())
        const hits = await search(Roots.user(), query, { folder, limit: FOUND, signal })
        return signal.aborted ? null : tell(hits)
      },
      /** Goes on with one, in a session of the open workspace its folder is in, else of `root`. */
      resume: (root: string, path: string): SessionKey => {
        const summary = read(path)
        const { agent, id, cwd, title } = summary
        const at = rootOf(summary) ?? root
        return { root: at, id: app.sessions.of(at).startResumed(HistoryAgent.kind(agent), id, path, cwd, title) }
      },
      showFile: (path: string): void => shell.showItemInFolder(read(path).path)
    }
  }
}
