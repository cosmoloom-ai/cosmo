import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { claude } from './agents'
import { call } from './git_tools'
import { launch, programIn, type TestApp, toFront } from './harness'

/** Windows asks no program to end, and tells neither who started one that was put into the background nor the folder of one. */
const LEAVES = process.platform !== 'win32'

/** A server on any free port, which it writes with its process into `<name>.port`. `stubborn`: asked to end, it does not. */
const SERVER = `
const [name, how] = args
const server = require('http').createServer((_, res) => res.end('ok')).listen(0, '127.0.0.1', () => fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, name + '.port'), server.address().port + ' ' + process.pid))
if (how === 'stubborn') process.on('SIGTERM', () => {})
`
/** Starts servers: one that ends with it, one that does not. */
const AGENT = claude(`heard(async (text) => {
  say('The shop runs.')
  starts('dev-server', ['with-agent'], { stdio: 'ignore' })
  if (text.includes('leave')) spawn('sh', ['-c', 'dev-server left &'], { stdio: 'ignore', detached: true })
  await endTurn()
})`)

const portOf = async (t: TestApp, name: string): Promise<number> => {
  await expect.poll(() => fs.existsSync(path.join(t.home, `${name}.port`)), { timeout: 15_000 }).toBe(true)
  return parseInt(fs.readFileSync(path.join(t.home, `${name}.port`), 'utf8'))
}
/** However the test ends, before the app is closed: one that is left would hold on to it. */
const endServers = (t: TestApp): Disposable => ({
  [Symbol.dispose]() {
    for (const file of fs.readdirSync(t.home).filter((name) => name.endsWith('.port'))) {
      try { process.kill(Number(fs.readFileSync(path.join(t.home, file), 'utf8').split(' ')[1]), 'SIGKILL') } catch { /* it ended in the test */ }
    }
  }
})
const answers = (port: number): Promise<boolean> => fetch(`http://127.0.0.1:${port}`).then(() => true, () => false)

const openPorts = async (t: TestApp): Promise<void> => {
  const { page } = t
  await toFront(t)
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.getByTestId('palette-search').fill('ports')
  await page.getByRole('option', { name: /^Ports/ }).first().click()
  await page.getByTestId('ports').waitFor()
}

test('servers are listed with who started them, and stopped; one Cosmo did not start only after a question', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT, 'dev-server': SERVER } })
  using _servers = endServers(t)
  const { page } = t
  const root = path.join(t.home, 'shop')
  await page.getByTestId('project').waitFor()
  const run = await call<string>(t, 'sessions.start', root, { title: 'Discount codes at checkout', prompt: LEAVES ? 'Run it and leave one' : 'Run it', placement: 'main' })
  const [mine, left] = [await portOf(t, 'with-agent'), LEAVES ? await portOf(t, 'left') : 0]
  const [program, first] = programIn(t.home, 'dev-server')
  spawn(program, [...first, 'outside', 'stubborn'], { cwd: root, stdio: 'ignore', env: { ...process.env, COSMO_HOME_DIR: t.home } })
  const other = await portOf(t, 'outside')

  await openPorts(t)
  const row = (port: number) => page.getByTestId(`port-${port}`)
  await row(mine).getByRole('button', { name: 'Discount codes at checkout' }).waitFor()
  // Nothing says there whose it is.
  if (!LEAVES) await page.getByRole('button', { name: /^Other programs on this computer/ }).click()
  await row(other).waitFor()
  await t.shot('ports-full')
  await row(mine).hover()
  await t.shot('ports-hover')
  await t.shotOther('ports-full')

  // Cosmo started it: no question.
  await row(mine).getByRole('button', { name: 'Stop' }).click()
  await page.getByText(`port ${mine} is free`).waitFor()
  await expect.poll(() => answers(mine), { timeout: 5000 }).toBe(false)
  await row(mine).waitFor({ state: 'detached' })

  // Its agent ends, and this one goes on: the sidebar says so.
  await call(t, 'sessions.stop', { root, id: run })
  if (LEAVES) {
    await row(left).getByRole('button', { name: 'Left running by Discount codes at checkout' }).waitFor()
    await t.shot('ports-left')
    await page.keyboard.press('Escape')
    await page.getByTestId('port-trouble').hover()
    await page.waitForTimeout(700)
    await t.shot('ports-trouble')
    await page.getByTestId('port-trouble').click()
  }

  await row(other).hover()
  await row(other).getByRole('button', { name: 'Stop' }).click()
  await page.getByRole('dialog', { name: /^Stop .*\?$/ }).waitFor()
  await t.shot('ports-ask')
  await page.keyboard.press('Escape')
  expect(await answers(other)).toBe(true)
  await row(other).getByRole('button', { name: 'Stop' }).click()
  await page.getByRole('dialog', { name: /^Stop .*\?$/ }).getByRole('button', { name: 'Stop' }).click()
  if (LEAVES) {
    // It does not listen to being asked.
    await page.getByRole('button', { name: 'End it now' }).waitFor({ timeout: 10_000 })
    await t.shot('ports-still')
    // A toast takes no click in its first half second.
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: 'End it now' }).click()
  }
  await expect.poll(() => answers(other), { timeout: 5000 }).toBe(false)
  if (LEAVES) {
    expect(await answers(left)).toBe(true)
    await row(left).hover()
    await row(left).getByRole('button', { name: 'Stop' }).click()
    await expect.poll(() => answers(left), { timeout: 5000 }).toBe(false)
  }
  await page.getByText('Nothing of yours listens now').waitFor()
  await t.shot('ports-empty')
  expect(t.errors).toEqual([])
})
