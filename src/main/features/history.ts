import fsp from 'node:fs/promises'
import { shell } from 'electron'
import { chatSearch, type Places } from '../../core/chat_search'
import * as home from '../../core/home'
import { now } from '../../core/model'
import type { RunInfo } from '../../core/orchestrator'
import { Roots, scan, SessionSummary } from '../../core/session/history'
import { clip } from '../../core/session/types'
import type { FoundSessions, OldSession } from '../../shared/history'
import type { SessionKey } from '../../shared/session'
import type { App } from '../app'

const DAYS = 90
const MOST = 500
const FOUND = 100
/** Of a prompt, in characters. */
const PROMPT = 600

/** The conversations with agents on this computer: to find an old one and go on with it. */
export const historyFeature = (app: App) => {
  /** Those the window was told of, by their file: it can name no other. */
  const known = new Map<string, SessionSummary>()

  const read = (path: string): SessionSummary => {
    const summary = known.get(path)
    if (!summary) throw new Error(`no conversation ${path}`)
    return summary
  }

  const places = (): Places => ({ roots: Roots.user(), projects: app.workspaces.all().map(({ root }) => root) })
  // What the user takes away is not to be found any more either.
  app.sessions.on('run', ({ root, id }) => {
    if (!app.sessions.run(root, id) && chatSearch.isBuilt()) void chatSearch.refresh(places()).catch(() => {})
  })

  /** The open workspace it ran in; of one within another, the inner one. */
  const rootOf = (summary: SessionSummary): string | null =>
    app.workspaces.all().map(({ root }) => root).filter((root) => SessionSummary.inside(summary, root)).sort((a, b) => b.length - a.length)[0] ?? null

  /** The sessions of the open workspaces, by the conversations their agents have on record. */
  const recorded = (): Map<string | null, SessionKey> =>
    new Map(app.sessions.all().flatMap(({ root, orchestrator }) => orchestrator.runs().map(({ id, session }) => [session, { root, id }] as const)))

  async function tell(summaries: readonly SessionSummary[]): Promise<OldSession[]> {
    const open = recorded()
    const folders = [...new Map(summaries.map((one) => [one.cwd, one])).values()]
    const about = new Map(await Promise.all(folders.map(async (one) => [one.cwd, { gone: !(await fsp.stat(one.cwd).catch(() => null))?.isDirectory(), root: rootOf(one) }] as const)))
    return summaries.map((summary) => {
      const { agent, id, path, title, cwd, branch, model, first_prompt, last_prompt, updated, subagents } = summary
      known.set(path, summary)
      return {
        path, agent, id, title, folder: home.short(cwd), branch, model, updated, subagents, first: clip(first_prompt, PROMPT), last: last_prompt === first_prompt ? '' : clip(last_prompt, PROMPT),
        command: SessionSummary.resumeCommand(summary), open: open.get(id) ?? null, ...about.get(cwd)!, found: null
      }
    })
  }

  /** A session of Cosmo whose agent has no record that can be read. */
  const kept = (root: string, { id, agent, title, cwd, branch, model, session, started, ended }: RunInfo): OldSession => ({
    path: `${root}#${id}`, agent, id: session ?? id, title, folder: home.short(cwd || root), root, branch, model: model || null, first: '', last: '', updated: ended ?? started, subagents: 0,
    command: null, open: { root, id }, gone: false, found: null
  })

  return {
    call: {
      /** Those of the last months, the last used first. */
      list: async (): Promise<OldSession[]> => {
        void chatSearch.refresh(places()).catch(() => {})
        const own = await tell(await scan(Roots.user(), DAYS, MOST))
        const ids = new Set(own.map(({ id }) => id))
        const since = now() - DAYS * 86_400
        const others = app.sessions.all().flatMap(({ root, orchestrator }) => orchestrator.runs().filter(({ session, chat_revision }) => chat_revision > 0 && !(session && ids.has(session))).map((run) => kept(root, run)))
        return [...own, ...others.filter(({ updated }) => updated >= since)].sort((a, b) => b.updated - a.updated)
      },
      /** Those with a message that has all the words. */
      search: async (query: string, folder: string | null): Promise<FoundSessions> => {
        const { hits, left } = await chatSearch.search(places(), { query, folder, limit: FOUND })
        const own = new Map((await tell(hits.flatMap(({ session, kept }) => (kept ? [] : [session])))).map((one) => [one.path, one]))
        const sessions = hits.flatMap(({ session, kept: key, snippet: text, user, count }) => {
          const run = key && app.sessions.run(key.root, key.id)
          const one = run ? { ...kept(key.root, run), updated: session.updated } : own.get(session.path)
          return one ? [{ ...one, first: one.first || clip(session.first_prompt, PROMPT), found: { text, user, count } }] : []
        })
        return { sessions, left }
      },
      /** Goes on with one, in a session of the open workspace its folder is in, else of `root`. */
      resume: (root: string, path: string): SessionKey => {
        const summary = read(path)
        const { agent, id, cwd, title } = summary
        const at = rootOf(summary) ?? root
        return { root: at, id: app.sessions.of(at).startResumed(agent, id, path, cwd, title) }
      },
      showFile: (path: string): void => shell.showItemInFolder(read(path).path)
    }
  }
}
