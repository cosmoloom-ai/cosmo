import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { repository } from './repository'

/** The numbers are printed; the limits leave room for a busy machine. */
const said: string[] = []
const tell = (what: string, ms: number): number => {
  said.push(`${what}: ${ms.toFixed(1)} ms`)
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'start-speed.txt'), `${said.join('\n')}\n`)
  return ms
}

/** From a key in the page until what it leads to is drawn. */
const until = ({ page }: TestApp, key: string, shift: boolean, selector: string): Promise<number> => page.evaluate(async ([key, shift, selector, mac]) => {
  const start = performance.now()
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: key as string, code: `Key${(key as string).toUpperCase()}`, metaKey: mac as boolean, ctrlKey: !mac, shiftKey: shift as boolean, bubbles: true, cancelable: true }))
  while (!document.querySelector(selector as string)) await new Promise(requestAnimationFrame)
  // The frame that shows it is over when the next one begins.
  await new Promise(requestAnimationFrame)
  return performance.now() - start
}, [key, shift, selector, MOD === 'Meta'])

const TREES = 40
const FOLDERS = 50

it('opens at once and finds as fast as one types, in a big project', { timeout: 240_000 }, async () => {
  const files = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`src/part${i % FOLDERS}/module_${i}.ts`, 'export {}\n']))
  await using t = await launch({
    trusted: true, projects: { shop: { ...files, '.gitignore': '.cosmo/\n' } }, programs: { claude: claude('heard(async () => endTurn())') }, prepare: (home) => {
      const shop = path.join(home, 'shop')
      repository(shop, ...Array.from({ length: 300 }, (_, i) => `feature/idea-${i}`))
      for (let i = 0; i < TREES; i++) execFileSync('git', ['worktree', 'add', '-q', '--no-checkout', '-b', `tree-${i}`, path.join(home, 'trees', `tree-${i}`)], { cwd: shop })
    }
  })
  const { page } = t
  await page.getByRole('heading', { name: 'All quiet' }).waitFor()
  // What is loaded when the window has nothing to do is there by then.
  await page.waitForTimeout(3000)
  for (const time of ['the first time', 'again']) {
    expect(tell(`New task, ${time}`, await until(t, 'n', false, '[data-testid=launcher]'))).toBeLessThan(150)
    await page.keyboard.press('Escape')
    await page.getByTestId('launcher').waitFor({ state: 'detached' })
    expect(tell(`Palette, ${time}`, await until(t, 'k', false, '[data-testid=palette-search]'))).toBeLessThan(150)
    await page.keyboard.press('Escape')
    await page.getByTestId('palette-search').waitFor({ state: 'detached' })
  }

  // Opened again and again they leave nothing behind.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const kept = async (): Promise<{ nodes: number; listeners: number; heap: number }> => {
    // What was closed last is still on its way out.
    await expect.poll(() => page.locator('[data-leaving]').count()).toBe(0)
    await cdp.send('HeapProfiler.collectGarbage')
    const { metrics } = await cdp.send('Performance.getMetrics')
    const of = (name: string): number => metrics.find((metric) => metric.name === name)!.value
    return { nodes: of('Nodes'), listeners: of('JSEventListeners'), heap: of('JSHeapUsedSize') / 1e6 }
  }
  const cycle = async (times: number): Promise<void> => {
    for (let n = 0; n < times; n++) {
      for (const [key, shift, selector] of [['n', false, '[data-testid=launcher]'], ['k', false, '[data-testid=palette-search]'], ['n', true, '[data-testid=tree-name]']] as const) {
        await until(t, key, shift, selector)
        await page.keyboard.press('Escape')
        await page.locator(selector).waitFor({ state: 'detached' })
      }
    }
  }
  await cycle(20)
  const before = await kept()
  await cycle(100)
  // The one closed last may still be in memory for a moment; what stays there never goes.
  const after = await vi.waitFor(async () => {
    const now = await kept()
    expect(now.nodes).toBeLessThan(before.nodes + 500)
    return now
  }, { timeout: 10_000, interval: 500 })
  said.push(`300 openings: ${before.nodes} → ${after.nodes} nodes, ${before.listeners} → ${after.listeners} listeners, ${before.heap.toFixed(1)} → ${after.heap.toFixed(1)} MB`)
  tell('Palette, after them', await until(t, 'k', false, '[data-testid=palette-search]'))
  expect(after.listeners).toBeLessThan(before.listeners + 100)

  await page.keyboard.type('mod')
  await page.getByRole('option', { name: /module_/ }).first().waitFor({ timeout: 20_000 })
  await page.keyboard.press(`${MOD}+a`)
  /** What each letter costs the window: its handling and the frame after it. */
  const times = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('[data-testid=palette-search]')!
    const write = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const times: number[] = []
    const word = 'module 42 part'
    for (let n = 1; n <= word.length; n++) {
      const start = performance.now()
      write.call(input, word.slice(0, n))
      input.dispatchEvent(new Event('input', { bubbles: true }))
      // React draws after the event; reading a size has the page laid out.
      await Promise.resolve()
      await new Promise((done) => queueMicrotask(() => done(null)))
      void document.body.offsetHeight
      times.push(performance.now() - start)
      if (input.value !== word.slice(0, n)) throw new Error(`it shows ${input.value}`)
      await new Promise((done) => setTimeout(done, 60))
    }
    return times.toSorted((a, b) => a - b)
  })
  expect(tell('A letter in the palette, usually', times[Math.floor(times.length / 2)]!)).toBeLessThan(50)
  tell('A letter in the palette, at worst', times.at(-1)!)
  await page.getByRole('option', { name: /module_/ }).first().waitFor()
  await page.keyboard.press('Escape')

  expect(tell('Worktrees window', await until(t, 'n', true, '[data-testid=tree-name]'))).toBeLessThan(150)
  await page.keyboard.press('Escape')
  await page.getByTestId('tree-name').waitFor({ state: 'detached' })
  expect(tell(`With its ${TREES} worktrees`, await until(t, 'n', true, '[data-testid=tree]'))).toBeLessThan(1500)
  await page.getByRole('dialog', { name: 'Worktrees' }).getByText(`${TREES} worktree`, { exact: false }).waitFor()
  tell('Again', await (async () => {
    await page.keyboard.press('Escape')
    await page.getByTestId('tree').first().waitFor({ state: 'detached' })
    return until(t, 'n', true, '[data-testid=tree]')
  })())
  const start = performance.now()
  await page.getByRole('dialog', { name: 'Worktrees' }).getByText('from main').waitFor({ timeout: 20_000 })
  tell('The branch it starts from, after that', performance.now() - start)
  await expect.poll(() => page.getByTestId('tree').first().getByText(/(kB|MB)/).count(), { timeout: 20_000 }).toBe(1)
  await t.shot('worktrees-many')
  expect(t.errors).toEqual([])
})
