import fsp from 'node:fs/promises'
import path from 'node:path'
import { Chat, NOTHING_SAVED } from '../session/chat'
import { logWarn } from '../store'
import { fields, str } from '../util/fields'
import { reason } from '../util/paths'
import type { SessionDb } from './session_db'

/** Sessions were files, `.cosmo/runs/<id>.run.json`, with the chat as one of the fields. */
const SUFFIX = '.run.json'

/**
 * Put the sessions that are files in `dir` into the database. The files stay as they are: a copy, and what an earlier version of Cosmo goes
 * on with. What such a version has written since is put in again. Each goes when its session is removed.
 */
export async function importFiles(dir: string, db: SessionDb): Promise<void> {
  const names = (await fsp.readdir(dir).catch(() => [])).filter((name) => name.endsWith(SUFFIX))
  if (names.length === 0) return
  const known = db.written()
  for (const name of names) {
    const [file, id] = [path.join(dir, name), name.slice(0, -SUFFIX.length)]
    try {
      const stat = await fsp.lstat(file)
      const written = Math.floor(stat.mtimeMs)
      if (!stat.isFile() || written <= (known.get(id) ?? -1)) continue
      const { chat, ...record } = fields(JSON.parse(await fsp.readFile(file, 'utf8')))
      if (str(record.id) !== id) continue
      db.put({ id, record: JSON.stringify(record), written }, null, () => Chat.from(chat).savedSince(NOTHING_SAVED))
    } catch (e) {
      logWarn(`${file} is not taken over: ${reason(e)}`)
    }
  }
}
