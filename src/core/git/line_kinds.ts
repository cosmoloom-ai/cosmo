/* What changed lines belong to, told by the path of their file. Runs without Node. */

export interface Lines {
  added: number
  removed: number
}

/** A branch's changes, and how much of them is tests and generated files. */
export interface LineTotals {
  total: Lines
  tests: Lines
  generated: Lines
}

export const LineTotals = {
  /** What is neither test nor generated. */
  source: ({ total, tests, generated }: LineTotals): Lines => ({
    added: total.added - tests.added - generated.added,
    removed: total.removed - tests.removed - generated.removed
  })
}

/** Folders whose content is made by tools. */
const GENERATED_DIRS = new Set(['__generated__', '__pycache__', '.next', '.nuxt', 'coverage', 'dist', 'generated', 'node_modules', 'vendor'])
const LOCK_FILES = new Set([
  'bun.lock', 'bun.lockb', 'cargo.lock', 'composer.lock', 'flake.lock', 'gemfile.lock', 'go.sum', 'gradle.lockfile', 'mix.lock', 'npm-shrinkwrap.json', 'package-lock.json',
  'packages.lock.json', 'pipfile.lock', 'pnpm-lock.yaml', 'poetry.lock', 'pubspec.lock', 'uv.lock', 'yarn.lock'
])
const GENERATED_NAMES = [
  /\.(snap|min\.(js|css|mjs)|(js|css|mjs)\.map|g\.dart|freezed\.dart)$/,
  /.\.(generated|designer|gen)\.[^.]*$/,
  /_(generated|gen)\.[^.]*$/,
  // Protocol buffer output: `x.pb.go`, `x_pb2.py`.
  /[._](pb|pb2|pb2_grpc)\./
]
const TEST_DIRS = new Set(['__mocks__', '__snapshots__', '__tests__', 'cypress', 'e2e', 'spec', 'test', 'tests', 'testdata'])
const TEST_NAMES = [/.\.(test|spec)\.[^.]*$/, /[_-](tests?|specs?)\.[^.]*$/, /^test_[^.]*\.py$/, /^(conftest|tests)\.py$/, /\.snap$/]
/** `LoginTest.java`; case matters: `Contest.java` is no test. */
const TEST_CLASS = /(Test|Tests|Spec)\.(java|kts?|scala|groovy|cs|swift|php|rb)$/

function parts(file: string): { dirs: string[]; name: string } {
  const segments = file.split(/[/\\]/)
  return { name: segments.pop()!, dirs: segments.map((d) => d.toLowerCase()) }
}

/** Lock files, build output, snapshots and generated code, told by their path. */
export function isGeneratedPath(file: string): boolean {
  const { dirs, name } = parts(file)
  const lower = name.toLowerCase()
  return dirs.some((d) => GENERATED_DIRS.has(d)) || LOCK_FILES.has(lower) || GENERATED_NAMES.some((re) => re.test(lower))
}

export function isTestPath(file: string): boolean {
  const { dirs, name } = parts(file)
  return dirs.some((d) => TEST_DIRS.has(d)) || TEST_NAMES.some((re) => re.test(name.toLowerCase())) || TEST_CLASS.test(name)
}

/** The sums over `files`; a generated file never also counts as a test. */
export function sumLineTotals(files: readonly (Lines & { path: string })[]): LineTotals {
  const totals: LineTotals = { total: { added: 0, removed: 0 }, tests: { added: 0, removed: 0 }, generated: { added: 0, removed: 0 } }
  for (const { path, added, removed } of files) {
    const share = isGeneratedPath(path) ? totals.generated : isTestPath(path) ? totals.tests : null
    for (const sum of share ? [totals.total, share] : [totals.total]) {
      sum.added += added
      sum.removed += removed
    }
  }
  return totals
}
