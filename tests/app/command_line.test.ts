import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { repository } from './git_tools'
import { launch, type TestApp } from './harness'
import { soon } from './menu_kit'

// The `cosmo` command as a script outside of Cosmo has it, against the open app.

const AGENT = claude(`heard(async (text) => { await wait(200); say('Answer to ' + text); process.stdout.write('Answer to ' + text + '\\r\\n> '); await endTurn() })`)
const PROJECTS = { shop: { 'src/cart.ts': 'export const a = 1\n' }, other: { 'a.txt': 'a\n' } }
const env = ({ home }: TestApp) => ({ PATH: '/usr/bin:/bin', HOME: home, COSMO_HOME_DIR: home, COSMO_CONFIG_DIR: path.join(home, 'config') })
const program = ({ home }: TestApp): string => path.join(home, 'config/bin/cosmo')

/** What a command says: `result` of its JSON answer, its text, or its error. */
const command = (t: TestApp) => (...args: string[]): Promise<any> => new Promise((done, fail) => {
  execFile(program(t), args, { cwd: path.join(t.home, 'shop'), env: env(t), timeout: 20_000 }, (error, out, err) => {
    if (error) return fail(new Error(err || error.message))
    done(out.startsWith('{') && out.includes('"result"') ? JSON.parse(out).result : out.trim())
  })
})
const open = (more: object = {}): Promise<TestApp> => launch({ trusted: true, projects: PROJECTS, programs: { claude: AGENT }, ...more })

it.skipIf(process.platform === 'win32')('steers projects, tabs and terminals: made, placed, named, read and closed', async () => {
  await using t = await open()
  const { page } = t
  const cosmo = command(t)
  await page.getByTestId('project').waitFor()
  const events = spawn(program(t), ['events', 'subscribe', 'terminal.opened', 'tab.renamed', '--count', '3'], { cwd: path.join(t.home, 'shop'), env: env(t) })
  let heard = ''
  events.stdout.on('data', (data) => (heard += data))
  const ended = new Promise((done) => events.on('exit', done))
  await soon(() => heard).toContain('subscribed')

  expect(await cosmo('workspace', 'create', '--cwd', path.join(t.home, 'other'), '--name', 'Second', '--focus')).toMatchObject({ workspace: { handle: 'ws2', name: 'Second', active: true } })
  expect(await cosmo('workspace', 'focus', 'ws1')).toMatchObject({ active: true })
  expect(await cosmo('workspace', 'rename', 'ws1', 'My shop')).toMatchObject({ name: 'My shop' })
  await page.getByTestId('project').getByText('My shop').waitFor()
  expect(await cosmo('workspace', 'rename', 'ws1', '--clear')).toMatchObject({ name: 'shop' })
  expect(await cosmo('workspace', 'annotate', 'ws1', '--source', 'ci', '--token', 'build=ok')).toMatchObject({ notes: { tokens: { build: 'ok' } } })

  const { tab: { handle: tab }, terminal: { handle: one } } = await cosmo('tab', 'create', '--name', 'server', '--focus')
  // A name given at once would be told as the one it was opened with.
  await soon(() => heard.split('terminal.opened').length).toBe(3)
  expect(await cosmo('tab', 'rename', tab, 'The', 'server')).toMatchObject({ name: 'The server' })
  await page.getByRole('main').getByText('The server').first().waitFor()
  // Three were asked for: then it ends by itself.
  await ended
  expect(heard.trim().split('\n').slice(1).map((line) => JSON.parse(line).event)).toEqual(['terminal.opened', 'terminal.opened', 'tab.renamed'])

  // Two beside each other: where they are, who is next to whom, and how much room each has.
  const { handle: two } = await cosmo('pane', 'split', one, '--direction', 'right', '--ratio', '0.3', '--focus')
  await soon(() => page.getByTestId('terminal').count()).toBe(2)
  expect(await cosmo('pane', 'geometry', '--pane', one)).toMatchObject({ edges: { left: true, right: false }, neighbors: { right: two, left: null } })
  expect(await cosmo('pane', 'neighbor', '--pane', two, '--direction', 'left')).toMatchObject({ neighbor: one })
  expect(await cosmo('pane', 'resize', '--pane', one, '--direction', 'right', '--amount', '0.1')).toMatchObject({ changed: true, layout: { dividers: [{ ratio: 0.4 }] } })
  expect(await cosmo('layout', 'set-ratio', tab, '--divider', '0', '--ratio', '0.5').then(() => cosmo('pane', 'layout', '--pane', one))).toMatchObject({ dividers: [{ ratio: 0.5 }] })
  expect(await cosmo('pane', 'swap', one, '--with', two)).toMatchObject({ changed: true })
  expect(await cosmo('pane', 'neighbor', '--pane', two, '--direction', 'right')).toMatchObject({ neighbor: one })
  expect(await cosmo('pane', 'focus', two)).toMatchObject({ terminal: two })
  expect(await cosmo('pane', 'focus', '--pane', two, '--direction', 'right')).toMatchObject({ terminal: one })
  expect(await cosmo('pane', 'rename', two, 'logs')).toMatchObject({ name: 'logs' })

  // Typed by hand, letter by letter and key by key.
  await cosmo('pane', 'send-text', one, 'echo typed-$((40 + 2))')
  await cosmo('pane', 'send-keys', one, 'enter')
  expect(await cosmo('pane', 'wait-output', one, '--regex', '^typed-\\d+$', '--timeout', '8000')).toMatchObject({ line: 'typed-42' })
  expect(await cosmo('pane', 'read', one, '--source', 'recent', '--lines', '4')).toContain('typed-42')

  // The same arrangement once more, from a file.
  const file = path.join(t.home, 'layout.json')
  fs.writeFileSync(file, JSON.stringify(await cosmo('layout', 'export', '--tab', tab)))
  const again = await cosmo('layout', 'apply', file, '--focus')
  expect(again.tree.parts).toHaveLength(2)
  expect((await cosmo('tab', 'list')).tabs).toHaveLength(2)

  await cosmo('pane', 'close', two)
  await cosmo('tab', 'close', tab)
  expect((await cosmo('tab', 'list')).tabs.map((each: { handle: string }) => each.handle)).toEqual([again.tab])
  await cosmo('workspace', 'close', 'ws2')
  expect((await cosmo('workspace', 'list')).workspaces).toHaveLength(1)
  await expect(cosmo('pane', 'get', two)).rejects.toThrow('not_found')
  expect(t.errors).toEqual([])
}, 90_000)

it.skipIf(process.platform === 'win32')('starts and asks agents, and hears what a program in a terminal says about itself', async () => {
  await using t = await open()
  const cosmo = command(t)
  await t.page.getByTestId('project').waitFor()
  expect(await cosmo('agent', 'start', 'helper', '--kind', 'claude', '--prompt', 'Say hello')).toMatchObject({ agent: { title: 'helper', kind: 'claude_code' } })
  expect(await cosmo('agent', 'wait', 'helper', '--until', 'idle', '--until', 'done', '--timeout', '15000')).toMatchObject({ live: true, needs_you: false })
  expect(await cosmo('agent', 'list')).toMatch(/ws1\.agent1 .*helper/)
  await cosmo('agent', 'prompt', 'helper', 'Which port?', '--wait', '--timeout', '15000')
  expect(await cosmo('agent', 'read', 'helper', '--lines', '8')).toContain('Answer to Which port?')
  await cosmo('agent', 'rename', 'helper', 'guide')
  expect(await cosmo('agent', 'get', 'guide')).toMatchObject({ handle: 'ws1.agent1' })
  expect(await cosmo('agent', 'explain', 'guide', '--verbose')).toContain('verdict: idle')

  // A program Cosmo does not know reports itself; what it said ends when it lets go.
  const { terminal: { handle } } = await cosmo('tab', 'create', '--name', 'robot')
  await cosmo('pane', 'run', handle, 'sleep 30')
  await cosmo('pane', 'wait-output', handle, '--match', 'sleep 30', '--timeout', '8000')
  const about = [handle, '--source', 'mine', '--agent', 'robot']
  const status = async (): Promise<string> => (await cosmo('pane', 'get', handle)).status
  expect(await cosmo('pane', 'report-agent', ...about, '--state', 'working', '--message', 'Building')).toEqual({ applied: true })
  await soon(status).toBe('working')
  expect(await cosmo('pane', 'report-agent', ...about, '--state', 'blocked')).toEqual({ applied: true })
  await soon(status).toBe('blocked')
  expect(await cosmo('pane', 'report-agent', handle, '--source', 'other', '--agent', 'robot', '--state', 'idle')).toEqual({ applied: false })
  expect(await cosmo('pane', 'release-agent', ...about)).toEqual({ applied: true })
  await soon(status).toBe('unknown')
  expect(await cosmo('pane', 'annotate', handle, '--source', 'ci', '--title', 'Building', '--status-text', 'working=compiling')).toMatchObject({ notes: { title: 'Building' } })
  await cosmo('pane', 'send-keys', handle, 'ctrl+c')

  expect(await cosmo('doctor').catch((e: Error) => e.message)).not.toContain('The cosmo command was not found')
  expect(await cosmo('config', 'check')).toBe('No problems found.')
  expect(await cosmo('repo', 'list')).toMatch(/^\* ws1 {2}shop/)
  await expect(cosmo('no-such')).rejects.toThrow('unknown command')
  expect(t.errors).toEqual([])
}, 90_000)

it.skipIf(process.platform === 'win32')('does all the rest a script may ask of the open app', async () => {
  await using t = await open({ prepare: (home: string) => { repository(path.join(home, 'shop')) } })
  const { page } = t
  const cosmo = command(t)
  const json = async (...args: string[]): Promise<any> => {
    const said = await cosmo(...args, '--json')
    return typeof said === 'string' ? JSON.parse(said) : said
  }
  const shop = path.join(t.home, 'shop')
  await page.getByTestId('project').waitFor()

  // Terminals by their id: made, typed into, waited for, read, split, named, shown and closed.
  const { id: one } = await json('terminal', 'create', '--focus')
  await page.getByTestId('terminal').waitFor()
  await cosmo('terminal', 'send', one, 'echo "sum $((20 + 3))"', '--enter')
  await cosmo('terminal', 'wait', one, '--for', 'idle', '--quiet-ms', '500', '--timeout-ms', '8000')
  await soon(() => cosmo('terminal', 'read', one, '--limit', '20')).toContain('sum 23')
  const { id: two } = await json('terminal', 'split', one, '--direction', 'down')
  await soon(() => page.getByTestId('terminal').count()).toBe(2)
  await cosmo('terminal', 'rename', two, 'Notes')
  expect(await json('terminal', 'show', two)).toMatchObject({ name: 'Notes', running: true })
  await cosmo('terminal', 'rename', two, '--clear')
  expect((await json('terminal', 'list')).map(({ id }: { id: string }) => id)).toEqual([one, two])
  await cosmo('terminal', 'focus', one)
  await cosmo('terminal', 'send', two, 'exit', '--enter')
  await cosmo('terminal', 'wait', two, '--for', 'exit', '--timeout-ms', '8000')
  await cosmo('terminal', 'close', one)
  await soon(async () => (await json('terminal', 'list')).length).toBe(0)

  // Files, their changes, projects.
  await cosmo('file', 'open', path.join(shop, 'src/cart.ts'), '--line', '1', '--focus')
  await page.getByTestId('file-tree').waitFor()
  await page.getByRole('tab', { name: /cart\.ts/ }).waitFor()
  fs.writeFileSync(path.join(shop, 'src/cart.ts'), 'export const a = 2\n')
  await cosmo('file', 'diff', path.join(shop, 'src/cart.ts'))
  await page.getByRole('group', { name: 'src/cart.ts' }).waitFor()
  await t.shot('command-diff')
  await cosmo('repo', 'add', path.join(t.home, 'other'))
  await page.getByTestId('project').getByText('other').waitFor()
  expect(await json('repo', 'show', shop)).toMatchObject({ name: 'shop', live_agents: 0 })
  expect(await cosmo('workspace', 'get', 'ws1')).toMatchObject({ name: 'shop' })

  // Agents by their session.
  await cosmo('workspace', 'focus', 'ws1')
  const { agent: { handle, session: id } } = await cosmo('agent', 'start', 'helper', '--kind', 'claude', '--prompt', 'Say hello')
  await cosmo('agent', 'wait', handle, '--until', 'idle', '--until', 'done', '--timeout', '15000')
  const { agents: [{ id: run }] } = await json('agent', 'list')
  expect(await json('agent', 'show', run)).toMatchObject({ title: 'helper', live: true })
  await cosmo('agent', 'send', run, 'And now?')
  await cosmo('agent', 'wait', run, '--for', 'idle', '--timeout-ms', '15000')
  await soon(() => cosmo('agent', 'read', run)).toContain('Answer to And now?')
  await cosmo('agent', 'focus', run)
  await page.getByRole('log', { name: 'helper' }).waitFor()
  await cosmo('agent', 'send-keys', handle, 'x', 'backspace')
  expect(id ?? run).toBeTruthy()

  // What is open, as one picture; the window's title; a notice; the settings and the rules read again.
  const status = await cosmo('app', 'status')
  expect(status).toMatchObject({ workspaces: 2, agents: { idle: 1 } })
  expect(await cosmo('app', 'ls')).toMatchObject({ workspaces: [{ name: 'shop' }, { name: 'other' }] })
  const picture = await cosmo('session', 'snapshot')
  expect(picture.workspaces.map(({ name }: { name: string }) => name)).toEqual(['shop', 'other'])
  await cosmo('window', 'title', 'Built by a script')
  await soon(() => t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle())).toBe('Built by a script')
  await cosmo('window', 'title')
  await cosmo('notification', 'show', 'The build is over', '--body', 'All went well', '--sound', 'none')
  await page.getByText('The build is over').first().waitFor()
  await t.shot('command-notice')
  await cosmo('config', 'reload')
  expect(await cosmo('agent', 'manifests', '--reload')).toContain('claude')
  const shot = path.join(t.home, 'window.png')
  await cosmo('app', 'shot', shot)
  expect(fs.readFileSync(shot).readUInt32BE(16)).toBeGreaterThan(500)
  expect(await cosmo('ports')).toBeDefined()
  expect(await cosmo('ports', '--all')).toBeDefined()

  // An automation from the command line runs in the open app.
  await cosmo('automation', 'add', '--name', 'Greet', '--prompt', 'Say hello again', '--trigger', 'daily', '--time', '09:00', '--workspace', shop)
  const automation = (await json('automation', 'list'))[0].id
  await cosmo('automation', 'run', automation)
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Greet/ }).waitFor({ timeout: 15_000 })
  expect(t.errors).toEqual([])
}, 90_000)
