import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { expect, test, vi } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'

/**
 * Computer use on the real desktop of whoever runs this, from the agent's command to another program's window: only when asked for
 * (`COSMO_REAL_DESKTOP=1`), as it takes the keyboard and the pointer for a moment. It touches a window of its own and no other.
 * On a Mac the program that runs the tests needs Accessibility; on Linux an X session.
 */
const it = test.runIf(process.env.COSMO_REAL_DESKTOP)
const electron = createRequire(import.meta.url)('electron') as string

/** Does what it is told: `order: <a cosmo command>`, and writes down what came of it. */
const AGENT = claude(`heard(async (text) => {
  const [, command] = /^order: (.+)$/m.exec(text) ?? []
  if (command) {
    const { code, out, err } = await ran(command.split(' '))
    const answer = { ok: !code, text: code ? err : out }
    fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'said.txt'), JSON.stringify(answer) + '\\n')
  }
  say('Ready.')
  await endTurn()
})`)

const PAGE = `<!doctype html><meta charset="utf-8"><title>Cosmo Deneme</title><button onclick="this.textContent='Pressed'">Press me</button> <label>Name <input></label>`
/** One button and one field; it says over HTTP what became of them. */
const WINDOW = `const { app, BrowserWindow } = require('electron')
app.setPath('userData', process.argv[2])
app.commandLine.appendSwitch('force-renderer-accessibility', 'complete')
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 520, height: 320, title: 'Cosmo Deneme' })
  window.on('page-title-updated', (event) => event.preventDefault())
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(${JSON.stringify(PAGE)}))
  const server = require('http').createServer(async (_, answer) => answer.end(JSON.stringify(await window.webContents.executeJavaScript('[document.querySelector("button").textContent, document.querySelector("input").value]'))))
  server.listen(0, '127.0.0.1', () => console.log('port ' + server.address().port + '.'))
})`

interface Said { ok: boolean; text: string }
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 20_000, interval: 100 })

it('an agent works in a window of another program, and the key stops it', async () => {
  vi.stubEnv('COSMO_TEST_DESKTOP', process.platform)
  await using t: TestApp = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT } })
  const { page, app, home } = t
  fs.writeFileSync(path.join(home, 'window.cjs'), WINDOW)
  let [other, out]: [ReturnType<typeof spawn> | null, string] = [null, '']
  try {
    const inIt = async (): Promise<string[]> => (await (await fetch(`http://127.0.0.1:${/port (\d+)\./.exec(out)![1]}/`)).json()) as string[]
    const said = (): Said[] => (fs.existsSync(path.join(home, 'said.txt')) ? fs.readFileSync(path.join(home, 'said.txt'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Said) : [])
    const order = async (command: string): Promise<Said> => {
      const before = said().length
      const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
      await box.fill(`order: computer ${command}`)
      await box.press('Enter')
      return until(() => said()[before] ?? Promise.reject(new Error(`no answer to ${command}`)))
    }
    const signs = (): Promise<boolean[]> => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((one) => one.webContents.getURL().includes('view=sign')).map((one) => one.isVisible()))

    await page.evaluate(async (root) => void (await window.cosmo.call('sessions.start', [root, { title: 'Copy the list', prompt: 'Wait for me.', placement: 'main' }])), path.join(home, 'shop'))
    await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Copy the list/ }).click()
    await page.getByText('Ready.').waitFor({ timeout: 20_000 })
    expect(await order('list-apps')).toMatchObject({ ok: false, text: expect.stringContaining('has not allowed') })

    await page.keyboard.press(`${MOD}+k`)
    await page.getByRole('combobox').fill('>Use of other apps')
    await page.keyboard.press('Enter')
    await page.getByRole('switch', { name: 'Allow this agent to use other apps' }).click()
    await page.keyboard.press('Escape')

    // On Linux a program like this one tells what is in it only when Cosmo asked the desktop for that before it started.
    expect(await order('list-apps')).toMatchObject({ ok: true })
    other = spawn(electron, [path.join(home, 'window.cjs'), path.join(home, 'window')], { stdio: ['ignore', 'pipe', 'ignore'] })
    other.stdout!.on('data', (data: Buffer) => (out += data.toString()))
    await until(() => expect(out).toContain('port '))
    const target = `--app pid:${other.pid}`

    const seen = await until(async () => {
      const state = await order(`get-app-state ${target}`)
      if (!state.text.includes('Press me')) throw new Error(state.text)
      return state.text
    })
    expect(seen).toMatch(/Screenshot: .+\.png/)
    fs.copyFileSync(/Screenshot: (.+\.png)/.exec(seen)![1]!, path.join(process.env.COSMO_SHOTS ?? home, 'computer-real-window.png'))
    await t.shot('computer-real')
    expect(await signs()).toEqual([true])

    expect(await order(`click ${target} --element-index ${/(\d+) button Press me/.exec(seen)![1]}`)).toMatchObject({ ok: true })
    await until(async () => expect((await inIt())[0]).toBe('Pressed'))
    // The user's own way out, with the real key: it stops the one who presses it, too.
    await order(`press-key ${target} --key Ctrl+Alt+Escape --restore-window`)
    await until(async () => expect(await signs()).toEqual([]))
    expect(await order('list-apps')).toMatchObject({ ok: false, text: expect.stringContaining('has not allowed') })
    expect(t.errors).toEqual([])
  } finally {
    other?.kill()
    vi.unstubAllEnvs()
  }
})
