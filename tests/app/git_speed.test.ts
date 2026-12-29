import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { git, repository, write } from './git_tools'
import { launch, type TestApp } from './harness'

/** Times here are those of the machine the tests run on; the limits leave room for a busy one, the numbers are printed. */
const said: string[] = []
const tell = (what: string, ms: number): number => {
  said.push(`${what}: ${ms.toFixed(1)} ms`)
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'git-speed.txt'), `${said.join('\n')}\n`)
  return ms
}

/** From a click on what says `click` until something says `until`, with the frame that shows it. */
const from = ({ page }: TestApp, click: string, until: string): Promise<number> => page.evaluate(async ([click, until]) => {
  const start = performance.now()
  document.querySelector<HTMLElement>(click!)!.click()
  while (!document.querySelector(until!)) await new Promise(requestAnimationFrame)
  await new Promise(requestAnimationFrame)
  return performance.now() - start
}, [click, until])

/** Scrolls what `list` names by `step` in each frame; how long the frames took, the slowest twentieth left out. */
const scrolling = ({ page }: TestApp, list: string, step: number, frames = 180): Promise<{ usual: number; worst: number }> => page.evaluate(async ([list, step, frames]) => {
  const inner = [...document.querySelectorAll<HTMLElement>(`${list}, ${list} *`)].find((element) => element.scrollHeight > element.clientHeight + 200 && /auto|scroll/.test(getComputedStyle(element).overflowY))!
  const times: number[] = []
  let last = performance.now()
  for (let i = 0; i < Number(frames); i++) {
    inner.scrollTop += Number(step)
    await new Promise(requestAnimationFrame)
    times.push(performance.now() - last)
    last = performance.now()
  }
  times.sort((a, b) => a - b)
  return { usual: times[Math.floor(times.length / 2)]!, worst: times[Math.floor(times.length * 0.95)]! }
}, [list, step, frames] as const)

const code = (n: number, of: string): string => Array.from({ length: n }, (_, i) => `export const ${of}${i} = compute(${i}, 'a word or two', { deep: [${i}, ${i + 1}] }) // line ${i}`).join('\n') + '\n'

it('opens long diffs at once and stays quick with many changed files', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/long.ts': code(5000, 'before'), 'src/short.ts': 'export const short = 1\n' } },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      write(dir, Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`many/${i % 40}/file${i}.ts`, `export const n = ${i}\n`])))
      repository(dir)
      write(dir, Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [`many/${i % 40}/file${i}.ts`, `export const n = ${i + 1}\n`])))
      // Half of the lines are others: 2,500 changes, 5,000 changed lines.
      write(dir, { 'src/long.ts': code(5000, 'before').split('\n').map((line, i) => (i % 2 ? line : line.replace('two', 'three'))).join('\n'), 'src/short.ts': 'export const short = 2\n' })
    }
  })
  const { page } = t
  await page.getByTestId('place-home').click()
  const files = tell('2,002 changed files, from the click on Git until they are there', await from(t, '[data-testid=place-git]', '[role=listbox][aria-label=Changes] [role=option]'))
  await t.shot('git-many')
  // Only what is in view is drawn, and it ends where the foot begins.
  expect(await page.locator('[role=listbox][aria-label=Changes] [role=option]').count()).toBeLessThan(60)
  await page.locator('[role=listbox][aria-label=Changes]').evaluate((list) => { const box = [list, ...list.querySelectorAll('*')].find((one) => one.scrollHeight > one.clientHeight + 200)!; box.scrollTop = box.scrollHeight })
  await page.getByRole('option', { name: 'src/short.ts' }).click()
  await page.getByText('short = 2').or(page.locator('[role=group][aria-label="src/short.ts"]')).first().waitFor()
  const diff = tell('a diff of 5,000 changed lines, from the click until it is drawn', await from(t, '[role=option][aria-label="src/long.ts"]', '[role=group][aria-label="src/long.ts"] [data-row] code'))
  await page.waitForTimeout(500)
  const lines = await scrolling(t, '[role=group][aria-label="src/long.ts"]', 260)
  tell('scrolling it, a frame (usual)', lines.usual)
  tell('scrolling it, a frame (slowest twentieth)', lines.worst)
  const list = await scrolling(t, '[role=listbox][aria-label=Changes]', 160)
  tell('scrolling the files, a frame (usual)', list.usual)
  tell('scrolling the files, a frame (slowest twentieth)', list.worst)
  // The first look at a repository of this size is git's, which is slower on Windows; the window must not wait for it.
  expect(files).toBeLessThan(process.platform === 'win32' ? 4000 : 2500)
  expect(diff).toBeLessThan(400)
  expect(lines.usual).toBeLessThan(18)
  expect(lines.worst).toBeLessThan(34)
  expect(list.usual).toBeLessThan(18)
  expect(t.errors).toEqual([])
})

it('shows a long history at once', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': '0\n' } },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir)
      // 5,000 commits with a side branch now and then, written in one go.
      const lines: string[] = []
      for (let i = 1; i <= 5000; i++) {
        const side = i % 25 === 0
        lines.push(`commit refs/heads/main`, `mark :${i}`, `committer Ada <ada@example.com> ${1_760_000_000 + i * 60} +0000`, `data ${`Change number ${i}`.length}`, `Change number ${i}`, `from ${i === 1 ? 'refs/heads/main^0' : `:${i - 1}`}`, ...(side && i > 30 ? [`merge :${i - 20}`] : []), `M 100644 inline a.txt`, `data ${String(i).length}`, String(i), '')
      }
      execFileSync('git', ['fast-import', '--quiet', '--force'], { cwd: dir, input: lines.join('\n') })
      git(dir, 'reset', '-q', '--hard')
    }
  })
  const { page } = t
  await page.getByTestId('place-git').click()
  await page.getByText('History', { exact: true }).waitFor()
  await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button')].find((button) => button.textContent === 'History')!.setAttribute('data-go', ''))
  const history = tell('a history of 5,000 commits, from the click until it is there', await from(t, '[data-go]', '[role=listbox][aria-label=History] [role=option]'))
  const rows = await scrolling(t, '[role=listbox][aria-label=History]', 200)
  tell('scrolling it, a frame (usual)', rows.usual)
  tell('scrolling it, a frame (slowest twentieth)', rows.worst)
  await t.shot('git-history-long')
  expect(history).toBeLessThan(1000)
  expect(rows.usual).toBeLessThan(18)
  expect(t.errors).toEqual([])
})
