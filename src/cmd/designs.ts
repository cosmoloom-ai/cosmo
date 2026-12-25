import * as contracts from '../core/contracts'
import * as diagrams from '../core/diagrams'
import * as screens from '../core/screens'
import { type Choices, PARTS } from '../core/design_updates/choices'
import { call } from './app'
import { choice, Usage } from './command'
import { type Context, pad, type Words } from './context'

// What Diagrams & Screens shows, from the files of the workspace.

export async function listDiagrams(c: Context): Promise<void> {
  const all = (await diagrams.list(c.store)).map(([key, { title, kind }]) => ({ key, title, kind }))
  c.answer(all, () => {
    if (all.length === 0) c.say('No diagrams.')
    for (const { key, title, kind } of all) c.say(`${key}  ${kind}  ${title}`)
  })
}

/** What it shows, in a few lines; with `--json` as its file has it. */
export async function showDiagram(c: Context, { words: [key] }: Words): Promise<void> {
  const diagram = await found(c, key!)
  c.answer(diagram, () => c.say(diagrams.reading(key!, diagram)))
}

export async function removeDiagram(c: Context, { words: [key] }: Words): Promise<void> {
  await found(c, key!)
  diagrams.delete_(c.store, key!)
  c.done()
}

async function found(c: Context, key: string): Promise<diagrams.Diagram> {
  const diagram = (await diagrams.list(c.store)).find(([known]) => known === key)?.[1]
  if (!diagram) throw new Error(`no diagram \`${key}\`; see \`cosmo diagram list\``)
  return diagram
}

export function listScreens(c: Context): void {
  const all = screens.list(c.store).map(({ name, title, device, variant_of }) => ({ name, title, device, variant_of: variant_of ?? null, file: screens.htmlPath(c.store, name) }))
  c.answer(all, () => {
    if (all.length === 0) c.say('No screens.')
    for (const { name, title, device, file } of all) c.say(`${pad(name, 20)} ${device}  ${title}  ${file}`)
  })
}

export function removeScreen(c: Context, { words: [name] }: Words): void {
  if (!screens.list(c.store).some((screen) => screen.name === name)) throw new Error(`no screen \`${name}\`; see \`cosmo screen list\``)
  screens.delete_(c.store, name!)
  c.done()
}

export async function listContracts(c: Context): Promise<void> {
  const all = await contracts.list(c.root)
  c.answer(all, () => {
    if (all.length === 0) c.say('No API contracts.')
    for (const { rel, spec } of all) c.say(`${rel}  ${spec}`)
  })
}

/** What follows the code of the project by itself; with a kind and `on` or `off` it is changed. */
export async function autoUpdate(c: Context, { words: [part, to] }: Words): Promise<void> {
  if (part !== undefined && to === undefined) throw new Usage()
  const change = part === undefined ? {} : { part: choice('kind', part, PARTS), on: choice('state', to!, ['on', 'off']) === 'on' }
  const now: Choices = await call(c, 'design.updates', change)
  c.answer(now, () => PARTS.forEach((one) => c.say(`${pad(one, 10)} ${now[one] ? 'on' : 'off'}`)))
}
