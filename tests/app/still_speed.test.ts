import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { connectedScript } from '../core/orchestrator/connected_agent'
import { launch } from './harness'

const said: string[] = []

/** What moves without end is paid for all day: agents work for hours while the window stands there. */
it('needs next to nothing of the processor while agents work, and draws only what changes (L10)', { timeout: 90_000 }, async () => {
  await using t = await launch({ connected: true, trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, programs: { claude: connectedScript() } })
  const { page } = t
  const tasks = page.getByRole('navigation', { name: 'Tasks' })
  const metrics = await page.context().newCDPSession(page)
  await metrics.send('Performance.enable')
  const start = async (title: string, prompt: string): Promise<void> => {
    await page.evaluate(async ([root, title, prompt]) => void (await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])), [path.join(t.home, 'shop'), title, prompt])
    await tasks.getByText(title).waitFor()
  }
  /** Percent of one core, of all processes of the app together, and how often a second the page was made anew. */
  const used = async (what: string): Promise<{ percent: number; frames: number }> => {
    // What comes with a page or a start is not meant.
    await page.waitForTimeout(3000)
    // Else a pet at rest would be measured.
    expect(await page.getByTestId('pet').getAttribute('data-mood')).toBe('running')
    const read = async () => ({
      each: await t.app.evaluate(({ app }) => app.getAppMetrics().map(({ pid, type, cpu }) => ({ pid, type, seconds: cpu.cumulativeCPUUsage ?? 0 }))),
      frames: (await metrics.send('Performance.getMetrics')).metrics.find(({ name }) => name === 'RecalcStyleCount')!.value
    })
    const before = await read()
    await page.waitForTimeout(5000)
    const after = await read()
    const was = new Map(before.each.map(({ pid, seconds }) => [pid, seconds]))
    const each = after.each.map(({ pid, type, seconds }) => ({ type, percent: ((seconds - (was.get(pid) ?? seconds)) / 5) * 100 }))
    const percent = each.reduce((sum, one) => sum + one.percent, 0)
    const frames = (after.frames - before.frames) / 5
    said.push(`${what}: ${percent.toFixed(1)} % (${each.map(({ type, percent }) => `${type} ${percent.toFixed(1)}`).join(', ')}), made anew ${frames.toFixed(1)} times a second`)
    if (process.env.COSMO_SHOTS) fs.writeFileSync(path.join(process.env.COSMO_SHOTS, 'still-speed.txt'), `${said.join('\n')}\n`)
    return { percent, frames }
  }

  // The limits leave room for a busy machine. A movement the compositor cannot do alone makes the page anew for each frame of the screen: 60 to 120 times.
  await start('Quiet', 'wait')
  for (const [what, open] of [['On the home page', () => page.getByTestId('place-home').click()], ['With its chat open', () => tasks.getByText('Quiet').click()]] as const) {
    await open()
    const { percent, frames } = await used(`${what}, one works silently`)
    expect(percent).toBeLessThan(16)
    expect(frames).toBeLessThan(30)
  }
  await start('Busy', 'talk')
  await tasks.getByText('Busy').click()
  // Two messages a second, each coming in with a movement: far more than a real one says.
  expect((await used('One talks in the open chat')).percent).toBeLessThan(45)
  expect(t.errors).toEqual([])
})
