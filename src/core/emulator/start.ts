import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configDir } from '../config/dir'
import { slug } from '../model'
import { run, spawn } from '../process'
import { adbShell, emulatorProgram, LIMIT_MS, runAdb, simctl } from './tools'

/** Starting emulators: Android's virtual devices with the SDK's `emulator`, iOS simulators with `simctl`. */

/** The names of the virtual devices made in Android Studio; none without its tools. */
export async function virtualDevices(): Promise<string[]> {
  const program = emulatorProgram()
  if (!program) return []
  const said = await run(program, ['-list-avds'], { cwd: os.tmpdir(), limit: LIMIT_MS }).catch(() => '')
  // It mixes notes about itself in: `INFO    | Storing crashdata in …`.
  return said.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^[\w.-]+$/.test(line))
}

/** Which virtual device runs under a serial; null while it does not say. */
export async function virtualName(serial: string): Promise<string | null> {
  const said = await runAdb(serial, ['emu', 'avd', 'name']).catch(() => null)
  return said?.toString('utf8').split(/\r?\n/)[0]?.trim() || null
}

/** Its system has started; until then it takes no touches. */
export const isUp = async (serial: string): Promise<boolean> => (await adbShell(serial, 'getprop sys.boot_completed').catch(() => '')).trim() === '1'

/**
 * Starts a virtual device. It goes on when Cosmo ends, as one started from Android Studio does. `ended`: when it stops by itself
 * soon, what it said last.
 */
export function startVirtual(name: string): { ended: Promise<string> } {
  const log = path.join(configDir(), 'emulator', `${slug(name)}.log`)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  const out = fs.openSync(log, 'w')
  try {
    // A file and no pipe: a pipe would break when Cosmo ends, and the emulator with it.
    const child = spawn(emulatorProgram()!, ['-avd', name], { cwd: os.tmpdir(), stdio: ['ignore', out, out] })
    child.unref()
    return {
      ended: new Promise((done) => {
        child.once('error', (error) => done(error.message))
        child.once('exit', () => done(lastWords(fs.readFileSync(log, 'utf8'))))
      })
    }
  } finally {
    fs.closeSync(out)
  }
}

/** The line that says why: the last error, else the last line. */
export function lastWords(log: string): string {
  const lines = log.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const last = lines.findLast((line) => /^(ERROR|FATAL|PANIC)\b/i.test(line)) ?? lines.at(-1) ?? ''
  return last.replace(/^(ERROR|FATAL)\s*\|\s*/i, '')
}

/** Starts an iOS simulator, without its window. The first start after an update takes long. */
export const boot = async (id: string): Promise<void> => void (await simctl(['boot', id], LIMIT_MS * 12))

/** Shows a simulator in Apple's own window, which takes touches. */
export const showSimulator = async (id: string): Promise<void> => void (await run('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', id], { cwd: os.tmpdir(), limit: LIMIT_MS }))
