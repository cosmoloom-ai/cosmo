import fs from 'node:fs'
import path from 'node:path'
import { expect, vi } from 'vitest'
import { nodeSize } from '../../src/core/diagrams/size'
import { Diagram } from '../../src/core/diagrams/model'
import { launch, type TestApp } from './harness'

/** For tests of diagrams: a shop with four of them, their files, and the hand on the canvas. */

export interface Box { id: string; type?: string; label?: string; position?: { x: number; y: number }; data?: object }
export interface Line { id: string; source: string; target: string; type?: string; label?: string; data?: object }
export const file = (kind: string, title: string, nodes: Box[], edges: Line[] = []): string => JSON.stringify({ version: 1, kind, title, nodes: nodes.map((n) => ({ type: 'box', label: n.id, ...n })), edges: edges.map((e) => ({ type: 'arrow', ...e })) })

export const IDEAS = file('freeform', 'Ideas', [
  { id: 'a', label: 'Cart', position: { x: 0, y: 0 } }, { id: 'b', label: 'Orders', position: { x: 400, y: 0 } }, { id: 'c', label: 'Mail', position: { x: 0, y: 260 } }
], [{ id: 'a-b', source: 'a', target: 'b', label: 'places' }])
export const CHECKOUT = file('uml-sequence', 'Checkout', [{ id: 'web', type: 'participant', label: 'Web' }, { id: 'pay', type: 'participant', label: 'Payments' }], [
  { id: 'm1', source: 'web', target: 'pay', type: 'message', label: 'charge', data: { order: 1 } }, { id: 'm2', source: 'pay', target: 'web', type: 'message', label: 'paid', data: { order: 2 } }
])
export const FLOW = file('dataflow', 'Import', [{ id: 's', type: 'external-entity', label: 'Supplier' }, { id: 'd', type: 'datastore', label: 'Catalogue' }], [{ id: 's-d', source: 's', target: 'd', type: 'dataflow' }])
export const KEY = '.cosmo/diagrams/ideas.json'
export const FILES = { '.cosmo/diagrams/ideas.json': IDEAS, '.cosmo/diagrams/checkout.json': CHECKOUT, '.cosmo/diagrams/import.json': FLOW, '.cosmo/diagrams/broken.json': '{ "kind": ' }
/** The size every plain box has. */
export const SIZE = nodeSize(Diagram.from(JSON.parse(IDEAS)).nodes[0]!)

export const start = (more: Parameters<typeof launch>[0] = {}): Promise<TestApp> => launch({ trusted: true, projects: { shop: FILES }, ...more })
export const place = ({ home }: TestApp, name: string): string => path.join(home, 'shop/.cosmo/diagrams', `${name}.json`)
export const read = (t: TestApp, name = 'ideas'): Diagram => Diagram.from(JSON.parse(fs.readFileSync(place(t, name), 'utf8')))
export const box = (t: TestApp, id: string, name?: string) => read(t, name).nodes.find((n) => n.id === id)
/** An agent, an editor or git writes the file. */
export const write = (t: TestApp, change: (d: Diagram) => void, name = 'ideas'): void => {
  const d = read(t, name)
  change(d)
  fs.writeFileSync(place(t, name), JSON.stringify(d, null, 2))
}
export const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 8000, interval: 40 })
export const canvas = ({ page }: TestApp) => page.getByTestId('diagram-canvas')
export const card = ({ page }: TestApp, name: string) => page.locator(`[data-testid="diagram-card"][data-key$="${name}.json"]`)
export const titles = ({ page }: TestApp): Promise<string[]> => page.getByTestId('diagram-card').locator('[data-card]').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')!))

export async function openGallery(t: TestApp): Promise<void> {
  await t.page.getByTestId('place-design').click()
  // In a narrow window the views are a menu.
  const tab = t.page.getByRole('radio', { name: 'Diagrams' })
  const views = t.page.getByRole('main').getByRole('button', { name: /^(Diagrams|Screens|Contracts)$/ }).first()
  await tab.or(views).first().waitFor()
  if (await tab.isVisible()) await tab.click()
  else {
    await views.click()
    await t.page.getByRole('menu').getByText('Diagrams', { exact: true }).click()
  }
  await t.page.getByTestId('diagram-gallery').waitFor()
}
export async function open(t: TestApp, name = 'ideas'): Promise<void> {
  await openGallery(t)
  await card(t, name).locator('[data-card]').click()
  await canvas(t).waitFor()
  await until(async () => expect(await canvas(t).getAttribute('data-view')).toBeTruthy())
}
export async function viewOf(t: TestApp): Promise<{ x: number; y: number; zoom: number }> {
  // It is there once the canvas was painted.
  await expect.poll(() => canvas(t).getAttribute('data-view')).not.toBeNull()
  const [x, y, zoom] = (await canvas(t).getAttribute('data-view'))!.split(' ').map(Number) as [number, number, number]
  return { x, y, zoom }
}
/** Where a point of the drawing is in the window. */
export async function at(t: TestApp, x: number, y: number): Promise<{ x: number; y: number }> {
  const [area, view] = [(await canvas(t).boundingBox())!, await viewOf(t)]
  return { x: area.x + view.x + x * view.zoom, y: area.y + view.y + y * view.zoom }
}
export const middle = (x: number, y: number): [number, number] => [x + SIZE.w / 2, y + SIZE.h / 2]
export async function click(t: TestApp, [x, y]: [number, number], options: Parameters<TestApp['page']['mouse']['click']>[2] = {}): Promise<void> {
  const p = await at(t, x, y)
  await t.page.mouse.click(p.x, p.y, options)
}
/** Presses at one place and goes to the other; the button stays down until `drop`. */
export async function pull(t: TestApp, from: [number, number], to: [number, number], button: 'left' | 'middle' = 'left'): Promise<void> {
  const [a, b] = [await at(t, ...from), await at(t, ...to)]
  await t.page.mouse.move(a.x, a.y)
  await t.page.mouse.down({ button })
  for (const part of [0.1, 0.4, 0.8, 1]) await t.page.mouse.move(a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part)
}
export const drag = async (t: TestApp, from: [number, number], to: [number, number]): Promise<void> => {
  await pull(t, from, to)
  await t.page.mouse.up()
}
/** What is selected, as the canvas says it. */
export const isSelected = (t: TestApp, names: string | null): Promise<void> => until(async () => {
  const label = await canvas(t).getAttribute('aria-label')
  if (names === null) expect(label).not.toContain('Selected')
  else expect(label).toContain(`Selected: ${names}`)
})
/** Undo in the note at the corner. A note takes no click right after it came. */
export const undoInNote = ({ page }: TestApp, check: () => void): Promise<unknown> => until(async () => {
  await page.getByRole('button', { name: 'Undo' }).last().click({ timeout: 500 }).catch(() => {})
  check()
})
