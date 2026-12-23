import path from 'node:path'
import { configDir } from '../config/dir'
import { readJson, writeJson } from '../store'
import { bool, fields, str } from '../util/fields'
import { VERSION } from '../version'
import type { Offer } from './releases'

/** `<config>/release-notes.json`: what an update brought, shown once by the new version. */
interface Saved {
  version: string
  notes: string
  show_on_startup: boolean
}

const file = (): string => path.join(configDir(), 'release-notes.json')

function read(): Saved | null {
  const saved = readJson(file(), (raw) => {
    const o = fields(raw)
    return { version: str(o.version, ''), notes: str(o.notes, ''), show_on_startup: bool(o.show_on_startup, false) }
  })
  return saved.version === VERSION && saved.notes.trim() ? saved : null
}

export const saveNotes = ({ version, notes }: Offer): void => writeJson(file(), { version, notes, show_on_startup: true } satisfies Saved)

/** The notes of this version (Markdown), when an update brought them. */
export const currentNotes = (): string | null => read()?.notes ?? null

/** Those that were not shown yet. */
export function unseenNotes(): string | null {
  const saved = read()
  return saved?.show_on_startup ? saved.notes : null
}

export function notesSeen(): void {
  const saved = read()
  if (saved?.show_on_startup) writeJson(file(), { ...saved, show_on_startup: false })
}
