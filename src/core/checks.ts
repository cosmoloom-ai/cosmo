import fsp from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Check } from './checks/command'
import { type Outcome, outcomeOf } from './checks/outcome'
import { capture, type Env, RunError } from './process'
import { shellCommand } from './shell_command'
import { reason } from './util/paths'

export { type Check, checksIn } from './checks/command'
export { nameOf, type Outcome, outcomeOf } from './checks/outcome'

/** `unknown`: it could not be run to its end; `failures` says why. */
export interface CheckResult extends Omit<Outcome, 'ok'> {
  command: string
  ok: boolean | 'unknown'
  /** Unix milliseconds when it began, and how long it took. */
  at: number
  ms: number
}

/** Longer than this somebody who waits for it had better not wait. */
const LIMIT_MS = 120_000
/** Of what a check prints, its end. */
const KEPT_BYTES = 1 << 20
/** No program waits for keys or for changes, and none paints. */
const QUIET: Env = { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' }

/** Names files as they are in the project: that is shorter, and what an agent calls them. Programs on Windows write its folder with `\` or `/`. */
const inProject = (printed: string, folder: string): string =>
  [`${pathToFileURL(folder).href}/`, `${folder}${path.sep}`, `${folder.replaceAll(path.sep, '/')}/`].reduce((text, front) => text.replaceAll(front, ''), printed)

/** Run a check in `folder`. `most`: characters of what went wrong. */
export async function runCheck(command: string, folder: string, { env, most, signal }: { env: Env; most: number; signal: AbortSignal }): Promise<CheckResult> {
  const [at, began] = [Date.now(), performance.now()]
  const ended = (outcome: Omit<CheckResult, 'command' | 'at' | 'ms'>): CheckResult => ({ command, at, ms: Math.round(performance.now() - began), ...outcome })
  try {
    const { success, stdout, stderr } = await capture(...shellCommand(command), { cwd: folder, env: { ...env, ...QUIET }, limit: LIMIT_MS, tail: KEPT_BYTES, signal })
    return ended(outcomeOf(inProject(`${stdout}\n${stderr}`, folder), success, most)!)
  } catch (e) {
    const why = e instanceof RunError && e.kind === 'timed_out' ? `stopped after ${LIMIT_MS / 1000} seconds` : reason(e)
    return ended({ ok: 'unknown', counts: '', failures: why })
  }
}

const LOCKS: [file: string, manager: string][] = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun run'], ['bun.lockb', 'bun run']]
/** What `npm init` writes. */
const NO_TESTS = /no test specified/

/** The tests a project names itself, where its files do; null: they do not. */
export async function namedTests(folder: string): Promise<Check | null> {
  const has = (file: string): Promise<boolean> => fsp.access(path.join(folder, file)).then(() => true, () => false)
  try {
    const { scripts } = JSON.parse(await fsp.readFile(path.join(folder, 'package.json'), 'utf8')) as { scripts?: { test?: unknown } }
    if (typeof scripts?.test !== 'string' || NO_TESTS.test(scripts.test) || /--watch\b/.test(scripts.test)) return null
    const locks = await Promise.all(LOCKS.map(([file]) => has(file)))
    return { command: `${LOCKS[locks.indexOf(true)]?.[1] ?? 'npm'} test`, whole: true }
  } catch {
    // Not that kind of project.
  }
  if (await has('Cargo.toml')) return { command: 'cargo test', whole: true }
  return (await has('go.mod')) ? { command: 'go test ./...', whole: true } : null
}

/** Of the checks somebody ran, the last one first: one that runs the tests, and one that looks at the types. */
export function mostTelling<T extends Pick<Check, 'command'>>(checks: readonly T[]): T[] {
  const first = (pattern: RegExp, not?: RegExp): T[] => checks.filter(({ command }) => pattern.test(command) && !not?.test(command)).slice(0, 1)
  return [...first(TYPES), ...first(TESTS, TYPES)]
}
const TYPES = /\b(?:tsc|vue-tsc|svelte-check|type-?check|types|mypy|pyright|cargo (?:check|clippy)|go vet)\b/
const TESTS = /test|vitest|jest|mocha|\bava\b|\btap\b|rspec|phpunit|pest|\btox\b|\bnox\b|verify/
