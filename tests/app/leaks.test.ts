import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { launch, MOD } from './harness'

// Lesson S4: what is opened and closed all day leaves nothing behind.

const OPENS: Record<string, string> = {
  palette: `${MOD}+k`, settings: `${MOD}+,`, launcher: `${MOD}+n`, quickOpen: `${MOD}+p`, inbox: `${MOD}+i`, keymap: `${MOD}+/`, worktree: `${MOD}+Shift+n`
}

async function held(page: Page): Promise<{ nodes: number; listeners: number; megabytes: number }> {
  // What was closed last is still on its way out.
  await expect.poll(() => page.locator('[data-leaving]').count()).toBe(0)
  const devtools = await page.context().newCDPSession(page)
  // Twice: what the first one lets go may hold more.
  for (let i = 0; i < 2; i++) await devtools.send('HeapProfiler.collectGarbage')
  await devtools.send('Performance.enable')
  const { metrics } = await devtools.send('Performance.getMetrics')
  await devtools.detach()
  const of = (name: string): number => metrics.find((metric) => metric.name === name)!.value
  return { nodes: of('Nodes'), listeners: of('JSEventListeners'), megabytes: of('JSHeapUsedSize') / 1e6 }
}

/** Does `round` often, and compares what is held before and after. What is loaded and kept once is no leak. */
async function leaksNothing(page: Page, rounds: number, round: () => Promise<void>): Promise<void> {
  for (let i = 0; i < 5; i++) await round()
  const before = await held(page)
  for (let i = 0; i < rounds; i++) await round()
  const after = await held(page)
  const more = `before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`
  expect(after.nodes - before.nodes, more).toBeLessThan(500)
  expect(after.listeners - before.listeners, more).toBeLessThan(100)
  expect(after.megabytes - before.megabytes, more).toBeLessThan(6)
}

const start = () => launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } } })

it('holds no more after a thousand dialogs', async () => {
  await using t = await start()
  const { page } = t
  const dialog = page.getByRole('dialog').first()
  await leaksNothing(page, 143, async () => {
    for (const [name, keys] of Object.entries(OPENS)) {
      await page.keyboard.press(keys)
      await dialog.waitFor().catch(() => { throw new Error(`${name} did not open`) })
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'detached' }).catch(() => { throw new Error(`${name} did not close`) })
    }
  })
  expect(t.errors).toEqual([])
}, 120_000)

it('holds no more after a thousand pages and menus', async () => {
  await using t = await start()
  const { page } = t
  const places = page.getByRole('navigation', { name: 'Pages' })
  const menu = page.getByRole('menu')
  await leaksNothing(page, 167, async () => {
    for (const name of ['Diagrams & Screens', 'Code', 'Git', 'Terminals', 'Home']) {
      await places.getByRole('button', { name, exact: true }).click()
      await page.locator('main').waitFor()
    }
    await page.getByTestId('project').click()
    await menu.waitFor()
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached' })
  })
  expect(t.errors).toEqual([])
}, 120_000)
