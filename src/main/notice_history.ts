import path from 'node:path'
import { configDir } from '../core/config/dir'
import { newId, now } from '../core/model'
import { logWarn, readJson, writeJson } from '../core/store'
import { bool, fields, listOf, num, oneOf, optStr, str } from '../core/util/fields'
import { reason } from '../core/util/paths'
import type { MissionQuestion, Notice } from '../shared/notices'

/** The newest are kept. */
const KEEP = 200

function questionFrom(raw: unknown): MissionQuestion | null {
  const f = fields(raw)
  return f.kind === undefined ? null : { kind: oneOf(f.kind, ['plan', 'choose', 'stuck', 'budget', 'trouble'], 'trouble'), step: optStr(f.step) }
}

/** `title` in the file is the whole sentence and `sub` the session, as earlier versions wrote and read them. */
function read(raw: unknown): Notice {
  const f = fields(raw)
  const [title, sub] = [str(f.title, ''), str(f.sub, '')]
  return {
    id: str(f.id), at: num(f.at, 0), kind: oneOf(f.kind, ['needs_you', 'finished', 'failed', 'info'], 'info'), title: sub || title, text: optStr(f.text) ?? (sub ? title : ''),
    agent: optStr(f.agent), root: optStr(f.root), run_id: optStr(f.run_id), mission_id: optStr(f.mission_id), question: questionFrom(f.question), unread: bool(f.unread, false)
  }
}

/** Every notice of every workspace, the newest first: `notifications.json` beside the settings. */
export class NoticeHistory {
  private list: Notice[]

  constructor(
    /** What happened in a session, as one sentence. */
    private readonly sentence: (notice: Notice) => string,
    private readonly file = path.join(configDir(), 'notifications.json')
  ) {
    this.list = readJson(file, listOf(read)).slice(0, KEEP)
  }

  all(): readonly Notice[] {
    return this.list
  }

  unread(): number {
    return this.list.filter((notice) => notice.unread).length
  }

  push(notice: Omit<Notice, 'id' | 'at' | 'unread'>): Notice {
    const made: Notice = { id: newId('n'), at: now(), ...notice, unread: true }
    this.set([made, ...this.list].slice(0, KEEP))
    return made
  }

  /** Marks those `which` picks; whether that changed any. */
  mark(which: (notice: Notice) => boolean, unread: boolean): boolean {
    if (!this.list.some((notice) => notice.unread !== unread && which(notice))) return false
    this.set(this.list.map((notice) => (notice.unread !== unread && which(notice) ? { ...notice, unread } : notice)))
    return true
  }

  clear(): void {
    this.set([])
  }

  private set(list: Notice[]): void {
    this.list = list
    try {
      writeJson(this.file, list.map((notice) => (notice.agent ? { ...notice, title: this.sentence(notice), sub: notice.title } : notice)))
    } catch (e) {
      logWarn(`notifications not saved: ${reason(e)}`)
    }
  }
}
