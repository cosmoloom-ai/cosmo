import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MethodError } from '../control_messages'
import * as home from '../home'
import { run, spawn, which } from '../process'
import { reason } from '../util/paths'

/** An offline device or a stuck adb server must not hold an agent's command, or the emulator pane, for good. */
export const LIMIT_MS = 10_000
const MAX_OUTPUT = 64 << 20

/** Where Android Studio puts its tools when nobody says otherwise. An app started from the desktop does not get `ANDROID_HOME`. */
const usualSdk = (): string => {
  if (process.platform === 'darwin') return path.join(home.dir(), 'Library/Android/sdk')
  return process.platform === 'win32' ? path.join(home.localAppData() ?? home.dir(), 'Android/Sdk') : path.join(home.dir(), 'Android/Sdk')
}

/** A program of Android's tools: from the folder they are in, or the PATH. */
function ofSdk(folder: string, name: string): string | null {
  const file = process.platform === 'win32' ? `${name}.exe` : name
  const sdks = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, usualSdk()].filter((dir): dir is string => !!dir)
  return sdks.map((sdk) => path.join(sdk, folder, file)).find((at) => fs.existsSync(at)) ?? which(name)
}

/** The `adb` to use, if there is one. */
export const adb = (): string | null => ofSdk('platform-tools', 'adb')
/** The program that runs Android's virtual devices, if there is one. */
export const emulatorProgram = (): string | null => ofSdk('emulator', 'emulator')

/** What `adb` answers, for one device or for all. */
export async function runAdb(serial: string | null, args: string[], limit = LIMIT_MS): Promise<Buffer> {
  const program = adb()
  if (!program) throw new MethodError('adb_unavailable', 'adb was not found (install Android platform-tools, or set ANDROID_HOME); Cosmo does not install it')
  try {
    return await alone(program, serial ? ['-s', serial, ...args] : args, limit)
  } catch (e) {
    throw new MethodError('adb_failed', reason(e))
  }
}

/** A command line for the device's own shell. */
export const adbShell = async (serial: string, command: string, limit?: number): Promise<string> =>
  (await runAdb(serial, ['shell', command], limit)).toString('utf8')

/**
 * Run a program and stop only itself at the limit. `run` stops all it started, and the first `adb` starts the server that
 * every device hangs on.
 */
function alone(program: string, args: string[], limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let complaint = ''
    let size = 0
    const fail = (why: string): void => {
      child.kill('SIGKILL')
      finish(new Error(why))
    }
    const timer = setTimeout(() => fail(`timed out after ${limit / 1000} s`), limit)
    const finish = (failure: Error | null): void => {
      clearTimeout(timer)
      // The server it left running may hold them open.
      child.stdout!.destroy()
      child.stderr!.destroy()
      if (failure) reject(failure)
      else resolve(Buffer.concat(out))
    }
    child.stdout!.on('data', (chunk: Buffer) => {
      out.push(chunk)
      if ((size += chunk.length) > MAX_OUTPUT) fail('it answered too much')
    })
    child.stderr!.setEncoding('utf8').on('data', (text: string) => (complaint = (complaint + text).slice(0, 10_000)))
    child.on('error', finish)
    child.on('exit', (code) => {
      const said = (): string => complaint.trim() || Buffer.concat(out).toString('utf8', 0, 10_000).trim() || `exit code ${code}`
      const done = (): void => finish(code === 0 ? null : new Error(said()))
      // What it wrote last is still on its way.
      const wait = setTimeout(done, 500)
      child.on('close', () => {
        clearTimeout(wait)
        done()
      })
    })
  })
}

let available: Promise<boolean> | null = null

/** Whether `xcrun simctl` works. Asked once: without the developer tools each `xcrun` is slow and may offer to install them. */
export function simctlAvailable(): Promise<boolean> {
  available ??= process.platform === 'darwin' ? simctl(['help']).then(() => true, () => false) : Promise.resolve(false)
  return available
}

/** Asks again: the developer tools may have been installed meanwhile. */
export function lookForSimctl(): Promise<boolean> {
  available = null
  return simctlAvailable()
}

export async function simctl(args: string[], limit = LIMIT_MS): Promise<string> {
  try {
    return await run('xcrun', ['simctl', ...args], { cwd: os.tmpdir(), limit })
  } catch (e) {
    throw new MethodError('simctl_failed', reason(e))
  }
}
