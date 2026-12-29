import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { git, repository } from './git_tools'
import { launch, MOD, type TestApp } from './harness'

/** Windows reads folders more slowly. */
const READ_MS = process.platform === 'win32' ? 500 : 300
/** One picture of a screen that shows 60 a second; a missed one would be twice as long. Windows and Linux are less exact, more so with another test beside this one. */
const FRAME_MS = process.platform === 'darwin' ? 1000 / 60 + 0.1 : 25

/** Times here are those of the machine the tests run on; the limits leave room for a busy one, the numbers are printed. */
const said: string[] = []
const tell = (what: string, ms: number): number => {
  said.push(`${what}: ${ms.toFixed(1)} ms`)
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'code-speed.txt'), `${said.join('\n')}\n`)
  return ms
}

/** From a click in the page until what it leads to is on the screen. */
const from = ({ page }: TestApp, click: string, until: string, text = ''): Promise<number> => page.evaluate(async ([click, until, text]) => {
  const start = performance.now()
  document.querySelector<HTMLElement>(click!)!.click()
  while (![...document.querySelectorAll(until!)].some((element) => element.textContent!.includes(text!))) await new Promise(requestAnimationFrame)
  await new Promise(requestAnimationFrame)
  return performance.now() - start
}, [click, until, text])

/** What each pressed key costs the window: handling it and drawing the frame after it, without the wait for the screen in between. */
async function typing({ page }: TestApp, keys: string): Promise<{ usual: number; worst: number }> {
  await page.evaluate(() => {
    const seen = window as unknown as { times: number[]; watched?: boolean }
    seen.times = []
    if (seen.watched) return
    seen.watched = true
    const afterwards = (then: () => void): void => {
      const channel = new MessageChannel()
      channel.port1.onmessage = then
      channel.port2.postMessage(null)
    }
    let start = 0
    let handled = 0
    const handle = (): void => afterwards(() => (handled = performance.now()))
    document.addEventListener('keydown', () => {
      start = performance.now()
      handle()
      requestAnimationFrame(() => {
        const frame = performance.now()
        afterwards(() => seen.times.push(handled - start + performance.now() - frame))
      })
    }, { capture: true })
    document.addEventListener('input', handle, { capture: true })
  })
  for (const key of keys) await page.keyboard.press(key === ' ' ? 'Space' : key, { delay: 20 })
  await expect.poll(() => page.evaluate(() => (window as unknown as { times: number[] }).times.length)).toBeGreaterThanOrEqual(keys.length)
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times.toSorted((a, b) => a - b))
  return { usual: times[Math.floor(times.length / 2)]!, worst: times[Math.floor(times.length * 0.95)]! }
}

/** The longest the window was held up while `work` ran. */
async function longest({ page }: TestApp, work: () => Promise<unknown>): Promise<number> {
  await page.evaluate(() => {
    const seen = window as unknown as { gaps: number[]; on: boolean }
    seen.gaps = []
    seen.on = true
    let last = performance.now()
    const tick = (): void => {
      const now = performance.now()
      seen.gaps.push(now - last)
      last = now
      if (seen.on) setTimeout(tick)
    }
    setTimeout(tick)
  })
  await work()
  return page.evaluate(() => {
    const seen = window as unknown as { gaps: number[]; on: boolean }
    seen.on = false
    return Math.max(...seen.gaps)
  })
}

const LINE = 'export const total = (items: readonly Item[]): number => items.reduce((sum, { price, count }) => sum + price * count, 0)\n'
const text = (bytes: number): string => Array.from({ length: Math.floor(bytes / (LINE.length + 10)) }, (_, i) => `/* ${String(i).padStart(5)}*/${LINE}`).join('')

it('opens a file of 5 MB at once and types in it without a stop (S1, S5)', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'big.ts': text(5 << 20), 'small.ts': LINE, 'read.md': '# First of its kind\n', 'one.csv': 'a,b\n1,2\n', 'huge.ts': text(20 << 20), 'long.json': `{"list":[${Array.from({ length: 60_000 }, (_, i) => `{"id":${i}}`).join(',')}]}` } } })
  const { page } = t
  await page.getByRole('navigation').getByRole('button', { name: 'Code' }).first().evaluate((button) => button.setAttribute('data-code', ''))
  tell('the page with a tree of 3 files', await from(t, '[data-code]', '[data-testid="file-row"]', 'big.ts'))
  tell('the first small file (with the editor itself)', await from(t, '[data-path="small.ts"]', '.cm-content', 'reduce'))
  const opened = tell('a file of 5 MB', await from(t, '[data-path="big.ts"]', '.cm-content', '/*     0*/'))
  await page.getByTestId('code-editor').locator('.cm-content').click()
  const near = await typing(t, 'const a = 1 + 2 + 3 + 4 + 5')
  tell('a key at the start of 5 MB', near.usual)
  tell('  95 of 100 keys', near.worst)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  const end = await typing(t, 'const b = 1 + 2 + 3 + 4 + 5')
  tell('a key at its end', end.usual)
  tell('  95 of 100 keys', end.worst)
  // While it is saved (all 5 MB of it) the window goes on.
  const held = await longest(t, () => expect.poll(() => fs.readFileSync(path.join(t.home, 'shop/big.ts'), 'utf8').includes('const b = 1 + 2 + 3 + 4 + 5'), { timeout: 8000 }).toBe(true))
  tell('the longest stop while it is saved', held)
  tell('one line of 700 KB', await from(t, '[data-path="long.json"]', '.cm-content', '"id":1'))
  await page.getByTestId('code-editor').locator('.cm-content').click()
  const long = await typing(t, '1234567890')
  tell('a key in that line', long.usual)
  tell('the first Markdown file', await from(t, '[data-path="read.md"]', '[data-testid="file-view"] h1', 'First of its kind'))
  tell('the first table', await from(t, '[data-path="one.csv"]', '[data-testid="file-view"] [role="grid"]', '2'))
  const huge = tell('a file of 20 MB, its first 2 MB to read', await from(t, '[data-path="huge.ts"]', '.cm-content', '/*     0*/'))
  expect(huge).toBeLessThan(300)
  expect(opened).toBeLessThan(300)
  expect(near.usual).toBeLessThan(FRAME_MS)
  expect(end.usual).toBeLessThan(FRAME_MS)
  expect(t.errors).toEqual([])
})

it('has 50,000 files in the tree at once, and finds one by its name while typing (S1, S5)', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, prepare: (home) => {
    const dir = path.join(home, 'shop')
    fs.mkdirSync(path.join(dir, 'flat'))
    for (let i = 0; i < 25_000; i++) fs.writeFileSync(path.join(dir, `flat/file_${String(i).padStart(5, '0')}.ts`), '')
    for (let i = 0; i < 250; i++) {
      fs.mkdirSync(path.join(dir, `deep/part_${i}`), { recursive: true })
      for (let j = 0; j < 100; j++) fs.writeFileSync(path.join(dir, `deep/part_${i}/module_${j}.ts`), '')
    }
    repository(dir)
    fs.writeFileSync(path.join(dir, 'flat/file_00003.ts'), 'changed\n')
    git(dir, 'status', '--short')
  } })
  const { page } = t
  await page.getByRole('navigation').getByRole('button', { name: 'Code' }).first().evaluate((button) => button.setAttribute('data-code', ''))
  const tree = tell('the tree of 50,000 files', await from(t, '[data-code]', '[data-testid="file-row"]', 'flat'))
  const folder = tell('a folder with 25,000 files', await from(t, '[data-path="flat"]', '[data-testid="file-row"]', 'file_00003.ts'))
  await expect.poll(() => page.locator('[data-path="flat/file_00003.ts"]').getAttribute('data-letter'), { timeout: 8000 }).toBe('M')
  await page.getByTestId('file-tree').focus()
  const step = await typing(t, 'fff')
  tell('a key in that tree', step.usual)
  tell('the longest stop when something is made in it', await longest(t, async () => {
    fs.writeFileSync(path.join(t.home, 'shop/flat/file_00000_new.ts'), '')
    await page.locator('[data-path="flat/file_00000_new.ts"]').waitFor({ state: 'attached' })
  }))

  await page.keyboard.press(`${MOD}+p`)
  await expect.poll(() => page.getByTestId('quick-open-row').count(), { timeout: 15_000 }).toBeGreaterThan(5)
  const started = performance.now()
  await page.keyboard.type('part_249/module_99')
  await page.locator('[data-testid="quick-open-row"][data-tip="deep/part_249/module_99.ts"]').waitFor()
  tell('Quick Open: 18 letters until the file is there', performance.now() - started)
  expect(tree).toBeLessThan(READ_MS)
  expect(folder).toBeLessThan(READ_MS)
  expect(step.usual).toBeLessThan(FRAME_MS)
  expect(t.errors).toEqual([])
// Windows takes minutes to make so many.
}, 240_000)
