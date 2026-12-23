import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { replaceFile, type Store } from '../../core/store'
import { fields, str, strs } from '../../core/util/fields'

/** Text of the user's that is not in its file, with what the file held when they wrote it. */
export interface Draft {
  path: string
  base: string
  text: string
}

/**
 * Edits that could not go into their file (someone else changed the same lines, or it cannot be written) are kept beside the project's
 * runs, so that they are there when the file is opened again, after a restart too.
 */
export class Drafts {
  private readonly folder: string
  private readonly copies: string

  constructor(store: Store) {
    this.folder = path.join(store.runsDir(), 'drafts')
    this.copies = path.join(this.folder, 'copies.json')
  }

  /** A file of a worktree has another key than the same one of the workspace. */
  private file(root: string, rel: string): string {
    return path.join(this.folder, `${createHash('sha256').update(`${root}\0${rel}`).digest('hex').slice(0, 24)}.json`)
  }

  read(root: string, rel: string): Draft | null {
    try {
      const raw = fields(JSON.parse(fs.readFileSync(this.file(root, rel), 'utf8')))
      return typeof raw.text === 'string' && typeof raw.base === 'string' ? { path: str(raw.path), base: raw.base, text: raw.text } : null
    } catch {
      return null
    }
  }

  keep(root: string, draft: Draft): void {
    replaceFile(this.file(root, draft.path), JSON.stringify(draft))
  }

  drop(root: string, rel: string): void {
    fs.rmSync(this.file(root, rel), { force: true })
  }

  /** A copy of the user's text that was made as Cosmo ended: they are told at the next start. */
  noteCopy(file: string): void {
    replaceFile(this.copies, JSON.stringify([...this.readCopies(), file]))
  }

  takeCopies(): string[] {
    const files = this.readCopies()
    if (files.length) fs.rmSync(this.copies, { force: true })
    return files
  }

  private readCopies(): string[] {
    try {
      return strs(JSON.parse(fs.readFileSync(this.copies, 'utf8')))
    } catch {
      return []
    }
  }
}
