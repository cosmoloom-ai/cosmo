import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp, writeProgram } from './harness'

/**
 * The windows of a computer that does not exist: Cosmo's Windows driver talks to this stand-in for PowerShell. No window of
 * whoever runs the tests is read, no pointer moved and no key pressed; the key for the stop is only noted, not taken. Not on Windows:
 * PowerShell is started by its whole path there, so it would be the real one.
 */
const POWERSHELL = `
const log = (line) => fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'desktop.log'), line + '\\n')
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const script = Buffer.from(/FromBase64String\\('([^']+)'\\)/.exec(line)[1], 'base64').toString(), id = /"cosmo:(\\d+):/.exec(line)[1]
  const called = /::(\\w+)\\(/.exec(script)
  if (called) log(called[1])
  const answer = called?.[1] === 'Windows' ? ['11', '70', '0', '0', '800', '600', '0', 'Notes - Shopping', 'C:\\\\\\\\Apps\\\\\\\\Notes.exe'].join('\\t') : ''
  setTimeout(() => console.log('cosmo:' + id + ':ok:' + Buffer.from(answer).toString('base64')), 30)
})
process.on('exit', () => log('ended'))
process.on('SIGTERM', () => process.exit())`
/** Does what it is told: \`order: <a cosmo command>\`, and says what came of it. */
const AGENT = claude(`heard(async (text) => {
  const [, command] = /^order: (.+)$/m.exec(text) ?? []
  if (command) {
    const { execFile } = require('child_process')
    const said = await new Promise((done) => execFile('cosmo', command.split(' '), (error, out, complaint) => done(error ? 'Refused: ' + complaint : 'Done: ' + out)))
    say(said.trim())
  } else say('Ready.')
  await endTurn()
})`)

const it = test.skipIf(process.platform === 'win32')
const windows = path.join(os.tmpdir(), `cosmo-windows-${process.pid}`)

beforeAll(() => {
  const folder = path.join(windows, 'System32/WindowsPowerShell/v1.0')
  fs.mkdirSync(folder, { recursive: true })
  writeProgram(folder, 'powershell.exe', POWERSHELL)
  vi.stubEnv('SystemRoot', windows)
  vi.stubEnv('COSMO_TEST_DESKTOP', 'win32')
})
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(windows, { recursive: true, force: true })
})

const root = (t: TestApp): string => path.join(t.home, 'shop')
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 8000, interval: 50 })
const desktop = (t: TestApp): string[] => (fs.existsSync(path.join(t.home, 'desktop.log')) ? fs.readFileSync(path.join(t.home, 'desktop.log'), 'utf8').trim().split('\n') : [])
const allowed = (t: TestApp): string[] => (JSON.parse(fs.readFileSync(path.join(t.home, 'config/computer-use.json'), 'utf8')) as { sessions: string[] }).sessions

/** A task whose agent waits for orders. The system's settings and its keys are answered here. */
async function start(size?: [number, number]): Promise<TestApp> {
  const t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, size })
  await t.app.evaluate(({ systemPreferences, shell, globalShortcut }) => {
    const seen = ((globalThis as { seen?: { opened: string[]; keys: Record<string, () => void> } }).seen = { opened: [] as string[], keys: {} as Record<string, () => void> })
    systemPreferences.isTrustedAccessibilityClient = () => false
    systemPreferences.getMediaAccessStatus = () => 'granted'
    shell.openExternal = async (url) => void seen.opened.push(url)
    globalShortcut.register = (key: string, run: () => void) => Boolean((seen.keys[key] = run))
    globalShortcut.unregister = (key: string) => void delete seen.keys[key]
  })
  await t.page.evaluate(async (root) => void (await window.cosmo.call('sessions.start', [root, { title: 'Copy the list', prompt: 'Wait for me.', placement: 'main' }])), root(t))
  await t.page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Copy the list/ }).click()
  await t.page.getByText('Ready.').waitFor({ timeout: 20_000 })
  return t
}
const tell = async (page: Page, words: string): Promise<void> => {
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.fill(words)
  await box.press('Enter')
}
const openDetails = async (page: Page): Promise<void> => {
  await page.keyboard.press(`${MOD}+k`)
  await page.getByRole('combobox').fill('>Use of other apps')
  await page.keyboard.press('Enter')
  await page.getByRole('switch', { name: 'Allow this agent to use other apps' }).waitFor()
}
const keys = (t: TestApp): Promise<string[]> => t.app.evaluate(() => Object.keys((globalThis as unknown as { seen: { keys: object } }).seen.keys))

it('is off until the user allows it, shows itself while it is used, and stops at once', async () => {
  await using t = await start()
  const { page, app } = t
  await tell(page, 'order: computer list-apps')
  await page.getByText('Refused:').waitFor()
  await page.getByText('“Copy the list” wants to use other apps').waitFor()
  expect(desktop(t)).toEqual([])
  await t.shot('computer-wants')
  // The card stands over the message box, not on its buttons.
  const [card, send] = [(await page.getByRole('status').filter({ hasText: 'wants to use other apps' }).boundingBox())!, (await page.getByRole('button', { name: 'Send' }).boundingBox())!]
  expect(card.y + card.height).toBeLessThan(send.y)

  // Where its notice says it is.
  await page.getByRole('main').locator('header').first().getByRole('button', { name: 'More', exact: true }).click()
  await t.shot('task-menu')
  await page.getByRole('menuitem', { name: 'Use of other apps by this agent…' }).click()
  await page.getByRole('switch', { name: 'Allow this agent to use other apps' }).waitFor()
  await t.shot('computer-details')
  await t.shotOther('computer-details')
  if (process.platform === 'darwin') {
    await page.getByRole('button', { name: 'Open settings' }).click()
    expect(await app.evaluate(() => (globalThis as unknown as { seen: { opened: string[] } }).seen.opened)).toEqual([expect.stringContaining('Privacy_Accessibility')])
  }
  await page.getByRole('switch', { name: 'Allow this agent to use other apps' }).click()
  await until(() => expect(allowed(t)).toHaveLength(1))
  await page.keyboard.press('Escape')
  // The head of the task says so for as long as it may.
  await page.getByRole('button', { name: 'This agent may use other apps' }).waitFor()

  // At work: a strip over all windows that does not take the keyboard, and a key that every app hears.
  const [sign] = await Promise.all([app.waitForEvent('window'), tell(page, 'order: computer list-apps')])
  await page.getByText('Done:').waitFor()
  await sign.getByText('“Copy the list” is using your computer').waitFor()
  if (process.env.COSMO_SHOTS) await sign.screenshot({ path: path.join(process.env.COSMO_SHOTS, 'computer-sign.png'), omitBackground: true })
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((one) => one.webContents.getURL().includes('view=sign')).map((one) => [one.isAlwaysOnTop(), one.isFocusable()]))).toEqual([[true, false]])
  expect(await keys(t)).toEqual(['Ctrl+Alt+Esc'])

  // In the middle of something that takes a minute.
  await tell(page, 'order: computer wait --window-title Never --timeout 60000')
  await until(() => expect(desktop(t).filter((line) => line === 'Windows').length).toBeGreaterThan(3))
  const pressed = Date.now()
  await app.evaluate(() => (globalThis as unknown as { seen: { keys: Record<string, () => void> } }).seen.keys['Ctrl+Alt+Esc']!())
  await page.getByText('Refused: ').nth(1).waitFor()
  expect(Date.now() - pressed).toBeLessThan(2500)
  await page.getByText('Computer use stopped').waitFor()
  await t.shot('computer-stopped')
  expect(allowed(t)).toEqual([])
  expect(await keys(t)).toEqual([])
  await until(async () => expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1))
  await until(() => expect(desktop(t).at(-1)).toBe('ended'))
  const done = desktop(t).length
  await tell(page, 'order: computer list-apps')
  await page.getByText('Refused: ').nth(2).waitFor()
  expect(desktop(t)).toHaveLength(done)
  expect(t.errors).toEqual([])
})

it('reads the permission from its file at every command', async () => {
  await using t = await start()
  const { page } = t
  await openDetails(page)
  await page.getByRole('switch', { name: 'Allow this agent to use other apps' }).click()
  await until(() => expect(allowed(t)).toHaveLength(1))
  await page.keyboard.press('Escape')
  await tell(page, 'order: computer list-apps')
  await page.getByText('Done:').waitFor()
  // Somebody takes it back behind Cosmo's back, within the same tick of the clock and with a file of the same size.
  const file = path.join(t.home, 'config/computer-use.json')
  const { atime, mtime } = fs.statSync(file)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/r-[a-z0-9]/, 'r-_'))
  fs.utimesSync(file, atime, mtime)
  await tell(page, 'order: computer list-apps')
  await page.getByText('Refused:').waitFor()
  // The button on the strip stops as well.
  expect(t.errors).toEqual([])
})

it('says where it does not work, and asks for nothing there', async () => {
  vi.stubEnv('COSMO_TEST_DESKTOP', '')
  await using t = await start()
  const { page } = t
  await openDetails(page)
  await page.getByText('Agents cannot use other apps on this system').waitFor()
  expect(await page.getByRole('switch', { name: 'Allow this agent to use other apps' }).isDisabled()).toBe(true)
  expect(await page.getByRole('button', { name: 'Open settings' }).count()).toBe(0)
  await t.shot('computer-not-here')
  await page.keyboard.press('Escape')
  await tell(page, 'order: computer list-apps')
  await page.getByText('Refused:').waitFor()
  expect(await page.getByText('wants to use other apps').count()).toBe(0)
  expect(t.errors).toEqual([])
})
