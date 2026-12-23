import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'
import { launch, type TestApp } from './harness'
import { AGENT, BOOK, FILES, openView, planned, type View } from './plan_project'

/** The numbers are those of the machine the tests run on; the limits leave room for a busy one. */
const said: string[] = []
const tell = (what: string, ms: number): number => {
  said.push(`${what}: ${ms.toFixed(0)} ms`)
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'plan-speed.txt'), `${said.join('\n')}\n`)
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

it('stays quick with a thousand tasks, a large contract, many screens and many notes', async () => {
  await using t = await launch({
    trusted: true, projects: { klinik: FILES }, programs: { claude: AGENT },
    prepare(home) {
      const root = path.join(home, 'klinik')
      planned(root)
      const store = new Store(root)
      tasks.update(store, (all) => {
        for (let n = 0; n < 1000; n++) {
          all.push({ ...tasks.Task.new_(`Task number ${n}`, 'What to do, in a few words.'), id: `t${n}`, status: tasks.TaskStatus.ALL[n % 4]!, needs: n % 3 === 0 && n > 3 ? [`t${n - 3}`] : [], requirements: ['R-001'], criteria: [{ text: 'It works', met: false }] })
        }
      })
      fs.writeFileSync(path.join(root, 'contracts/openapi.yaml'), contract())
      for (let n = 0; n < 40; n++) screens.save(store, { ...screens.Screen.default(), title: `Screen ${n}`, name: `screen-${n}`, prompt: 'A page' }, BOOK)
      for (let n = 0; n < 500; n++) {
        const file = path.join(root, `.cosmo/memory/note-${n}.md`)
        fs.writeFileSync(file, `# Note ${n}\n\n${'Something worth keeping. '.repeat(40)}\n`)
        // Of one moment, so that they are listed by name.
        fs.utimesSync(file, 1_700_000_000, 1_700_000_000)
      }
    }
  })
  const { page } = t
  const open = async (view: View, until: { selector: string; text?: string }): Promise<{ took: number; still: number }> => {
    const result = await measured(t, () => openView(page, view), until)
    tell(`${view}: open`, result.took)
    tell(`${view}: longest stop while opening`, result.still)
    return result
  }
  await openView(page, 'Overview')
  await page.getByText('Requirements').first().waitFor()

  expect((await open('Tasks', { selector: '[data-task]', text: 'Task number' })).took).toBeLessThan(2500)
  await t.shot('plan-tasks-many')
  const filter = page.getByRole('textbox', { name: 'Filter tasks' })
  await filter.click()
  const filtered = await measured(t, () => filter.pressSequentially('number 999', { delay: 25 }), { selector: '[data-task="t4"]', gone: true })
  tell('Tasks: longest stop while filtering', filtered.still)
  expect(filtered.still).toBeLessThan(500)
  await filter.fill('')
  await page.locator('[data-task="t0"]').focus()
  const moved = await measured(t, () => page.keyboard.press('3'), { selector: '[aria-label="Review"] [data-task="t0"]' })
  expect(tell('Tasks: move one to another column', moved.took)).toBeLessThan(1500)
  tell('Tasks: longest stop while moving', moved.still)
  const list = await measured(t, () => page.getByRole('radio', { name: 'List' }).click(), { selector: '[role="radio"][aria-checked="true"][aria-label="List"]' })
  expect(tell('Tasks: change to the list', list.took)).toBeLessThan(1500)
  tell('Tasks: longest stop while changing to the list', list.still)

  expect((await open('Contracts', { selector: 'h1', text: 'Large API' })).took).toBeLessThan(2500)
  const search = page.getByRole('textbox', { name: 'Search operations and schemas' })
  await search.click()
  const found = await measured(t, () => search.pressSequentially('thing299', { delay: 25 }), { selector: 'nav code, nav .mono', text: '/things0/', gone: true })
  tell('Contracts: longest stop while searching', found.still)
  expect(found.still).toBeLessThan(500)

  expect((await open('Memory', { selector: 'nav button', text: 'note-' })).took).toBeLessThan(2500)
  const note = await measured(t, () => page.getByRole('navigation', { name: 'Memory' }).getByRole('button', { name: /^note-100/ }).click(), { selector: '[data-testid="file-view"] h1', text: 'Note 100' })
  expect(tell('Memory: open a note', note.took)).toBeLessThan(1500)
  // The keyboard goes on from there, also past the rows that were drawn.
  const visited = new Set<string>()
  for (let n = 0; n < 40; n++) {
    await page.keyboard.press('ArrowDown')
    visited.add(await page.locator('nav [aria-current="page"] b').innerText())
  }
  expect(visited.size).toBe(40)
  await t.shot('plan-memory-many')
  expect((await open('Screens', { selector: 'iframe[title="Screens"]' })).took).toBeLessThan(2500)
  const start = performance.now()
  await page.frameLocator('iframe[title="Screens"]').getByText('Screen 39', { exact: true }).waitFor()
  expect(tell('Screens: 42 on the canvas', performance.now() - start)).toBeLessThan(5000)
  await page.waitForTimeout(1500)
  await t.shot('plan-screens-many')
  expect(t.errors).toEqual([])
}, 120_000)
