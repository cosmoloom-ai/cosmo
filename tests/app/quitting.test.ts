import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { connectedScript } from '../core/orchestrator/connected_agent'
import { processAlive } from '../../src/core/pid'
import { launch, type TestApp } from './harness'

/** Works for a long time. */
const AGENT = claude(`heard(async () => { say('This takes a while.'); await wait(120_000) })`)
const ASKS = { ask_to_quit: true }

const work = async ({ page, home }: TestApp): Promise<void> => {
  const root = path.join(home, 'shop')
  await page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Move the checkout', prompt: 'Move it', placement: 'main' }]), root)
  await page.evaluate((root) => window.cosmo.call('terminals.open', [root, { folder: root }]), root)
  await page.getByRole('navigation').getByText('Move the checkout').waitFor()
  await page.getByTestId('place-terminals').click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
}
/** Like Cmd+Q, or the button of the window. */
const quit = ({ app }: TestApp, how: 'quit' | 'close' = 'quit'): Promise<void> =>
  app.evaluate(({ app, BrowserWindow }, how) => void setTimeout(() => (how === 'quit' ? app.quit() : BrowserWindow.getAllWindows()[0]!.close())), how)
const ended = ({ app }: TestApp): Promise<number> => {
  const since = performance.now()
  return new Promise((done) => app.process().once('exit', () => done(performance.now() - since)))
}
const question = ({ page }: TestApp, name = 'Quit Cosmo?') => page.getByRole('dialog', { name })

it('asks before it stops what runs, stays when told to, and ends soon', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prefs: ASKS })
  await work(t)
  await quit(t, 'close')
  await question(t).getByText('1 running agent will stop now and resume when Cosmo reopens. 1 terminal will be closed, with what runs there.').waitFor()
  await t.shot('quit')
  await question(t).getByRole('button', { name: 'Cancel' }).click()
  await question(t).waitFor({ state: 'hidden' })
  // A second wish while it asks changes nothing.
  await quit(t)
  await question(t).waitFor()
  await quit(t)
  await question(t).getByRole('checkbox', { name: 'Do not ask again' }).click()
  const gone = ended(t)
  await question(t).getByRole('button', { name: 'Stop and quit' }).click()
  expect(await gone).toBeLessThan(6000)
  expect(JSON.parse(fs.readFileSync(path.join(t.home, 'config/app.json'), 'utf8'))).toMatchObject({ ask_to_quit: false })

  // Now nobody asks.
  await using again = await launch({ projects: { shop: {} }, home: t.home, programs: { claude: AGENT } })
  await again.page.getByRole('navigation').getByText('Move the checkout').waitFor()
  const goneAgain = ended(again)
  await quit(again)
  await goneAgain
  expect(again.errors).toEqual([])
})

it('leaves what runs to the background core, or stops it, as the user says', async () => {
  const kept = { keep_running_in_background: true }
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prefs: ASKS, config: kept })
  await work(t)
  await quit(t)
  await question(t).getByText('Running now: 1 agent and 1 terminal.').waitFor()
  await t.shot('quit-go-on')
  await t.shotOther('quit-go-on')
  const gone = ended(t)
  await question(t).getByRole('button', { name: 'Quit and stop them' }).click()
  expect(await gone).toBeLessThan(6000)

  await using again = await launch({ projects: { shop: {} }, home: t.home, programs: { claude: AGENT }, config: kept })
  // Stopped by the user, not failed: the session resumes, and the terminal opens again.
  await again.page.getByRole('navigation').getByText('Move the checkout').click()
  await again.page.getByText('Reopened the session').waitFor()
  await again.page.getByTestId('place-terminals').click()
  await again.page.waitForSelector('[data-testid=terminal][data-ready]')
  // Everything ends, the background too; it asks for that as well.
  await again.page.evaluate(() => void window.cosmo.call('app.quitCompletely', []))
  await question(again, 'Quit completely?').waitFor()
  await again.shot('quit-completely')
  const goneAgain = ended(again)
  await question(again, 'Quit completely?').getByRole('button', { name: 'Stop all and quit' }).click()
  expect(await goneAgain).toBeLessThan(7000)
})

it('ends at once when nothing runs', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, prefs: ASKS })
  const gone = ended(t)
  await quit(t)
  expect(await gone).toBeLessThan(3000)
})

it.runIf(process.platform !== 'win32')('ends in order by a signal, asking nobody, and leaves no agent behind when it is killed hard', async () => {
  const script = connectedScript('deaf')
  await using t = await launch({ connected: true, trusted: true, projects: { shop: {} }, programs: { claude: script }, prefs: ASKS })
  const root = path.join(t.home, 'shop')
  /** The process of the agent, once it is in a turn. */
  const agent = async (not = 0): Promise<number> => {
    const find = (): number => {
      const file = path.join(root, 'heard.jsonl')
      const heard = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { pid?: number, language?: string, type?: string }) : []
      const at = heard.findLastIndex(({ language }) => language === 'claude')
      return heard.slice(at + 1).some(({ type }) => type === 'user') && heard[at]!.pid !== not ? heard[at]!.pid! : 0
    }
    await expect.poll(find, { timeout: 20_000 }).toBeGreaterThan(0)
    return find()
  }
  await t.page.evaluate((root) => window.cosmo.call('sessions.start', [root, { title: 'Move the checkout', prompt: 'talk', placement: 'main' }]), root)
  const first = await agent()
  const gone = ended(t)
  t.app.process().kill('SIGTERM')
  expect(await gone).toBeLessThan(6000)
  expect(t.app.process().exitCode).toBe(0)
  expect(processAlive(first)).toBe(false)

  // The session is there again, and works on when it is told to.
  await using again = await launch({ connected: true, projects: { shop: {} }, home: t.home, programs: { claude: script } })
  await again.page.getByRole('navigation').getByText('Move the checkout').click()
  const box = again.page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.fill('talk')
  await box.press('Enter')
  const second = await agent(first)
  expect(processAlive(second)).toBe(true)
  again.app.process().kill('SIGKILL')
  await expect.poll(() => processAlive(second)).toBe(false)
})
