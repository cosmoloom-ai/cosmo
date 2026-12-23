import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { configDir } from '../core/config/dir'
import { logPath, logWarn, replaceFile } from '../core/store'
import { reason } from '../core/util/paths'
import type { CrashReport } from '../shared/crash'

const NAME = 'crash-report'
/** Lines of the log a report ends with. */
const LOG_TAIL = 120
/** The system writes its dump a little after we heard of the crash it belongs to. */
const SAME_MS = 15_000

const fileOf = (dir: string): string => path.join(dir, `${NAME}.txt`)

/** What a report says. The first line with `what:` and the one with `reason:` are read again for the window. */
export function reportText({ what, reason: why, version, log, time = new Date() }: Pick<CrashReport, 'what' | 'reason'> & { version: string; log: string; time?: Date }): string {
  const tail = log.trimEnd().split('\n').slice(-LOG_TAIL)
  return [
    'Cosmo crash report', '', `version: ${version}`, `system: ${os.type()} ${os.release()} ${os.arch()}`, `time: ${time.toISOString()}`, `what: ${what}`, `reason: ${why.replace(/\s*\n\s*/g, ' ')}`, '',
    `log (last ${tail.length} lines):`, ...tail, ''
  ].join('\n')
}

/** Writes a report, unless one still waits to be seen: the first says what began it. */
export function record(what: CrashReport['what'], why: string, version: string, dir = configDir()): void {
  logWarn(`crash (${what}): ${why}`)
  try {
    if (fs.existsSync(fileOf(dir))) return
    fs.mkdirSync(dir, { recursive: true })
    replaceFile(fileOf(dir), reportText({ what, reason: why, version, log: fs.readFileSync(logPath(), { encoding: 'utf8', flag: 'a+' }) }))
  } catch (e) {
    logWarn(`crash report: ${reason(e)}`)
  }
}

/** The report nobody has seen yet. */
export function pending(dir = configDir()): CrashReport | null {
  const file = fileOf(dir)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const line = (name: string): string => new RegExp(`^${name}: (.*)$`, 'm').exec(text)?.[1] ?? ''
  return { what: line('what') === 'window' ? 'window' : 'app', reason: line('reason'), file, text }
}

/** It was seen: it stays under a name of its own and is not offered again. */
export function dismiss(dir = configDir()): void {
  if (fs.existsSync(fileOf(dir))) fs.renameSync(fileOf(dir), path.join(dir, `${NAME}-${Math.floor(Date.now() / 1000)}.txt`))
}

/** Writes the report of a crash that ended Cosmo before it could write one: then the system left a dump, newer than every report. */
export function recordLast(dumps: string, version: string, dir = configDir()): void {
  const times = (folder: string, wanted: (name: string) => boolean, deep = false): number[] => {
    try {
      return fs.readdirSync(folder, { recursive: deep, encoding: 'utf8' }).filter(wanted).map((name) => fs.statSync(path.join(folder, name)).mtimeMs)
    } catch {
      return []
    }
  }
  const newest = Math.max(0, ...times(dumps, (name) => name.endsWith('.dmp'), true))
  const told = Math.max(0, ...times(dir, (name) => name.startsWith(NAME)))
  if (newest > told + SAME_MS) record('app', `the system ended it; its dump is in ${dumps}`, version, dir)
}
