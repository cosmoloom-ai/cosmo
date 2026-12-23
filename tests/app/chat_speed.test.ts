import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch } from './harness'

/** The numbers are printed; the limits leave room for a busy machine. */
const said: string[] = []
const tell = (what: string, ms: number): number => {
  said.push(`${what}: ${ms.toFixed(1)} ms`)
  if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'chat-speed.txt'), `${said.join('\n')}\n`)
  return ms
}

/** 200 turns of ten entries each, with code, lists and tool output; then, for each `More`, forty short ones one after the other. */
const LONG = claude(`
  const code = '\\n\\n\`\`\`ts\\n' + Array.from({ length: 12 }, (_, i) => 'export const value' + i + ' = compute(' + i + ')').join('\\n') + '\\n\`\`\`\\n\\n- one [src/a.ts](src/a.ts)\\n- **two**\\n'
  heard(async (text) => {
    if (text === 'More') {
      for (let i = 0; i < 40; i++) { used('Read', { file_path: 'src/' + i + '.ts' }, 'ok'); say('Step ' + i + ' is done.'); await wait(25) }
      say('Now all of it is done.')
      return void await endTurn()
    }
    for (let turn = 0; turn < 200; turn++) {
      if (turn > 0) record('user', 'Question ' + turn)
      for (let i = 0; i < 7; i++) used('Bash', { command: 'npm test -- part' + i }, 'line\\n'.repeat(40))
      say('Looking at part ' + turn + '.')
      say('Answer ' + turn + ' with some words around it that make a line or two, as answers have.' + code)
    }
    await endTurn()
  })`)

it('stays quick with two thousand entries', { timeout: 90_000 }, async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: LONG } })
  const { page } = t
  await page.evaluate(async (root) => void (await window.cosmo.call('sessions.start', [root, { title: 'Long talk', prompt: 'Go', placement: 'main' }])), path.join(t.home, 'shop'))
  const tasks = page.getByRole('navigation', { name: 'Tasks' })
  await tasks.getByText('Finished').waitFor({ timeout: 40_000 })
  const home = page.getByRole('button', { name: 'Home', exact: true })

  for (const time of ['the first time', 'again']) {
    await home.click()
    await page.waitForTimeout(300)
    tell(`Opened, ${time}`, await page.evaluate(async () => {
      const start = performance.now()
      ;[...document.querySelectorAll<HTMLElement>('nav button')].find((button) => button.textContent!.includes('Long talk'))!.click()
      while (!document.querySelector('[role=log]')?.textContent!.includes('Answer 199')) await new Promise(requestAnimationFrame)
      await new Promise(requestAnimationFrame)
      return performance.now() - start
    }))
  }
  expect(await page.evaluate(() => document.querySelectorAll('[role=log] *').length), 'only what is near is drawn').toBeLessThan(3000)

  /** The longest and the usual frame while `act` runs. */
  const frames = async (what: string, act: () => Promise<unknown>): Promise<number> => {
    await page.evaluate(() => {
      const kept = window as unknown as { frames: number[]; stop: boolean }
      kept.frames = []
      kept.stop = false
      let last = performance.now()
      const next = (now: number): void => {
        kept.frames.push(now - last)
        last = now
        if (!kept.stop) requestAnimationFrame(next)
      }
      requestAnimationFrame(next)
    })
    await act()
    const all = await page.evaluate(() => {
      const kept = window as unknown as { frames: number[]; stop: boolean }
      kept.stop = true
      return kept.frames.slice(1).sort((a, b) => a - b)
    })
    tell(`${what}, usual frame`, all[Math.floor(all.length / 2)]!)
    tell(`${what}, 95 of 100 within`, all[Math.floor(all.length * 0.95)]!)
    return tell(`${what}, longest frame`, all.at(-1)!)
  }
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  expect(await frames('Scrolling to the start', () => page.evaluate(async () => {
    const log = document.querySelector('[role=log]')!
    while (log.scrollTop > 0) {
      log.scrollTop -= 1500
      await new Promise(requestAnimationFrame)
    }
  }))).toBeLessThan(250)
  await box.click()
  expect(await frames('Typing', () => page.keyboard.type('A sentence of some length, typed at once.', { delay: 12 }))).toBeLessThan(200)
  await box.fill('More')
  expect(await frames('While it works', async () => {
    await box.press('Enter')
    await page.getByRole('log').getByText('Now all of it is done.').waitFor({ timeout: 20_000 })
  })).toBeLessThan(250)
  expect(t.errors).toEqual([])
})
