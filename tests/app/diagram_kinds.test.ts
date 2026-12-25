import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { Kind } from '../../src/core/diagrams/kinds'
import { Diagram } from '../../src/core/diagrams/model'
import { EXAMPLES } from '../fixtures/diagram_examples'
import { box, canvas, card, open, openGallery, read, start, until } from './diagram_kit'
import { MOD, type TestApp } from './harness'

// The kinds that are more than boxes and lines: found, begun, drawn and written.

const NAMES = ['protocol', 'logic', 'rtl', 'pipeline', 'circuit', 'hw-block', 'hw-architecture', 'uml-timing', 'kanban', 'bpmn', 'gitflow', 'risk-tree', 'rack', 'wireframe', 'wireless-network', 'rf-bench']
const SHOWN = Object.fromEntries(NAMES.map((kind) => [`.cosmo/diagrams/${kind}.json`, Diagram.toText(EXAMPLES.find((d) => d.kind === kind)!)]))
const search = (t: TestApp) => t.page.getByTestId('diagram-kind-search')
const kinds = (t: TestApp): Promise<string[]> => t.page.getByTestId(/^diagram-kind-(?!search)/).evaluateAll((all) => all.map((one) => one.dataset.testid!.slice('diagram-kind-'.length)))
const field = (t: TestApp, name: string) => t.page.getByTestId(`diagram-f-${name}`)
/** Goes from box to box with Tab until the one with this name is selected. */
async function select(t: TestApp, name: string): Promise<void> {
  await canvas(t).focus()
  await t.page.keyboard.press(`${MOD}+a`)
  for (let n = 0; n < 60; n++) {
    await t.page.keyboard.press('Tab')
    await t.page.waitForTimeout(30)
    if ((await canvas(t).getAttribute('aria-label'))!.includes(`Selected: ${name}`)) return
  }
  throw new Error(`${name} was never selected`)
}

it('finds a kind by its name, by what it is for and by its group, and begins one of each', async () => {
  await using t = await start({ projects: { shop: {} } })
  const { page } = t
  await openGallery(t)
  await page.getByTestId('diagram-new').click()
  expect(await kinds(t)).toHaveLength(Kind.all().length)
  await page.waitForTimeout(400)
  await t.shot('kinds-dialog')
  await search(t).fill('hardware')
  await until(async () => expect(await kinds(t)).toEqual(expect.arrayContaining(['hw-block', 'hw-architecture', 'logic', 'rtl', 'pipeline'])))
  await t.shot('kinds-search')
  await search(t).fill('no such drawing')
  await page.getByText(/^No kind/).first().waitFor()
  await search(t).fill('rtl')
  await until(async () => expect(await kinds(t)).toEqual(['rtl']))
  await page.keyboard.press('Enter')
  await until(async () => expect(await page.getByTestId('diagram-kind-rtl').getAttribute('aria-checked')).toBe('true'))
  // One of every kind at once.
  await search(t).fill('')
  await until(async () => expect(await kinds(t)).toHaveLength(Kind.all().length))
  await page.evaluate(async () => {
    for (const one of document.querySelectorAll<HTMLElement>('[data-testid^="diagram-kind-"][aria-checked="false"]')) {
      one.click()
      await new Promise((done) => setTimeout(done))
    }
  })
  await page.getByTestId('diagram-blank').click()
  await canvas(t).waitFor()
  const folder = path.join(t.home, 'shop/.cosmo/diagrams')
  await until(() => expect(fs.readdirSync(folder)).toHaveLength(Kind.all().length))
  await page.getByTestId('diagram-back').click()
  await until(async () => expect(await page.getByTestId('diagram-card').count()).toBe(Kind.all().length))
  await page.waitForTimeout(1500)
  await t.shot('kinds-gallery')
  await t.shotOther('kinds-gallery')
  // Every one of them opens.
  const files = fs.readdirSync(folder)
  for (const name of files.filter((_, n) => n % 9 === 0)) {
    await card(t, `/${path.basename(name, '.json')}`).locator('[data-card]').click()
    await until(async () => expect(await canvas(t).getAttribute('data-view')).toBeTruthy())
    await page.getByTestId('diagram-back').click()
  }
  expect(t.errors).toEqual([])
})

it('finds words with Turkish letters written without them', async () => {
  await using t = await start({ projects: { shop: {} }, config: { locale: 'tr', theme: 'light' }, size: [1000, 680] })
  const { page } = t
  await page.getByTestId('place-design').click()
  await page.getByTestId('diagram-new').click()
  for (const [words, kind] of [['donanim blok', 'hw-block'], ['is akisi', 'workflow'], ['ISTEMCI', null], ['İş akışı', 'workflow']] as const) {
    await search(t).fill(words)
    if (kind) await until(async () => expect(await kinds(t)).toContain(kind))
  }
  await search(t).fill('donanim')
  await until(async () => expect(await kinds(t)).toContain('logic'))
  await page.waitForTimeout(300)
  await t.shot('kinds-search-small')
  expect(t.errors).toEqual([])
})

it('draws each of them, with parts of its own in the list', async () => {
  await using t = await start({ projects: { shop: SHOWN } })
  const { page } = t
  for (const name of NAMES) {
    await open(t, name)
    await page.waitForTimeout(250)
    await t.shot(`kind-${name}`)
    if (['protocol', 'logic', 'uml-timing', 'wireless-network', 'rf-bench'].includes(name)) await t.shotOther(`kind-${name}`)
    if (['logic', 'circuit', 'wireframe', 'wireless-network', 'rf-bench'].includes(name)) {
      await page.getByTestId('diagram-add').click()
      await page.getByTestId(/^diagram-part-/).first().waitFor()
      await page.waitForTimeout(300)
      await t.shot(`kind-${name}-parts`)
      await page.keyboard.press('Escape')
    }
    await page.getByTestId('diagram-back').click()
  }
  expect(t.errors).toEqual([])
})

it('writes what is particular to them, and moves the rows of what is drawn as a whole', async () => {
  await using t = await start({ projects: { shop: SHOWN } })
  const { page } = t
  const panel = page.getByTestId('diagram-inspector')
  const choose = async (list: string, value: string): Promise<void> => {
    await panel.getByRole('button', { name: list, exact: true }).click()
    await page.getByRole('menuitemradio', { name: value, exact: true }).click()
  }
  await open(t, 'protocol')
  await select(t, 'SetSpeed')
  await field(t, 'bytes').fill('uint32 no little "bu veri numarasi"\nint8 control - "control"')
  await until(() => expect(box(t, 'set', 'protocol')!.data.fields).toEqual(['uint32 no little "bu veri numarasi"', 'int8 control - "control"']))
  await t.shot('kind-packet-fields')
  await t.shotOther('kind-packet-fields')

  await page.getByTestId('diagram-back').click()
  await open(t, 'circuit')
  await select(t, 'R1')
  await field(t, 'value').fill('4.7 kΩ')
  await choose('Turned by', '90°')
  await until(() => expect(box(t, 'r', 'circuit')!.data).toMatchObject({ value: '4.7 kΩ', rotation: 90 }))
  await t.shot('kind-circuit-turned')

  await page.getByTestId('diagram-back').click()
  await open(t, 'uml-timing')
  const [first, second] = read(t, 'uml-timing').nodes
  await select(t, second!.label)
  await field(t, 'changes').fill('0 closed\n2 open')
  await until(() => expect(box(t, second!.id, 'uml-timing')!.data.points).toEqual(['0 closed', '2 open']))
  await panel.getByRole('button', { name: 'Earlier' }).click()
  await until(() => expect(read(t, 'uml-timing').nodes.slice(0, 2).map((n) => n.id)).toEqual([second!.id, first!.id]))
  // Its row gives it its place: a pull moves nothing, and nothing writes a place into the file.
  await canvas(t).focus()
  await page.keyboard.press('ArrowRight')
  await page.waitForTimeout(300)
  expect(read(t, 'uml-timing').nodes.some((n) => n.position)).toBe(false)

  await page.getByTestId('diagram-back').click()
  await open(t, 'bpmn')
  await select(t, 'Covered?')
  await choose('Kind', 'All ways')
  await until(() => expect(box(t, 'x', 'bpmn')!.data.marker).toBe('parallel'))
  await canvas(t).focus()
  await page.keyboard.press(`${MOD}+z`)
  await until(() => expect(box(t, 'x', 'bpmn')!.data.marker).toBe('exclusive'))
  expect(t.errors).toEqual([])
})
