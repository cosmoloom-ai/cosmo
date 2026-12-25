import fs from 'node:fs'
import path from 'node:path'
import * as contracts from '../contracts'
import * as diagrams from '../diagrams'
import * as screens from '../screens'
import { replaceUnchanged, type Store } from '../store'
import { fields, strs } from '../util/fields'
import { reason } from '../util/paths'
import type { Doc } from './documents'
import { keepUndo } from './undo'

/** One block of an answer. */
export interface Edit {
  rel: string
  /** The lines to replace; null: `next` is a part of a diagram. */
  old: string | null
  next: string
}

export interface Outcome {
  changed: Doc[]
  /** Documents that were to change and stayed as they were. */
  failed: { doc: Doc; why: string }[]
}

const BLOCK = /^<{7} *`?([^\n`]+?)`? *\r?\n([\s\S]*?)^>{7}.*$/gm

export function editsIn(answer: string): Edit[] {
  return [...answer.matchAll(BLOCK)].map(([, rel, body]) => {
    const middle = /^={7} *\r?\n/m.exec(body!)
    return middle ? { rel: rel!, old: body!.slice(0, middle.index), next: body!.slice(middle.index + middle[0].length) } : { rel: rel!, old: null, next: body! }
  })
}

/** Changes the documents the answer names, and no other file: each as a whole or not at all, and only when it still can be read after it. */
export async function applyAnswer(store: Store, root: string, docs: readonly Doc[], answer: string): Promise<Outcome> {
  const edits = Map.groupBy(editsIn(answer), ({ rel }) => rel)
  const outcome: Outcome = { changed: [], failed: [] }
  for (const doc of docs) {
    const own = edits.get(doc.rel)
    if (!own) continue
    try {
      if (await (doc.part === 'diagrams' ? changeDiagram(store, doc, own) : changeText(store, root, doc, own))) outcome.changed.push(doc)
    } catch (e) {
      outcome.failed.push({ doc, why: reason(e) })
    }
  }
  return outcome
}

async function changeDiagram(store: Store, { rel }: Doc, edits: readonly Edit[]): Promise<boolean> {
  const file = diagrams.pathOf(store, rel)
  const before = fs.readFileSync(file, 'utf8')
  const old = await diagrams.read(file)
  let made = old
  for (const { next } of edits) {
    const part: unknown = JSON.parse(next)
    made = diagrams.changed(made, part, strs(fields(part).remove))
  }
  diagrams.normalize(made)
  // One mistake more than there was, and it is not what it says it is.
  const [wrong, known] = [diagrams.problems(made), new Set(diagrams.problems(old))]
  const added = wrong.filter((problem) => !known.has(problem))
  if (added.length > 0) throw new Error(added.join('; '))
  const text = diagrams.Diagram.toText(made)
  if (text === diagrams.Diagram.toText(old)) return false
  diagrams.keepBefore(store, rel)
  if (!replaceUnchanged(file, text, before)) throw new Error('it was changed at the same time')
  return true
}

async function changeText(store: Store, root: string, doc: Doc, edits: readonly Edit[]): Promise<boolean> {
  const before = fs.readFileSync(path.join(root, doc.rel), 'utf8')
  const text = edits.reduce((text, { old, next }) => replaced(text, old, next), before)
  if (text === before) return false
  await (doc.part === 'contracts' ? checkContract(before, text) : checkPage(before, text))
  writeText(store, root, doc, text, before)
  keepUndo(store, doc.rel, before, text)
  return true
}

/** Writes a contract or the page of a screen, unless it no longer is `before`. */
export function writeText(store: Store, root: string, { part, rel }: Pick<Doc, 'part' | 'rel'>, text: string, before: string): void {
  const file = path.join(root, rel)
  if (part === 'contracts') {
    if (!replaceUnchanged(file, text, before)) throw new Error('it was changed at the same time')
    return
  }
  const screen = screens.list(store).find(({ name }) => screens.htmlPath(store, name) === store.path(rel.slice('.cosmo/'.length)))
  if (!screen || fs.readFileSync(file, 'utf8') !== before) throw new Error('it was changed at the same time')
  screens.save(store, screen, text)
}

async function checkContract(before: string, after: string): Promise<void> {
  const [old, made] = [await contracts.parse(before), await contracts.parse(after)]
  if (made.repaired.length > old.repaired.length) throw new Error(`line ${made.repaired.find((line) => !old.repaired.includes(line)) ?? made.repaired[0]} is no valid YAML`)
}

function checkPage(before: string, after: string): void {
  const ends = (html: string): number => html.match(/<\/(html|body|head|style|script)>/gi)?.length ?? 0
  if (ends(after) < ends(before)) throw new Error('the page is not whole')
}

/** `text` with the lines `old` replaced, which have to be in it exactly once. Spaces at the ends of lines do not count. */
export function replaced(text: string, old: string | null, next: string): string {
  if (old === null || !old.trim()) throw new Error('it does not say which lines to replace')
  const end = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = (part: string): string[] => part.replace(/\r?\n$/, '').split(/\r?\n/)
  const [all, wanted] = [text.split(/\r?\n/), lines(old)]
  const same = (at: number): boolean => wanted.every((line, n) => all[at + n]?.trimEnd() === line.trimEnd())
  const found = all.flatMap((_, at) => (same(at) ? [at] : []))
  if (found.length === 1) return all.toSpliced(found[0]!, wanted.length, ...(next.trim() ? lines(next) : [])).join(end)
  if (found.length > 1) throw new Error(`the lines to replace are there ${found.length} times`)
  // A part of a line.
  const [from, to] = [lines(old).join(end), lines(next).join(end)]
  const parts = text.split(from)
  if (parts.length !== 2) throw new Error(`the lines to replace are not in it: ${wanted[0]!.trim().slice(0, 80)}`)
  return parts.join(to)
}
