import os from 'node:os'
import { t } from '../i18n'
import { MODULES, PowerShell, quote } from '../powershell'
import { run } from '../process'
import { AFTER } from '../update/apply'

/** The integrity levels "high" and "system", which a program run as administrator has. */
const HIGH = /\bS-1-16-(12288|16384)\b/

let elevated: Promise<boolean | null> | null = null

/** Windows: whether Cosmo runs as administrator; null when that cannot be told, and elsewhere. */
export function isElevated(): Promise<boolean | null> {
  if (process.platform !== 'win32') return Promise.resolve(null)
  elevated ??= run('whoami', ['/groups', '/fo', 'csv', '/nh'], { cwd: os.tmpdir(), limit: 10_000 }).then((groups) => HIGH.test(groups), () => null)
  return elevated
}

/** Time to answer Windows' question. */
const ANSWER_MS = 120_000

/** Windows: start Cosmo again as administrator. Resolves once the new one starts, which waits for this one to quit. */
export async function relaunchElevated(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('not available on this system')
  const shell = new PowerShell(() => MODULES)
  try {
    await shell.run(`Start-Process -FilePath ${quote(process.execPath)} -ArgumentList '${AFTER}${process.pid}' -Verb RunAs`, ANSWER_MS)
  } catch (cause) {
    throw new Error(t('term.admin_cancelled'), { cause })
  } finally {
    shell.stop()
  }
}
