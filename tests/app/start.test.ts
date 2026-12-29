import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, shownFolder } from './harness'
import { CODEX } from './stand_ins'

const STATUS = (signedIn: boolean): string => claude(`
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: ${signedIn}, authMethod: 'claude.ai', email: 'ada@example.com' })); process.exit() }
heard(async () => { say('Done.'); await endTurn() })`)

it('welcomes at the first start: the agents, what they may do, the first project', async () => {
  await using t = await launch({
    prefs: { onboarding: 'pending' }, programs: { claude: STATUS(true), codex: CODEX },
    prepare: (home) => {
      for (const dir of ['code/api', '.claude/projects/api']) fs.mkdirSync(path.join(home, dir), { recursive: true })
      fs.writeFileSync(path.join(home, '.claude/projects/api/s.jsonl'), `${JSON.stringify({ type: 'user', cwd: path.join(home, 'code/api'), message: { role: 'user', content: 'Do it' } })}\n`)
    }
  })
  const { page, home, app } = t
  const tour = page.getByRole('dialog', { name: 'Welcome to Cosmo' })
  await tour.getByText('Starts new tasks', { exact: true }).waitFor()
  await tour.getByText(/ada@example\.com/).first().waitFor()
  await t.shot('onboarding-agents')
  await t.shotOther('onboarding-agents')
  // Shortcuts open nothing under it.
  await page.keyboard.press(`${MOD}+k`)
  expect(await page.getByTestId('palette-search').count()).toBe(0)
  await tour.getByRole('radio', { name: 'Codex' }).click()
  await expect.poll(() => tour.getByRole('radio', { name: 'Codex' }).getAttribute('aria-checked')).toBe('true')

  const place = (): Promise<{ x: number; y: number } | null> => tour.getByRole('button', { name: 'Continue' }).boundingBox()
  const first = await place()
  await tour.getByRole('button', { name: 'Continue' }).click()
  await tour.getByRole('radio', { name: /Plans only/ }).click()
  expect(await place()).toEqual(first)
  await t.shot('onboarding-asking')
  await t.shotOther('onboarding-asking')
  await page.keyboard.press('Tab')
  await tour.getByRole('button', { name: 'Continue' }).click()
  await tour.getByTestId('onboarding-folder').waitFor()
  await tour.getByRole('button', { name: shownFolder(t, 'code/api') }).waitFor()
  await t.shot('onboarding-project')
  await t.shotOther('onboarding-project')

  const shop = path.join(home, 'shop')
  fs.mkdirSync(shop)
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [folder] })) as unknown as typeof dialog.showOpenDialog
  }, shop)
  await tour.getByTestId('onboarding-folder').click()
  await tour.waitFor({ state: 'detached' })
  await page.getByTestId('project').getByText('shop').waitFor()
  const saved = JSON.parse(fs.readFileSync(path.join(home, 'config/app.json'), 'utf8')) as Record<string, unknown>
  expect(saved).toMatchObject({ onboarding: 'done', access: 'plan' })
  expect(t.errors).toEqual([])
})

it('says so when no agent is there, and can be left and seen again', async () => {
  await using t = await launch({ prefs: { onboarding: 'pending' } })
  const { page } = t
  const tour = page.getByRole('dialog', { name: 'Welcome to Cosmo' })
  await tour.getByText('No agent is here yet. Install one to begin.').waitFor()
  await t.shot('onboarding-none')
  await page.keyboard.press('Escape')
  await tour.waitFor({ state: 'detached' })
  await page.getByText('You can see this again in Settings → General').waitFor()
  await page.getByTestId('open-folder').waitFor()
  expect(t.errors).toEqual([])
})

it('loads a page that crashed again, and offers its report', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true })
  const { page, app, home } = t
  await page.getByTestId('project').waitFor()
  await app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0]!.webContents.loadURL('chrome://crash').catch(() => {}))
  const file = path.join(home, 'config/crash-report.txt')
  await expect.poll(() => fs.existsSync(file), { timeout: 10_000 }).toBe(true)
  expect(fs.readFileSync(file, 'utf8')).toContain('what: window')
  // Playwright gives a page up once it crashed: the window is asked itself.
  const shown = (): Promise<string> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript('document.querySelector("[data-testid=crash]")?.closest("dialog").innerText ?? ""') as Promise<string>)
  await expect.poll(shown, { timeout: 10_000 }).toContain('The window had to be loaded again')
})

it('shows what the last crash was', async () => {
  const long = `/Users/ada/${'a-very-long-folder-name/'.repeat(14)}cart.ts`
  await using t = await launch({
    projects: { shop: {} }, trusted: true,
    prepare: (home) => fs.writeFileSync(path.join(home, 'config/crash-report.txt'), `Cosmo crash report\n\nversion: 1.0.0\nwhat: app\nreason: Cannot read ${long}\n\nlog (last 1 lines):\nline\n`)
  })
  const { page, home } = t
  const offer = page.getByRole('dialog', { name: 'Cosmo closed unexpectedly' })
  await offer.waitFor()
  await t.shot('crash')
  await t.shotOther('crash')
  await offer.getByRole('button', { name: 'Copy report' }).click()
  await page.getByText('Crash report copied.').waitFor()
  expect(await t.copied()).toContain('Cosmo crash report')
  await page.keyboard.press('Escape')
  await offer.waitFor({ state: 'detached' })
  await expect.poll(() => fs.readdirSync(path.join(home, 'config')).filter((name) => name.startsWith('crash-report'))).toEqual([expect.stringMatching(/^crash-report-\d+\.txt$/)])
  expect(t.errors).toEqual([])
})

it('has a pet, which can be sent away', async () => {
  await using t = await launch({ projects: { shop: {} }, trusted: true, programs: { claude: STATUS(true) } })
  const { page } = t
  const pet = page.getByTestId('pet')
  await pet.waitFor()
  expect(await pet.getAttribute('data-mood')).toBe('idle')
  await t.shot('pet')
  // With nothing to do everything on the page comes to rest, the pet too: what moves without end costs power.
  await page.evaluate(() => { for (const one of document.getAnimations()) if (one.effect!.getComputedTiming().endTime !== Infinity) one.finish() })
  expect(await page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === 'running').length)).toBe(0)
  await t.shot('pet-asleep')
  await pet.hover()
  await page.waitForTimeout(250)
  await t.shot('pet-hover')
  await pet.click()
  await page.getByTestId('palette-search').waitFor()
  expect(await pet.getAttribute('data-covered')).toBe('true')
  await page.keyboard.press('Escape')
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('pet-hat').waitFor()
  await t.shot('pet-hat')
  await page.evaluate(() => window.cosmo.call('app.setPrefs', [{ pet: false }]))
  await pet.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

// Playwright also works in a window that nobody sees.
const isOnScreen = async (args: string[] = []): Promise<void> => {
  await using t = await launch({ args })
  await expect.poll(() => t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((window) => window.isVisible()))).toEqual([true])
}
it('the window is on screen (U13)', () => isOnScreen())
it.runIf(process.env.WAYLAND_DISPLAY)('the window is on screen on Wayland (U13)', () => isOnScreen(['--ozone-platform=wayland']))
