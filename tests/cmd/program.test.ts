import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { build } from 'vite'
import { afterAll, beforeAll, expect, test } from 'vitest'
import * as bus from '../../src/core/bus'
import { processAlive } from '../../src/core/pid'
import { Store } from '../../src/core/store'
import { usePlace } from './run'

// The command as the app ships it: a program of its own, started with plain Node.

let folder = ''
let program = ''
beforeAll(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-'))
  await build({
    configFile: false,
    logLevel: 'error',
    ssr: { noExternal: true, external: ['@napi-rs/keyring', 'node-pty'] },
    build: { ssr: 'src/cmd/main.ts', outDir: folder, rollupOptions: { output: { format: 'es', entryFileNames: 'cosmo.mjs', chunkFileNames: '[name]-[hash].mjs' } } }
  })
  program = path.join(folder, 'cosmo.mjs')
}, 60_000)
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }))

const place = usePlace()
const run = (...args: string[]): Promise<{ stdout: string; stderr: string }> => promisify(execFile)(process.execPath, [program, ...args])

test('runs by itself, with its exit codes', async () => {
  expect((await run()).stdout).toContain('cosmo task list')
  expect((await run('task', 'add', 'Build it')).stdout).toContain('todo  Build it')
  expect((await run('task', 'list')).stdout).toContain('todo  Build it')
  await expect(run('frobnicate')).rejects.toMatchObject({ code: 2, stderr: 'cosmo: unknown command `frobnicate`. Run `cosmo help`.\n' })
  await expect(run('task', 'done', 'nope')).rejects.toMatchObject({ code: 1 })
  // Its log is its own: the app writes to another.
  fs.writeFileSync(path.join(place.config, 'config.json'), '{"theme": 5}')
  await run('automation', 'add', '--name', 'N', '--prompt', 'P', '--trigger', 'daily')
  expect(fs.readdirSync(place.config).filter((name) => name.endsWith('.log'))).toEqual(['cosmo-cli.log'])
})

test('contains nothing of Electron or the window, and loads only what a command needs', async () => {
  const files = fs.readdirSync(folder).map((name) => fs.readFileSync(path.join(folder, name), 'utf8'))
  expect(files.filter((text) => /from ?["']electron["']|import\(["']electron["']\)/.test(text))).toEqual([])
  const script = `
    import { registerHooks } from 'node:module'
    const loaded = []
    registerHooks({ load: (url, context, next) => (loaded.push(url), next(url, context)) })
    process.argv = [process.argv[0], ${JSON.stringify(program)}, 'task', 'list']
    process.on('exit', () => console.error(loaded.join('\\n')))
    await import(${JSON.stringify(`file://${program}`)})`
  const { stderr } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script])
  const names = stderr.split('\n').map((url) => path.basename(url))
  expect(names).toContain('cosmo.mjs')
  for (const other of ['terminals', 'plugins', 'machines', 'linear', 'help', 'mcp']) {
    expect(names.filter((name) => name.startsWith(`${other}-`)), other).toEqual([])
  }
})

test.skipIf(process.platform === 'win32')('a wait whose shell was stopped takes no message with it', async () => {
  process.env.COSMO_RUN_ID = 'run_1'
  const store = new Store(place.root)
  // The shell of the agent's tool, with `cosmo wait` in it.
  const shell = spawn('/bin/sh', ['-c', `"${process.execPath}" "${program}" wait --timeout 60 & echo $!; wait`], { stdio: ['ignore', 'pipe', 'ignore'] })
  const waiting = await new Promise<number>((resolve) => shell.stdout.once('data', (text) => resolve(Number(text))))
  // It says that it waits before it looks.
  await expect.poll(() => bus.outboxLen(store), { timeout: 10_000 }).toBeGreaterThan(0)
  shell.kill('SIGKILL')
  await new Promise((resolve) => shell.once('exit', resolve))
  bus.deliver(store, 'run_1', bus.Envelope.new_('send', 'user', 'hello'))
  await expect.poll(() => processAlive(waiting), { timeout: 10_000 }).toBe(false)
  expect(bus.takeMailbox(store, 'run_1').map((message) => message.body)).toEqual(['hello'])
})
