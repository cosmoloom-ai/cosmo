import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test } from 'vitest'
import { launch, MOD, type TestApp } from './harness'

/**
 * Stands for `ssh`. A machine is a folder `machines/<host>` with `home` and `bin` in it; what connects runs there. `locked` wants a password,
 * `far` is off. A forward really listens. Every call is noted in `ssh.log`.
 */
const SSH = `
const target = args[args.indexOf('--') + 1] ?? args.at(-1)
const host = target.replace(/^.*@/, '')
const all = path.join(process.env.COSMO_HOME_DIR, 'machines')
fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'ssh.log'), JSON.stringify(args) + '\\n')
const fail = (text) => { process.stderr.write(text + '\\n'); process.exit(255) }
if (args.includes('-O')) process.exit(0)
if (host === 'locked' && args.includes('BatchMode=yes')) fail('ada@locked: Permission denied (publickey,password).')
if (!fs.existsSync(path.join(all, host)) && host !== 'locked') fail('ssh: connect to host ' + host + ' port 22: Operation timed out')
const forward = args[args.indexOf('-L') + 1]
if (args.includes('-L')) {
  const parts = forward.split(':')
  const net = require('net')
  fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, 'forward.pid'), String(process.pid))
  net.createServer((here) => { const there = net.connect(Number(parts.at(-1)), '127.0.0.1'); here.pipe(there).pipe(here); there.on('error', () => here.destroy()); here.on('error', () => {}) }).listen(Number(parts.at(-3)), '127.0.0.1')
} else {
  const at = path.join(all, host)
  const command = args.indexOf('--') + 2 < args.length ? args.at(-1) : 'exec /bin/sh'
  const { status } = require('child_process').spawnSync('/bin/sh', ['-c', command], { stdio: 'inherit', cwd: path.join(at, 'home'), env: { HOME: path.join(at, 'home'), SHELL: path.join(at, 'bin/shell'), PATH: path.join(at, 'bin') + ':' + (fs.existsSync(path.join(all, 'system')) ? path.join(all, 'system') : '/bin') } })
  process.exit(status)
}`

/** What macOS has in `/bin`. On Linux that folder has everything that is installed, git and agents too: the machines get these alone. */
const SYSTEM = ['bash', 'cat', 'chmod', 'cp', 'date', 'df', 'echo', 'expr', 'hostname', 'kill', 'ln', 'ls', 'mkdir', 'mv', 'ps', 'pwd', 'realpath', 'rm', 'rmdir', 'sh', 'sleep', 'stty', 'test']
function systemPrograms(home: string): void {
  if (process.platform !== 'linux') return
  const at = path.join(home, 'machines/system')
  fs.mkdirSync(at, { recursive: true })
  for (const name of SYSTEM) if (fs.existsSync(`/bin/${name}`)) fs.symlinkSync(`/bin/${name}`, path.join(at, name))
}

/** A machine with these programs, and with these folders in its home; `listens` on these ports. */
function machine(home: string, name: string, { programs = {}, folders = [], listens = [] }: { programs?: Record<string, string>; folders?: string[]; listens?: number[] }): void {
  const at = path.join(home, 'machines', name)
  const bin = path.join(at, 'bin')
  fs.mkdirSync(bin, { recursive: true })
  for (const folder of ['', ...folders]) fs.mkdirSync(path.join(at, 'home', folder), { recursive: true })
  // Without the profile of this computer, which would bring its own programs.
  fs.writeFileSync(path.join(bin, 'shell'), '#!/bin/sh\nfor last; do :; done\nexec /bin/sh -c "$last"\n', { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'ss'), `#!/bin/sh\necho '${listens.map((port) => `LISTEN 0 128 127.0.0.1:${port} 0.0.0.0:*`).join('\n')}'\n`, { mode: 0o755 })
  for (const tool of ['sed', 'head']) fs.symlinkSync(`/usr/bin/${tool}`, path.join(bin, tool))
  for (const [program, says] of Object.entries(programs)) fs.writeFileSync(path.join(bin, program), `#!/bin/sh\necho '${says}'\n`, { mode: 0o755 })
}

/**
 * Terminals here run a shell whose PATH has the stand-ins and `/bin` only: a login shell would put the system's folders first, and the real
 * `ssh` is in one of them.
 */
function onlyStandIns(home: string): void {
  const shell = path.join(home, 'terminal-shell')
  fs.writeFileSync(shell, `#!/bin/sh\nPATH='${path.join(home, 'bin')}:/bin' HOME='${home}' ENV= exec /bin/sh\n`, { mode: 0o755 })
  fs.writeFileSync(path.join(home, 'config/terminal.json'), JSON.stringify({ shell: 'custom', custom_shell: shell, shell_args: [] }))
}

async function openMachines({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-machines').click()
}
const saved = (t: TestApp) => JSON.parse(fs.readFileSync(path.join(t.home, 'config/machines.json'), 'utf8')).machines
const calls = (t: TestApp): string[][] => fs.readFileSync(path.join(t.home, 'ssh.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))

test.skipIf(process.platform === 'win32')('machines are added, looked at, opened and removed', async () => {
  const web = http.createServer((_, res) => res.end('the shop')).listen(0, '127.0.0.1')
  await new Promise((ready) => web.once('listening', ready))
  const remote = (web.address() as AddressInfo).port
  await using t = await launch({
    trusted: true, projects: { shop: {} }, programs: { ssh: SSH },
    prepare(home) {
      onlyStandIns(home)
      fs.mkdirSync(path.join(home, '.ssh'))
      fs.writeFileSync(path.join(home, '.ssh/config'), `Host build-box
  HostName build.example.com
  User ada
Host staging
  HostName 10.0.4.12
  User deploy
  ProxyJump gate
${Array.from({ length: 9 }, (_, i) => `Host worker-${i + 1}\n  HostName 10.0.7.${i + 1}\n  User ada`).join('\n')}
`)
      machine(home, 'build-box', { programs: { git: 'git version 2.43.0', claude: '2.9.0', codex: '1' }, folders: ['shop/.git', 'shop/src', 'payments/.git', 'notes'], listens: [22, 5432, remote] })
      machine(home, 'bare', {})
      systemPrograms(home)
    }
  })
  try {
    const { page } = t
    await openMachines(t)
    await page.getByText('No machines yet').waitFor()
    await t.shot('machines-empty')
    await t.shotOther('machines-empty')

    await page.getByRole('button', { name: 'Add: build-box' }).click()
    const row = (name: string) => page.locator('button', { hasText: name })
    await row('build-box').getByText('Reachable', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Add: build-box' }).waitFor({ state: 'detached' })

    await page.getByRole('button', { name: 'Add a machine…' }).click()
    await page.getByTestId('machine-address').fill('-oProxyCommand=evil')
    await page.keyboard.press('Enter')
    await page.getByRole('alert').waitFor()
    await t.shot('machines-add')
    expect(saved(t)).toHaveLength(1)
    await page.getByTestId('machine-address').fill('ada@bare')
    await page.getByTestId('machine-name').fill('Bare box')
    await page.keyboard.press('Enter')
    // It opens at what is wrong: nothing to work with is there.
    await page.getByRole('heading', { name: 'Bare box' }).waitFor()
    await page.getByText('Not installed').waitFor()
    await page.getByText('None that Cosmo knows').waitFor()
    await t.shot('machine-lacks')
    await page.getByRole('button', { name: 'Back' }).click()

    for (const [address, state] of [['ada@locked', 'Wants you to sign in'], ['far', 'Not reachable']] as const) {
      await page.getByRole('button', { name: 'Add a machine…' }).click()
      await page.getByTestId('machine-address').fill(address)
      await page.keyboard.press('Enter')
      await page.getByText(state).waitFor()
      await t.shot(`machine-${address.replace('ada@', '')}`)
      await page.getByRole('button', { name: 'Back' }).click()
    }
    await row('Bare box').getByText('No git · No agent').waitFor()
    await t.shot('machines-list')
    await t.shotOther('machines-list')

    await row('build-box').click()
    await page.getByText('2.43.0').waitFor()
    await page.getByText('Codex').waitFor()
    await page.getByRole('button', { name: 'Forward a port…' }).click()
    await page.getByRole('button', { name: '5432 PostgreSQL' }).waitFor()
    await page.getByTestId('forward-remote').fill('70000')
    await page.getByText('A number from 1 to 65535').waitFor()
    await page.getByRole('button', { name: String(remote) }).click()
    await t.shot('machine-forward')
    await page.getByRole('button', { name: 'Forward', exact: true }).click()
    await expect.poll(() => saved(t)[0].forwards?.length).toBe(1)
    const { local } = saved(t)[0].forwards[0]
    expect(local).not.toBe(remote)
    const line = page.getByTestId(`port-${local}`)
    await line.getByText('Open', { exact: true }).waitFor({ timeout: 10_000 })
    expect(await fetch(`http://127.0.0.1:${local}`).then((answer) => answer.text())).toBe('the shop')
    await line.hover()
    await t.shot('machine-page')
    await t.shotOther('machine-page')
    await line.getByRole('button', { name: 'Stop' }).click()
    await line.getByText('Stopped').waitFor()
    await expect.poll(() => fetch(`http://127.0.0.1:${local}`).then(() => true, () => false)).toBe(false)
    await line.getByRole('button', { name: 'Start' }).click()
    await line.getByText('Open', { exact: true }).waitFor({ timeout: 10_000 })

    // While the computer sleeps the connection goes; it is back after it wakes up.
    const cut = (): void => void process.kill(Number(fs.readFileSync(path.join(t.home, 'forward.pid'), 'utf8')))
    cut()
    await line.getByText('Open', { exact: true }).waitFor({ state: 'detached' })
    await page.waitForTimeout(500)
    expect(await line.getByText('Open', { exact: true }).count()).toBe(0)
    await line.getByRole('button', { name: 'Start' }).click()
    await line.getByText('Open', { exact: true }).waitFor({ timeout: 10_000 })
    await t.app.evaluate(({ powerMonitor }) => powerMonitor.emit('suspend'))
    cut()
    await line.getByText('Open', { exact: true }).waitFor({ state: 'detached' })
    await t.app.evaluate(({ powerMonitor }) => powerMonitor.emit('resume'))
    await line.getByText('Open', { exact: true }).waitFor({ timeout: 10_000 })
    expect(await fetch(`http://127.0.0.1:${local}`).then((answer) => answer.text())).toBe('the shop')

    // Its folders are walked through, and one opens as a workspace.
    await page.getByRole('button', { name: 'Open a folder…' }).click()
    const folders = page.getByRole('dialog', { name: 'Open a folder on build-box' })
    await folders.getByRole('button', { name: 'payments Repository' }).waitFor()
    await folders.getByTestId('remote-folder').fill('~/nowhere')
    await page.keyboard.press('Enter')
    await folders.getByText('build-box has no folder ~/nowhere').waitFor()
    await folders.getByTestId('remote-folder').fill('~')
    await page.keyboard.press('Enter')
    await folders.getByRole('button', { name: 'shop Repository' }).waitFor()
    await t.shot('machine-folders')
    await folders.getByRole('button', { name: 'shop Repository' }).click()
    await folders.getByRole('button', { name: 'src' }).waitFor()
    // The toast of the forward has an Open of its own.
    await folders.getByRole('button', { name: 'Open', exact: true }).first().click()
    await folders.waitFor({ state: 'detached' })
    await page.getByTestId('project').getByText('shop').waitFor()
    await t.shot('machine-workspace')
    expect(t.errors).toEqual([])
  } finally {
    web.close()
  }
}, 90_000)

test.skipIf(process.platform === 'win32')('a machine is renamed, connected in a terminal, turned off and removed; Ports shows what leads to it', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: {} }, programs: { ssh: SSH },
    prepare(home) {
      onlyStandIns(home)
      machine(home, 'build-box', { programs: { git: 'git version 2.43.0', claude: '2.9.0' } })
      fs.writeFileSync(path.join(home, 'config/machines.json'), JSON.stringify({ version: 2, machines: [{ id: 'm1', name: 'build-box', ssh: { destination: 'ada@build-box' }, enabled: true, forwards: [{ local: 45_432, remote: 5432 }] }] }))
    }
  })
  const { page } = t
  await openMachines(t)
  await page.locator('button', { hasText: 'build-box' }).click()
  await page.getByTestId('machine-rename').fill('Big one')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: 'Big one' }).waitFor()
  expect(saved(t)[0].name).toBe('Big one')

  const forward = page.getByTestId('port-45432')
  await forward.hover()
  await forward.getByRole('button', { name: 'Start' }).click()
  await forward.getByText('Open', { exact: true }).waitFor({ timeout: 10_000 })
  // Its ssh ends by itself: the sidebar says so, and Ports starts it again.
  process.kill(Number(fs.readFileSync(path.join(t.home, 'forward.pid'), 'utf8')), 'SIGKILL')
  await forward.getByText('Ended on its own').waitFor()
  await t.shot('machine-broken')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByTestId('port-trouble').click()
  await page.getByText('From other machines').waitFor()
  await t.shot('ports-forward')
  await forward.hover()
  await forward.getByRole('button', { name: 'Start again' }).click()
  await forward.getByText('Open', { exact: true }).waitFor({ timeout: 10_000 })
  await page.getByRole('button', { name: 'Forward a port from another machine…' }).click()
  await page.getByText('Nothing listens there').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.getByTestId('port-trouble').waitFor({ state: 'detached' })

  // Before anything connects from a terminal: the `ssh` they find is the stand-in, never the real one.
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  await page.keyboard.type(`command -v ssh > '${path.join(t.home, 'which-ssh')}'\n`)
  const which = (): string => (fs.existsSync(path.join(t.home, 'which-ssh')) ? fs.readFileSync(path.join(t.home, 'which-ssh'), 'utf8').trim() : '')
  await expect.poll(which, { timeout: 8000 }).not.toBe('')
  expect(which()).toBe(path.join(t.home, 'bin/ssh'))

  await openMachines(t)
  await page.locator('button', { hasText: 'Big one' }).click()
  await page.getByRole('button', { name: 'Open a terminal' }).click()
  await page.getByTestId('place-terminals').and(page.locator('[aria-current]')).waitFor()
  await expect.poll(() => calls(t).some((args) => args.length === 1 && args[0] === 'ada@build-box'), { timeout: 10_000 }).toBe(true)
  await t.shot('machine-terminal')

  await openMachines(t)
  await page.locator('button', { hasText: 'Big one' }).click()
  await page.getByRole('switch', { name: 'Use this machine' }).click()
  await page.getByText('Nothing connects to it while it is off').waitFor()
  await expect.poll(() => saved(t)[0].enabled).toBe(false)
  await page.getByRole('button', { name: 'Remove…' }).click()
  await page.getByText('Remove Big one?').waitFor()
  await t.shot('machine-remove')
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.getByText('No machines yet').waitFor()
  expect(saved(t)).toEqual([])
  expect(t.errors).toEqual([])
}, 90_000)
