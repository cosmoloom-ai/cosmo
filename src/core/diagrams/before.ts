import fs from 'node:fs'
import { replaceFile, type Store } from '../store'
import { type Key, parse, pathOf } from './files'
import type { Diagram } from './model'

/**
 * What a diagram was before agents changed it, until the user has seen the change. A drawing somebody made is never lost to an agent that had
 * another idea of it. It lies with the worktree data, which git leaves out.
 */
const fileOf = (store: Store, key: Key): string => store.path(`worktrees/diagrams-before/${encodeURIComponent(key)}`)

/** Keeps the diagram as it is now, unless an earlier state still waits to be seen. */
export function keepBefore(store: Store, key: Key): void {
  const file = fileOf(store, key)
  if (!fs.existsSync(file)) replaceFile(file, fs.readFileSync(pathOf(store, key)))
}

export const hasBefore = (store: Store, key: Key): boolean => fs.existsSync(fileOf(store, key))

/** What it was; null: no agent changed it since the user looked. */
export function before(store: Store, key: Key): Diagram | null {
  try {
    return parse(fs.readFileSync(fileOf(store, key), 'utf8'), key)
  } catch {
    return null
  }
}

export const forgetBefore = (store: Store, key: Key): void => fs.rmSync(fileOf(store, key), { force: true })
