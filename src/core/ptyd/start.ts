import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { childEnv } from '../process'
import { programDir } from '../program_dir'
import { VERSION } from '../version'
import { type Client, connect, Unreachable } from './client'
import { runtime } from './runtime'

const START_MS = 10_000

/** The background core's program, next to the app's own. */
export const defaultScript = (): string => path.join(programDir(), 'ptyd.js')

/** Connect to the background core of `dir`; without one, start `script` as one first. */
export async function connectOrStart(dir: string, script: string): Promise<Client> {
  try {
    const client = await connect(dir)
    // One that an older Cosmo started makes way as soon as nothing runs in it.
    if (client.version === VERSION || !(await client.shutdown(true))) return client
  } catch (e) {
    if (!(e instanceof Unreachable)) throw e
  }
  await start(dir, script)
  return connect(dir)
}

/** Start the background core of `dir`; resolves when it can be connected to, also when another app was faster. */
async function start(dir: string, script: string): Promise<void> {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const { program, main } = await runtime(dir, script)
  // Its programs get their variables from the app that starts them; none of the app's own settings stay with it.
  const env = childEnv({ ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: null })
  const core = spawn(program, [main, dir], { cwd: dir, env, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    await ready(core, dir)
  } finally {
    core.stdout.destroy()
    core.stderr.destroy()
    core.unref()
  }
}

function ready(core: ChildProcess, dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let said = ''
    const fail = (why: string): void => reject(new Unreachable(why ? `the background core did not start: ${why}` : 'the background core did not start'))
    const timer = setTimeout(() => {
      core.kill('SIGKILL')
      fail('it took too long')
    }, START_MS)
    core.stdout!.once('data', () => {
      clearTimeout(timer)
      resolve()
    })
    core.stderr!.on('data', (text: Buffer) => (said = (said + text.toString()).slice(-2000)))
    core.once('error', (e) => {
      clearTimeout(timer)
      fail(e.message)
    })
    core.once('close', () => {
      clearTimeout(timer)
      // Two that start at once: the other one won.
      connect(dir).then(
        (client) => {
          client.close()
          resolve()
        },
        () => fail(said.trim())
      )
    })
  })
}
