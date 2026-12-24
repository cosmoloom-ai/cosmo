/** What came of a check. */
export interface Outcome {
  ok: boolean
  /** `48 passed, 2 failed`; empty: it does not say. */
  counts: string
  /** What it prints about what went wrong, without the rest; empty when nothing did. */
  failures: string
}

// eslint-disable-next-line no-control-regex
const CONTROL = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\r(?!\n)|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g
/** Lines about what is fine, and what says nothing: `✓ adds up`, `test a ... ok`, `> app@1.0.0 test`, the insides of a test runner. */
const FINE = /^\s*(?:[✓✔√]|ok \d+\b|PASS\b|--- PASS|=== (?:RUN|PAUSE|CONT)|npm (?:notice|warn)|> \S+@\S* |> \S+$|RUN\s+v\d|▶)|\.\.\. ok$|::\S+ PASSED\b|^\W*(?:tests|suites|pass|cancelled|skipped|todo|duration_ms) [\d.]+$|^\s+at .*(?:\(node:|\bnode:internal\/|[\\/]node_modules[\\/])/i
const WRONG = /^\s*(?:[✗✘×✖❯●]\s|not ok\b|FAIL(?:ED)?\b|--- FAIL|E\s{2,}|error\b|Traceback\b|panicked\b|thread '.*' panicked)|\berror(?:\[\w+\])?:|\berror TS\d+|\b\w*(?:Error|Exception)\b:|\bFAILED\b|\bundefined: |^\s+\d+:\d+\s+error\b/i

/** In the summary at the end; or on a line of its own, wherever that is. */
const PASSED = [/(?:^|[^\d.])(\d+) (?:pass(?:ed|ing|es)?|ok)\b/i, /^\W*pass (\d+)$/]
const FAILED = [/(?:^|[^\d.])(\d+) (?:fail(?:ed|ing|ures?)?|errors?|problems?)\b/i, /^\W*fail (\d+)$/]
const ALL_WELL = /^(?:ok\s|OK\b)|\ball checks passed\b|\bno issues found\b|\bno (?:errors|problems)\b|\bbuild (?:success|succeeded)\b|\bBUILD SUCCESSFUL\b/im

/**
 * What a check came to. `succeeded`: how its program ended; null when that is not known, as after a pipe. Null when what it printed does not
 * tell it either.
 */
export function outcomeOf(output: string, succeeded: boolean | null, most: number): Outcome | null {
  const lines = output.replace(CONTROL, '').split(/\r?\n/).map((line) => line.trimEnd())
  const [passed, failed] = [lastCount(lines, PASSED), lastCount(lines, FAILED)]
  const wrong = lines.some((line) => !FINE.test(line) && WRONG.test(line) && !/\b0 (?:errors?|fail)/i.test(line))
  const ok = succeeded ?? ((failed ?? 0) > 0 || (failed === null && wrong) ? false : passed !== null || failed === 0 || ALL_WELL.test(output) ? true : null)
  if (ok === null) return null
  const counts = [passed !== null ? `${passed} passed` : '', !ok && failed ? `${failed} failed` : ''].filter(Boolean).join(', ')
  return { ok, counts, failures: ok ? '' : failuresIn(lines, most) }
}

/** The number a summary gives; where every part of a project has one (`test result: ok. 5 passed`), their sum. */
function lastCount(lines: string[], [summed, alone]: RegExp[]): number | null {
  const numbers = (list: string[], pattern = summed!): number[] => list.flatMap((line) => pattern.exec(line)?.slice(1).map(Number) ?? [])
  const own = numbers(lines, alone).at(-1)
  if (own !== undefined) return own
  const each = numbers(lines.filter((line) => line.startsWith('test result:')))
  if (each.length > 0) return each.reduce((a, b) => a + b, 0)
  // A test can be called `takes 2 errors`: a summary comes at the end.
  return numbers(lines.filter((line) => line.trim() && !FINE.test(line)).slice(-15)).at(-1) ?? null
}

/** Around a line about something wrong. */
const [BEFORE, AFTER] = [1, 7]

function failuresIn(all: string[], most: number): string {
  const lines: string[] = []
  const seen = new Set<string>()
  for (const line of all) {
    if (FINE.test(line)) continue
    // Many programs say each failure twice, or draw rules.
    const isRule = /^\s*[⎯─━=_*-]{5,}/.test(line)
    const key = line.trim()
    if (isRule || (key === '' && lines.at(-1) === '') || (key.length > 12 && seen.has(key))) continue
    seen.add(key)
    lines.push(line.length > 400 ? `${line.slice(0, 400)}…` : line)
  }
  const whole = lines.join('\n').trim()
  if (whole.length <= most) return whole

  const keep = new Set<number>()
  let left = most
  const take = (at: number): boolean => {
    if (keep.has(at) || at < 0 || at >= lines.length) return true
    left -= lines[at]!.length + 1
    if (left < 0) return false
    keep.add(at)
    return true
  }
  // First every failure by its name, then what is told about each.
  const wrong = lines.flatMap((line, i) => (WRONG.test(line) ? [i] : []))
  if (wrong.every(take)) for (let step = -BEFORE; step <= AFTER; step++) if (!wrong.every((at) => take(at + step))) break
  if (keep.size === 0) return `…${whole.slice(-most)}`
  const parts: string[] = []
  let last = -1
  for (const at of [...keep].sort((a, b) => a - b)) {
    if (at > last + 1) parts.push('…')
    parts.push(lines[at]!)
    last = at
  }
  if (last < lines.length - 1) parts.push('…')
  return parts.join('\n').trim()
}

/** The line that names a failure best: to find it again. */
export function nameOf(failures: string): string {
  const lines = failures.split('\n').map((line) => line.trim()).filter((line) => line && line !== '…')
  return (lines.find((line) => /\b(?:\w*(?:Error|Exception)\b|error)\b.*:|error TS\d+/i.test(line)) ?? lines.find((line) => WRONG.test(line)) ?? lines[0] ?? '').slice(0, 200)
}
