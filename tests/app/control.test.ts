import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch } from './harness'

const run = promisify(execFile)
const AGENT = claude(`heard(async (text) => {
  await wait(200)
  const answer = text.includes('port') ? 'It is 8080.' : 'Hello.'
  say(answer)
  process.stdout.write(answer + '\\r\\n> ')
  await endTurn()
})`)

it.skipIf(process.platform === 'win32')('answers the cosmo command: what is open, terminals, agents, files, notices and the window', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const a = 1\nexport const b = 2\n' } }, programs: { claude: AGENT } })
  const { page } = t
  const root = path.join(t.home, 'shop')
  /** The command as a user has it in a terminal; it finds the app by itself. */
  const cosmo = async (...args: string[]): Promise<string> =>
    (await run(path.join(t.home, 'config/bin/cosmo'), args, { cwd: root, env: { PATH: '/usr/bin:/bin', HOME: t.home, COSMO_HOME_DIR: t.home, COSMO_CONFIG_DIR: path.join(t.home, 'config'), COSMO_KEYCHAIN: 'memory' } })).stdout.trim()
  const ask = async (...args: string[]) => JSON.parse(await cosmo(...args)).result

  expect(await ask('app', 'status')).toMatchObject({ place: 'home', workspace: { root }, agents: {} })
  expect(await ask('workspace', 'list')).toMatchObject({ workspaces: [{ root }] })

  // A terminal: made, typed into, waited for, seen in the window.
  const made = await ask('tab', 'create', '--name', 'server', '--focus')
  const terminal = made.terminal.handle as string
  await page.getByRole('main').getByText('server').first().waitFor()
  await cosmo('pane', 'run', terminal, 'echo "ready on $((8000 + 80))"')
  expect(await ask('pane', 'wait-output', terminal, '--match', 'ready on 8080', '--timeout', '10000')).toMatchObject({ line: 'ready on 8080' })

  // An agent beside it, asked something, waited for.
  await cosmo('agent', 'start', 'helper', '--kind', 'claude', '--prompt', 'Say hello')
  await page.getByRole('navigation').getByText('helper').waitFor()
  await cosmo('agent', 'prompt', 'helper', 'Which port?', '--wait')
  expect((await ask('app', 'do', 'agent.read', '--agent', 'helper')).text).toContain('It is 8080.')

  await cosmo('app', 'do', 'file.open', '--path', 'src/cart.ts', '--line', '2')
  await page.getByRole('main').getByText('export const b = 2').first().waitFor()
  await cosmo('notification', 'show', 'Deployed', '--body', 'Version 12 is live')
  await page.getByText('Version 12 is live').waitFor()
  await cosmo('window', 'title', 'Release')
  await expect.poll(() => t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle())).toBe('Release')
  const picture = path.join(t.home, 'window.png')
  expect(await cosmo('app', 'shot', picture)).toBe(picture)
  expect(fs.readFileSync(picture).subarray(1, 4).toString()).toBe('PNG')
  // What is not there is an error a script can read.
  await expect(cosmo('pane', 'read', 'ws9.term9')).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('"code"') })
  await t.shot('command-line')
  expect(t.errors).toEqual([])
})
