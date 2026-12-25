import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import { launch, type TestApp } from './harness'
import { AGENT, BOOK, designed, FILES, openView, type View } from './design_project'

/** The numbers are those of the machine the tests run on; the limits leave room for a busy one. */
const said: string[] = []
const tell = (what: string, ms: number): number => {
  said.push(`${what}: ${ms.toFixed(0)} ms`)
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'design-speed.txt'), `${said.join('\n')}\n`)
  return ms
}

/** Runs `work` in the page and waits until `until` is drawn: how long that took, and the longest the window stood still. */
async function measured({ page }: TestApp, work: () => Promise<unknown>, until: { selector: string; text?: string; gone?: boolean }): Promise<{ took: number; still: number }> {
  await page.evaluate(({ selector, text, gone }) => {
    const seen = window as unknown as { done: Promise<{ took: number; still: number }> }
    const isThere = (): boolean => [...document.querySelectorAll(selector)].some((element) => !text || element.textContent!.includes(text))
    // It would measure nothing.
    if (isThere() !== Boolean(gone)) throw new Error(`${selector} is ${gone ? 'not there' : 'there already'}`)
    seen.done = new Promise((done) => {
      const start = performance.now()
      let last = start
      let still = 0
      const look = (): void => {
        const now = performance.now()
        still = Math.max(still, now - last)
        last = now
        if (isThere() !== Boolean(gone)) requestAnimationFrame(() => done({ took: performance.now() - start, still }))
        else setTimeout(look)
      }
      look()
    })
  }, until)
  await work()
  return page.evaluate(() => (window as unknown as { done: Promise<{ took: number; still: number }> }).done)
}

const OPS = 600
const contract = (): string => `openapi: 3.1.0\ninfo: { title: Large API, version: 1.0.0 }\npaths:\n${Array.from({ length: OPS / 2 }, (_, n) => `  /things${n}/{id}:\n${['get', 'post'].map((method) => `    ${method}:\n      tags: [Group ${n % 20}]\n      operationId: ${method}Thing${n}\n      summary: ${method} thing ${n}\n      parameters:\n        - { name: id, in: path, required: true, schema: { type: string } }\n      responses:\n        '200':\n          description: The thing\n          content: { application/json: { schema: { $ref: '#/components/schemas/Thing${n}' } } }\n`).join('')}`).join('')}components:\n  schemas:\n${Array.from({ length: OPS / 2 }, (_, n) => `    Thing${n}:\n      type: object\n      properties:\n        name: { type: string }\n        size: { type: integer }\n`).join('')}`

it('stays quick with a large contract, many screens and many diagrams', async () => {
  await using t = await launch({
    trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT },
    prepare(home) {
      const root = path.join(home, 'klinik')
      designed(root)
      const store = new Store(root)
      fs.writeFileSync(path.join(root, 'contracts/openapi.yaml'), contract())
      for (let n = 0; n < 40; n++) screens.save(store, { ...screens.Screen.default(), title: `Screen ${n}`, name: `screen-${n}`, prompt: 'A page' }, BOOK)
      const flow = fs.readFileSync(path.join(root, '.cosmo/diagrams/klinik.json'), 'utf8')
      for (let n = 0; n < 200; n++) fs.writeFileSync(path.join(root, `.cosmo/diagrams/flow-${n}.json`), flow.replace('"Klinik"', `"Flow ${n}"`))
    }
  })
  const { page } = t
  const open = async (view: View, until: { selector: string; text?: string }): Promise<{ took: number; still: number }> => {
    const result = await measured(t, () => openView(page, view), until)
    tell(`${view}: open`, result.took)
    tell(`${view}: longest stop while opening`, result.still)
    return result
  }
  await page.getByTestId('new-task').waitFor()
  expect((await open('Contracts', { selector: 'h1', text: 'Large API' })).took).toBeLessThan(2500)
  const search = page.getByRole('textbox', { name: 'Search operations, messages and schemas' })
  await search.click()
  const found = await measured(t, () => search.pressSequentially('thing299', { delay: 25 }), { selector: 'nav code, nav .mono', text: '/things0/', gone: true })
  tell('Contracts: longest stop while searching', found.still)
  expect(found.still).toBeLessThan(500)

  expect((await open('Diagrams', { selector: '[data-testid="diagram-card"]', text: 'Flow' })).took).toBeLessThan(2500)
  await t.shot('design-diagrams-many')
  expect((await open('Screens', { selector: 'iframe[title="Screens"]' })).took).toBeLessThan(2500)
  const start = performance.now()
  await page.frameLocator('iframe[title="Screens"]').getByText('Screen 39', { exact: true }).waitFor()
  expect(tell('Screens: 42 on the canvas', performance.now() - start)).toBeLessThan(5000)
  await page.waitForTimeout(1500)
  await t.shot('design-screens-many')
  expect(t.errors).toEqual([])
}, 120_000)
