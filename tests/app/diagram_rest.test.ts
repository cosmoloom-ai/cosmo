import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { at, box, canvas, click, drag, file, FILES, isSelected, middle, open, place, pull, read, SIZE, start, until, viewOf } from './diagram_kit'
import { MOD } from './harness'

// What seldom happens to a diagram: its file cannot be written, a box with very many lines, and the keys nobody thinks of first.

/** A hub with more lines than are drawn anew while the hand moves. */
const SPOKES = 60
const HUB = file('freeform', 'Hub', [
  { id: 'hub', label: 'Hub', position: { x: 1200, y: 400 } },
  ...Array.from({ length: SPOKES }, (_, i) => ({ id: `s${i}`, label: `Spoke ${i}`, position: { x: (i % 10) * 260, y: i < 30 ? Math.floor(i / 10) * 110 - 200 : Math.floor(i / 10) * 110 + 300 } }))
], Array.from({ length: SPOKES }, (_, i) => ({ id: `l${i}`, source: 'hub', target: `s${i}` })))

it('says when the file cannot be written, keeps what was drawn, and writes it at the next try', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  const folder = path.dirname(place(t, 'ideas'))
  fs.chmodSync(folder, 0o555)
  try {
    await drag(t, middle(0, 0), middle(40, 90))
    await page.getByText('The last change is not saved').waitFor()
    await t.shot('diagram-not-saved')
    expect(box(t, 'a')?.position).toEqual({ x: 0, y: 0 })
    await page.getByRole('button', { name: 'Try again' }).click()
    await page.getByText('The last change is not saved').waitFor()
  } finally {
    fs.chmodSync(folder, 0o755)
  }
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.getByText('The last change is not saved').waitFor({ state: 'detached' })
  await until(() => expect(box(t, 'a')?.position?.y).toBeGreaterThan(60))
})

it('says it on another page too, where the canvas is not to be seen', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  const folder = path.dirname(place(t, 'ideas'))
  fs.chmodSync(folder, 0o555)
  try {
    await drag(t, middle(0, 0), middle(40, 90))
    await page.getByTestId('place-home').click()
    await page.getByText('The last change is not saved').waitFor()
    // It names the diagram's own file and says why.
    await page.getByText('could not write diagrams/ideas.json: Permission denied').waitFor()
  } finally {
    fs.chmodSync(folder, 0o755)
  }
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Try again' }).click()
  await until(() => expect(box(t, 'a')?.position?.y).toBeGreaterThan(60))
})

it('moves a box with very many lines, and they follow', async () => {
  await using t = await start({ projects: { shop: { ...FILES, '.cosmo/diagrams/hub.json': HUB } } })
  const { page } = t
  await open(t, 'hub')
  const from: [number, number] = [1200 + SIZE.w / 2, 400 + SIZE.h / 2]
  await pull(t, from, [from[0] + 120, from[1] + 40])
  await t.shot('diagram-hub')
  await page.mouse.up()
  await until(() => expect(box(t, 'hub', 'hub')?.position?.x).toBeGreaterThan(1260))
  expect(read(t, 'hub').edges).toHaveLength(SPOKES)
})

it('takes the keys that other programs have too', async () => {
  await using t = await start()
  const { page } = t
  await open(t)
  await canvas(t).focus()
  // Zoom, with and without the modifier.
  const zoom = async (): Promise<number> => (await viewOf(t)).zoom
  await page.keyboard.press('0')
  await until(async () => expect(await zoom()).toBeCloseTo(1))
  await page.keyboard.press('+')
  await until(async () => expect(await zoom()).toBeCloseTo(1.2))
  await page.keyboard.press('-')
  await until(async () => expect(await zoom()).toBeCloseTo(1))
  await page.keyboard.press(`${MOD}+Equal`)
  await until(async () => expect(await zoom()).toBeCloseTo(1.2))
  await page.keyboard.press(`${MOD}+Digit0`)
  await until(async () => expect(await zoom()).toBeCloseTo(1))
  await page.keyboard.press(`${MOD}+Minus`)
  await until(async () => expect(await zoom()).toBeCloseTo(1 / 1.2))
  await page.keyboard.press(`${MOD}+Digit0`)

  // Cut, undo, and redo with Y.
  await page.keyboard.press('Shift+Digit1')
  await click(t, middle(0, 260))
  await isSelected(t, 'Mail')
  await page.keyboard.press(`${MOD}+x`)
  await until(() => expect(box(t, 'c')).toBeUndefined())
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'c')).toBeDefined())
  await page.keyboard.press(`${MOD}+y`)
  await until(() => expect(box(t, 'c')).toBeUndefined())
  await page.keyboard.press(`${MOD}+v`)
  await until(() => expect(read(t).nodes.some(({ label }) => label === 'Mail')).toBe(true))

  // Escape while an area is drawn: what was selected before is selected again.
  await click(t, middle(400, 0))
  await isSelected(t, 'Orders')
  const [a, b] = [await at(t, 260, 130), await at(t, 60, 330)]
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x - 20, b.y - 20)
  await page.mouse.move(b.x, b.y)
  await isSelected(t, 'Mail')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await isSelected(t, 'Orders')
})

it('goes from message to message of a sequence with Tab', async () => {
  await using t = await start()
  const { page } = t
  await open(t, 'checkout')
  await canvas(t).focus()
  await page.keyboard.press(`${MOD}+a`)
  const said = async (): Promise<string> => /Selected: (.*)/.exec((await canvas(t).getAttribute('aria-label')) ?? '')?.[1] ?? ''
  await until(async () => expect(await said()).not.toBe(''))
  const seen: string[] = []
  for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(key)
    await page.waitForTimeout(60)
    seen.push(await said())
  }
  expect(seen).toEqual(['paid', 'charge', 'paid', 'charge'])
})
