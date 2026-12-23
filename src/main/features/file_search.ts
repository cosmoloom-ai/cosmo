import { type Options, type ReplaceIn, search } from '../../core/search'
import type { QuickOpenList, SearchPatch, SearchQuery, SearchState, Undoable } from '../../shared/files'
import type { App } from '../app'
import { snapshot, stream, toCallError } from '../ipc/live'

/** Found files are sent together this often: a search of a common word finds thousands in a second. */
const SEND_MS = 50

const optionsOf = ({ case_sensitive, whole_word, regex, include, exclude }: SearchQuery): Options => ({ case_sensitive, whole_word, regex, include, exclude })

/** Finding files by name and text in them. */
export const fileSearchFeature = (app: App) => ({
  call: {
    /** Replaces matches in the given files; they can be put back for a while. */
    replace: (query: SearchQuery, files: ReplaceIn[], text: string): Promise<{ files: number; matches: number; failed: string[] } & Undoable> =>
      app.files.replace(query.root, files, { query: query.query, options: optionsOf(query), text })
  },
  live: {
    /** The files Quick Open lists for what was typed. */
    names: snapshot<{ root: string; query: string; recent: string[] }, QuickOpenList>(
      ({ root, query, recent }) => app.files.index.find(app.files.roots.workspace(root).ws, query, recent),
      ({ root }, changed) => app.files.index.on('change', (of) => of === root && changed())
    ),
    /** A search in files: it goes on while somebody follows it. */
    text: stream<SearchQuery, SearchState, SearchPatch>((query, send) => {
      const stopped = new AbortController()
      let found: SearchState['files'] = []
      let timer: NodeJS.Timeout | null = null
      const flush = (): void => {
        if (timer) clearTimeout(timer)
        timer = null
        if (found.length) send({ patch: { found } })
        found = []
      }
      const run = async (): Promise<void> => {
        app.files.roots.content(query.root, query.scope)
        send({ set: { files: [], total: 0, truncated: false, done: false } })
        // What is only in the editor yet is searched too.
        await app.files.documents.flush(query.root)
        const { total, truncated } = await search(query.root, query.scope, query.query, optionsOf(query), {
          signal: stopped.signal,
          onFound: (file) => {
            found.push(file)
            timer ??= setTimeout(flush, SEND_MS)
          }
        })
        flush()
        if (!stopped.signal.aborted) send({ patch: { done: { total, truncated } } })
      }
      run().catch((e: unknown) => {
        if (!stopped.signal.aborted) send({ error: toCallError(e) })
      })
      return () => {
        stopped.abort()
        if (timer) clearTimeout(timer)
      }
    })
  }
})
