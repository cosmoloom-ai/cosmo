import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bin, folder, home, program, read, root, write } from '../util/sandbox'
import type { Machine } from '../../../src/core/remote'
import * as forwards from '../../../src/core/remote/forwards'
import { commandLine, remoteCommand, shPath, shQuote, terminalScript, throughLogin } from '../../../src/core/remote/shell'
import * as ssh from '../../../src/core/remote/ssh'

const machine = (target: string, port: number | null = null): Machine => ({ id: `m-${target}`, label: target, kind: 'ssh', target, port, distro: '', enabled: true, forwards: [] })
const optionsOf = (args: string[]): string[] => args.filter((_, i) => args[i - 1] === '-o')

const posix = process.platform !== 'win32'

/** Short enough for the sockets, which would go to a folder in `/tmp` that stays otherwise. */
const settings = posix ? fs.mkdtempSync('/tmp/cosmo-') : folder('settings')
process.env.COSMO_CONFIG_DIR = settings
afterAll(() => fs.rmSync(settings, { recursive: true, force: true }))

/** Stands for `ssh`: what a "machine" does depends on its name. */
beforeAll(() => {
  program(
    'ssh',
    `const target = args[args.indexOf('--') + 1]
     fs.appendFileSync(${JSON.stringify(path.join(root, 'ssh.log'))}, JSON.stringify(args) + '\\n')
     const fail = (text) => { process.stderr.write(text + '\\n'); process.exitCode = 255 }
     if (target === 'locked') fail('ops@locked: Permission denied (publickey).')
     else if (target === 'changed') fail('@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\\nHost key verification failed.')
     else if (target === 'down') fail('ssh: connect to host down port 22: Connection refused')
     else if (target === 'taken') fail('bind [127.0.0.1]:5000: Address already in use\\nCould not request local forwarding.')
     else if (args.includes('-N')) { process.stderr.write(String(process.pid)); setInterval(() => {}, 1000) }
     else process.exitCode = require('child_process').spawnSync('/bin/sh', ['-c', args.at(-1)], { stdio: 'inherit' }).status`
  )
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
})

const SHELLS = ['sh', 'bash', 'dash', 'zsh', 'fish', 'tcsh', 'csh'].flatMap((name) => ['/bin', '/usr/bin', '/opt/homebrew/bin'].map((dir) => path.join(dir, name)).find((file) => fs.existsSync(file)) ?? [])

describe('words for the shells of machines', () => {
  it.each([
    ['codex', 'codex'],
    ['a=b,c@d:e%f+g', 'a=b,c@d:e%f+g'],
    ["don't", "'don'\\''t'"],
    ['a\\b', "'a'\\\\'b'"],
    ["'", "\\'"],
    ['', "''"],
    ['$PATH *', "'$PATH *'"]
  ])('%s', (word, quoted) => expect(shQuote(word)).toBe(quoted))

  it.each([
    ['~', '~'],
    ['~/', '~'],
    ['~/two words', "~/'two words'"],
    ['~other/x', '~other/x'],
    ['/opt/my app', "'/opt/my app'"]
  ])('folder %s', (folder, quoted) => expect(shPath(folder)).toBe(quoted))

  it('a command with its variables', () => {
    const env = [['MODE', 'x y'], ['1BAD', 'n'], ['A-B', 'n']] as const
    expect(commandLine('codex', ['--model', 'gpt 5'], env)).toBe("env 'MODE=x y' codex --model 'gpt 5'")
    expect(commandLine('codex', [], [])).toBe('codex')
  })
})

describe.skipIf(!posix)('a command on a machine', () => {
  const nasty = ["it's", 'back\\slash', '$HOME `id` "q"', "a\\'b", '*.txt', '', 'ünï']
  const printed = nasty.map((word) => `<${word}>`).join('')
  const env = (shell: string) => ({ PATH: process.env.PATH, HOME: home, SHELL: shell, ZDOTDIR: home })

  it.each(SHELLS)('reads the same in %s', (shell) => {
    const script = `printf '<%s>' ${nasty.map(shQuote).join(' ')}`
    expect(execFileSync(shell, ['-c', remoteCommand(script)], { encoding: 'utf8', env: env(shell) })).toBe(printed)
  })

  it.each(SHELLS)('reads the same through the login shell %s', (shell) => {
    const line = commandLine('printenv', ['WORD'], [['WORD', "it's $1 \\ done"]])
    expect(execFileSync('/bin/sh', ['-c', throughLogin(shQuote(line))], { encoding: 'utf8', env: env(shell) }).trim()).toBe("it's $1 \\ done")
  })

  it('runs in its folder, or not at all', () => {
    const dir = folder('two words')
    const run = (folder: string): string => execFileSync('/bin/sh', ['-c', terminalScript(folder, 'pwd')], { encoding: 'utf8', stdio: 'pipe', env: env('/bin/sh') })
    expect(run(dir).trim()).toBe(dir)
    expect(() => run('/no/such/folder')).toThrow()
  })
})

describe('the arguments of ssh', () => {
  it('for a terminal', () => {
    const args = ssh.args(machine('ops@db', 2200), { ...ssh.Opts.default(), tty: true, compress: true })
    expect(args).toEqual(['-t', '-C', '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=4', '-p', '2200', '--', 'ops@db'])
  })

  it('in the background never ask, and share a connection', () => {
    const args = ssh.args(machine('alias'), { ...ssh.Opts.default(), batch: true, timeout_secs: 8 })
    expect(args.slice(-2)).toEqual(['--', 'alias'])
    expect(optionsOf(args)).toEqual(expect.arrayContaining(['BatchMode=yes', 'ConnectTimeout=8']))
    if (posix) expect(optionsOf(args)).toEqual(expect.arrayContaining(['ControlMaster=auto', expect.stringMatching(/^ControlPath=.+\/%C$/), 'ControlPersist=300']))
  })

  it('leave the keepalive the user chose, and end a RemoteCommand', () => {
    write(path.join(home, '.ssh', 'config'), 'Host mine\n  ServerAliveInterval 5\n  RemoteCommand tmux\n')
    expect(optionsOf(ssh.args(machine('me@mine'), ssh.Opts.default()))).toEqual(['RemoteCommand=none'])
  })

  it('for a forward never use a shared connection', () => {
    const args = ssh.forwardArgs(machine('ops@db', 2200), 20080, 80)
    expect(args.slice(0, 3)).toEqual(['-N', '-L', '127.0.0.1:20080:localhost:80'])
    expect(optionsOf(args)).toEqual(expect.arrayContaining(['BatchMode=yes', 'ExitOnForwardFailure=yes', 'ControlMaster=no', 'ControlPath=none']))
    expect(args).not.toContain('ControlMaster=auto')
  })

  it.each([[22, 20022], [1023, 21023], [1024, 1024], [5173, 5173]])('port %i there is %i here', (remote, local) => expect(ssh.localPortFor(remote)).toBe(local))
})

describe.skipIf(!posix)('the folder of the shared connections', () => {
  it('is short enough for a socket', () => {
    expect(ssh.holdsSockets('/tmp/cosmo-501/ssh')).toBe(true)
    expect(ssh.holdsSockets('/Users/someone/Library/cosmo/with/a/long/path/ssh')).toBe(false)
    expect(ssh.holdsSockets('/Users/me/Library/Application Support/cosmo/ssh')).toBe(false)
    expect(optionsOf(ssh.args(machine('a'), { ...ssh.Opts.default(), batch: true }))).toContain(`ControlPath=${settings}/ssh/%C`)
  })

  it("is this user's alone", () => {
    const dir = path.join(folder('sockets'), 'ssh')
    const mode = (): number => fs.statSync(dir).mode & 0o777
    ssh.privateDir(dir)
    expect(mode()).toBe(0o700)
    fs.chmodSync(dir, 0o755)
    ssh.privateDir(dir)
    expect(mode()).toBe(0o700)
    fs.symlinkSync(dir, `${dir}-link`)
    expect(() => ssh.privateDir(`${dir}-link`)).toThrow('not a private folder')
  })
})

describe('a machine', () => {
  it.runIf(posix)('runs a line', async () => {
    expect(await ssh.run(machine('up'), "printf '%s' 'a b'", 5)).toBe('a b')
    expect(await ssh.probe(machine('up'))).toEqual({ state: 'online' })
  })

  it.each([
    ['locked', 'auth', 'Permission denied'],
    ['changed', 'hostkey', 'Host key verification failed.'],
    ['down', 'error', 'Connection refused']
  ])('that is %s says why', async (target, state, detail) => {
    expect(await ssh.probe(machine(target))).toEqual({ state, detail: expect.stringContaining(detail) })
  })

  it.each([
    ["Enter passphrase for key '/k':", 'auth'],
    ['  \n', 'error']
  ])('"%s" is %s', (said, state) => expect(ssh.classify(said).state).toBe(state))

  it.each<[string, string, [number, string][]]>([
    [
      'ss',
      'LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*\nLISTEN 0 128 0.0.0.0:22 0.0.0.0:*\nLISTEN 0 511 [::]:3000 [::]:*\nLISTEN 0 128 [::]:22 [::]:*\n',
      [[22, '0.0.0.0'], [53, '127.0.0.53'], [3000, '::']]
    ],
    [
      'netstat on Linux',
      'Proto Recv-Q Send-Q Local Address Foreign Address State\ntcp 0 0 0.0.0.0:8080 0.0.0.0:* LISTEN\ntcp6 0 0 :::9090 :::* LISTEN\nudp 0 0 0.0.0.0:68 0.0.0.0:* LISTEN\n',
      [[8080, '0.0.0.0'], [9090, '::']]
    ],
    [
      'netstat on macOS',
      'tcp4 0 0 *.5173 *.* LISTEN\ntcp46 0 0 *.22 *.* LISTEN\ntcp4 0 0 127.0.0.1.5432 *.* LISTEN\ntcp4 0 0 10.0.0.2.50000 1.2.3.4.443 ESTABLISHED\n',
      [[22, '*'], [5173, '*'], [5432, '127.0.0.1']]
    ],
    ['something else', 'garbage\n\n', []]
  ])('tells its ports with %s', (_, text, ports) => expect(ssh.parseListeners(text)).toEqual(ports.map(([port, address]) => ({ port, address }))))
})

describe('a port forward', () => {
  it('runs until it is stopped, with one start for each saved one', async () => {
    const changes: number[] = []
    const off = forwards.on('change', ({ local }) => changes.push(local))
    const up = { ...machine('up'), forwards: [{ local_port: 4001, remote_port: 80, label: null }, { local_port: 4002, remote_port: 81, label: null }] }
    const starts = (): number => read(path.join(root, 'ssh.log')).split('\n').filter((line) => line.includes('"127.0.0.1:4001:')).length
    forwards.ensureSaved(up)
    await vi.waitFor(() => expect(starts()).toBe(1))
    forwards.ensureSaved(up)
    const kinds = (): string[] => [4001, 4002].map((port) => forwards.state(port).kind)
    expect(kinds()).toEqual(['running', 'running'])
    forwards.stop(4001)
    expect(kinds()).toEqual(['stopped', 'running'])
    forwards.stopAll()
    expect(kinds()).toEqual(['stopped', 'stopped'])
    expect([starts(), changes]).toEqual([1, [4001, 4002, 4001, 4002]])
    off()
  })

  it('that ends says why, and starts again when asked', async () => {
    const failed = new Promise<void>((done) => {
      const off = forwards.on('change', () => {
        if (forwards.state(5000).kind !== 'failed') return
        off()
        done()
      })
    })
    forwards.start(machine('taken'), 5000, 80)
    expect(forwards.state(5000).kind).toBe('running')
    await failed
    expect(forwards.state(5000)).toEqual({ kind: 'failed', value: 'Could not request local forwarding.' })
    forwards.ensureSaved({ ...machine('up'), forwards: [{ local_port: 5000, remote_port: 80, label: null }] })
    expect(forwards.state(5000).kind).toBe('running')
    forwards.stopAll()
  })

  it('says when there is no ssh', async () => {
    vi.stubEnv('PATH', path.join(root, 'nothing'))
    // Windows has one of its own in there.
    vi.stubEnv('SystemRoot', root)
    forwards.start(machine('up'), 5001, 80)
    await vi.waitFor(() => expect(forwards.state(5001)).toEqual({ kind: 'failed', value: expect.stringContaining('could not be started') }), 10_000)
    forwards.stopAll()
    vi.unstubAllEnvs()
  })
})
