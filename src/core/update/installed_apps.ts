import path from 'node:path'
import * as process_ from '../process'
import { logWarn } from '../store'
import { reason } from '../util/paths'

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
const LIMIT_MS = 10_000

const reg = (...args: string[]): Promise<string> =>
  process_.run(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), args, { cwd: process.env.SystemRoot ?? 'C:\\', limit: LIMIT_MS })

/** Windows' list of installed apps shows the version its setup put in; one not made by the setup has no entry. */
export async function setVersion(install: string, version: string): Promise<void> {
  try {
    const entry = entryOf(await reg('query', KEY, '/s', '/v', 'UninstallString').catch(() => ''), install)
    if (entry) await reg('add', entry, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f')
  } catch (e) {
    logWarn(`update: the version in Installed Apps stays the old one: ${reason(e)}`)
  }
}

/** The key whose uninstaller lies in the install, in what `reg query` lists: a key's line, then its values indented. */
export function entryOf(listed: string, install: string): string | null {
  let key: string | null = null
  for (const line of listed.split(/\r?\n/)) {
    if (line.startsWith('HKEY_')) key = line.trim()
    else if (line.toLowerCase().includes(`${install.toLowerCase()}\\`)) return key
  }
  return null
}
