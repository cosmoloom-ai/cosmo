import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { soon } from './menu_kit'

// Ways into Cosmo that are not in its window: notifications of the system, and a folder opened with it. The menu bar is in tests/main/tray.

const AGENT = claude(`heard(async (text) => {
  say(await permission('npm test -- ' + text.trim()) ? 'Allowed: ' + text : 'Denied: ' + text)
  await endTurn()
})`)

const start = (t: TestApp, project: string, title: string, prompt: string): Promise<string> =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
    return result.ok as string
  }, [path.join(t.home, project), title, prompt] as const)
const heading = ({ page }: TestApp, title: string) => page.getByRole('main').getByText(title).first()

it('goes to the session a notification of the system is about, and takes an answer in it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT }, prefs: { notices: { delay_ms: 100 } } })
  const { app, page } = t
  await app.evaluate(({ BrowserWindow, Notification }) => {
    const shown: Electron.Notification[] = []
    Object.assign(globalThis, { shown })
    Notification.prototype.show = function () { shown.push(this) }
    // Somebody works in another program.
    for (const window of BrowserWindow.getAllWindows()) window.blur()
  })
  await app.evaluate(({ app: electron, BrowserWindow }) => {
    BrowserWindow.getFocusedWindow = () => null
    electron.emit('browser-window-blur')
  })
  const titles = (): Promise<string[]> => app.evaluate(() => (globalThis as never as { shown: Electron.Notification[] }).shown.map(({ title }) => title))
  const tell = (n: number, event: string, details: object = {}): Promise<boolean> =>
    app.evaluate((_, [n, event, details]) => (globalThis as never as { shown: Electron.Notification[] }).shown[n]!.emit(event as 'click', details), [n, event, details] as const)

  await start(t, 'shop', 'Cart', 'first')
  await soon(async () => (await titles()).length).toBe(1)
  await page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(t.home, 'payments'))
  await start(t, 'payments', 'Refunds', 'second')
  await soon(async () => (await titles()).length).toBe(2)
  // The settings make way for it.
  await page.getByTestId('place-code').click()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('dialog').getByText('General').first().waitFor()
  await tell(1, 'click')
  await heading(t, 'npm test -- second').waitFor()
  await tell(1, 'action', { actionIndex: 1 })
  await page.getByRole('main').getByText('Denied: second').waitFor()
  await tell(0, 'action', { actionIndex: 0 })
  await tell(0, 'click')
  await page.getByRole('main').getByText('Allowed: first').waitFor()
  // Answered already: it shows the session instead of losing the press.
  await page.getByTestId('place-code').click()
  await tell(0, 'action', { actionIndex: 0 })
  await page.getByRole('main').getByText('Allowed: first').waitFor()
  expect(t.errors).toEqual([])
})

it('opens a folder that is dropped on its icon, or given to a second start', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} } })
  const { app, page } = t
  const made = (name: string): string => {
    fs.mkdirSync(path.join(t.home, name))
    fs.writeFileSync(path.join(t.home, name, 'read me.txt'), 'x')
    return path.join(t.home, name)
  }
  const [dropped, given] = [made('dropped'), made('given')]
  await app.evaluate(({ app: electron }, file) => electron.emit('open-file', { preventDefault: () => {} }, file), path.join(dropped, 'read me.txt'))
  await page.getByRole('dialog', { name: 'Trust dropped?' }).waitFor()
  await app.evaluate(({ app: electron }, folder) => electron.emit('second-instance', {}, ['Electron', 'cosmo', folder], '/'), given)
  // The question is the user's to answer; then the next folder comes.
  await page.waitForTimeout(300)
  await page.getByRole('dialog', { name: 'Trust dropped?' }).getByRole('button', { name: 'Not now' }).click()
  await page.getByRole('dialog', { name: 'Trust given?' }).getByRole('button', { name: 'Not now' }).click()
  await page.getByText('given', { exact: true }).first().waitFor()
  await app.evaluate(({ app: electron }, folder) => electron.emit('second-instance', {}, ['Electron', 'cosmo', 'nowhere'], folder), t.home)
  await page.getByText(/nowhere is not a folder/).waitFor()
  await t.shot('second-start')
  expect(t.errors).toEqual([])
})
