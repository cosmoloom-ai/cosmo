/** A command that says whether a project works: its tests, its types, its lint rules, its build. */
export interface Check {
  /** As it is run in the folder of the project. */
  command: string
  /** It looks at everything, not at one file or one test. */
  whole: boolean
}

/** The checks in a command line, and whether the line's own success is theirs too. */
export interface ChecksIn {
  checks: Check[]
  tells: boolean
}

const RUNNERS = /^(?:(?:npx|bunx|uvx)(?: -y| --yes| --no-install)*|(?:pnpm|yarn|npm) (?:exec|dlx|x)(?: --)?|(?:uv|poetry|pipenv|pdm|hatch) run|bundle exec|python3? -m|node(?: --[\w=-]+)* (?:\.\/)?node_modules\/\.bin\/|(?:\.\/)?node_modules\/\.bin\/|(?:\.\/)?vendor\/bin\/|\.?\/?(?:\.venv|venv)\/bin\/(?:python3? -m )?|corepack) ?/
/** What a script of a project is called when it checks something. */
const SCRIPT = String.raw`(?:test|tests|check|lint|typecheck|type-check|types|tsc|build|verify|ci)(?:[:._-][\w:.-]+)?`
const CHECKS = [
  new RegExp(String.raw`^(?:npm|pnpm|yarn|bun) (?:run |run-script )?(?:-s |--silent )?${SCRIPT}(?= |$)`),
  new RegExp(String.raw`^(?:make|just|task|rake|composer|(?:bin\/)?rails|mix) (?:run )?${SCRIPT}(?= |$)`),
  /^(?:npm t|npm tst|vitest|jest|mocha|ava|tap|playwright test|cypress run|tsc|vue-tsc|svelte-check|eslint|oxlint|biome (?:check|lint|ci)|prettier (?:--check|-c)|stylelint)(?= |$)/,
  /^(?:node|tsx)(?: --[\w=./-]+)*? --test(?= |$)/,
  /^(?:deno (?:test|check|lint)|pytest|py\.test|unittest|mypy|pyright|ruff check|flake8|pylint|tox|nox|(?:\S*\/)?manage\.py test)(?= |$)/,
  /^(?:cargo (?:\+\S+ )?(?:test|nextest run|check|clippy|build)|go (?:test|vet|build)|golangci-lint run|zig build(?: test)?|ctest|swift (?:test|build))(?= |$)/,
  /^(?:(?:\.\/)?(?:gradlew|mvnw)|gradle|mvn|dotnet)(?: -\S+)* (?:\S+:)?(?:test|check|build|verify|compile)(?= |$)/,
  /^(?:rspec|minitest|rubocop|phpunit|pest|phpstan|flutter (?:test|analyze)|dart (?:test|analyze))(?= |$)/
]

/** These pick some of the tests. */
const PICKS = /^(?:-t|-k|-g|-run|-only|--grep|--filter|--testNamePattern|--testPathPattern|--test-name-pattern|--test-only|--only|--related|--changed|--onlyChanged|--lf|--last-failed|--tests)(?:=|$)/
/** It does not come to an end by itself, or changes files. */
const STAYS = /^(?:-w|--watch|--watchAll|--ui|--fix|--write|-u|--update|--updateSnapshot|--inspect(?:-brk)?|--help|--version|-h|-v|--listTests|--init)(?:=|$)/
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|php|java|kt|swift|dart|exs?)(?:::.*|:\d+)?$/
/** Characters that make a part of a line more than one plain command. */
const SCRIPTED = /[`$(){}<]|\\$/

/** The checks an agent ran with `line`. `root`: the folder of the project; `line` ran in `cwd` below it. */
export function checksIn(line: string, root = ''): ChecksIn {
  const parts = split(line)
  const checks: Check[] = []
  let folder = ''
  let last = -1
  for (const [i, { text }] of parts.entries()) {
    const to = /^cd (?:"([^"]+)"|'([^']+)'|(\S+))$/.exec(text)
    if (to) {
      const into = below(folder, to[1] ?? to[2] ?? to[3]!, root)
      // It works somewhere else from here on.
      if (into === null) break
      folder = into
      continue
    }
    const check = checkOf(text, folder)
    if (!check) continue
    checks.push(check)
    last = i
  }
  // After a pipe or a `;` the line's success is that of what came last.
  const rest = parts.slice(Math.max(0, parts.findIndex(({ text }) => checkOf(text, '') !== null)))
  return { checks, tells: last === parts.length - 1 && rest.slice(0, -1).every(({ then }) => then === '&&') }
}

function checkOf(text: string, folder: string): Check | null {
  // Cut off, as long lines are in a chat.
  if (text.endsWith('…')) return null
  const plain = text
    .replace(/^(?:\w+=(?:"[^"]*"|'[^']*'|\S*) +)+/, '')
    .replace(/^(?:time|env|nice|timeout(?: -\S+)* \d+[smh]?) +/, '')
    .replace(/ *\d?(?:>&|&>|>)>? *(?:&?\d|\S+)/g, '')
    .trim()
  if (!plain || SCRIPTED.test(plain)) return null
  const core = plain.replace(RUNNERS, '')
  const found = CHECKS.map((one) => one.exec(core)?.[0]).find(Boolean)
  if (!found) return null
  const args = words(core.slice(found.length))
  if (args.some((arg) => STAYS.test(arg))) return null
  return { command: folder ? `cd ${/\s/.test(folder) ? `"${folder}"` : folder} && ${plain}` : plain, whole: isWhole(found, args) }
}

function isWhole(program: string, args: string[]): boolean {
  if (args.some((arg) => PICKS.test(arg))) return false
  return args.every((arg, i) => {
    if (arg.startsWith('-') || arg === 'run' || arg === '.' || arg === './...' || arg.includes('*')) return true
    if (SOURCE.test(arg) && !/\.config\.[cm]?[jt]s$/.test(arg)) return false
    // The value of an option, a folder of tests, a second goal of a build.
    return /^-./.test((args[i - 1] ?? '').replace(/^--$/, '')) || /^(?:\.\/)?(?:tests?|specs?|__tests__|src|lib|app)\/?$/.test(arg) || /^(?:make|just|task|gradle|mvn|\.?\/?(?:gradlew|mvnw))\b/.test(program)
  })
}

/** Where `cd to` leads from `folder`, seen from the root of the project; null: out of it. */
function below(folder: string, to: string, root: string): string | null {
  const path = to.replaceAll('\\', '/').replace(/\/+$/, '')
  const base = root.replaceAll('\\', '/').replace(/\/+$/, '')
  if (/^(?:\/|~|[A-Za-z]:|\$)/.test(path) || to === '/') {
    if (!base || (path !== base && !path.startsWith(`${base}/`))) return null
    return path.slice(base.length + 1)
  }
  const parts = folder ? folder.split('/') : []
  for (const part of path.split('/')) {
    if (part === '..' && parts.pop() === undefined) return null
    if (part && part !== '.' && part !== '..') parts.push(part)
  }
  return parts.join('/')
}

const words = (text: string): string[] => Array.from(text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g), ([, a, b, c]) => a ?? b ?? c!)

/** The commands of a line, each with what stands after it. */
function split(line: string): { text: string; then: string }[] {
  const parts: { text: string; then: string }[] = []
  let [text, quote] = ['', '']
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote) {
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") quote = c
    else {
      const then = /^(?:&&|\|\||\|&?|;|\n|&(?![>\d]))/.exec(line.slice(i))?.[0]
      // `2>&1`, `&>file`
      if (then && !(then === '&' && line[i - 1] === '>')) {
        parts.push({ text: text.trim(), then })
        text = ''
        i += then.length - 1
        continue
      }
    }
    text += c
  }
  parts.push({ text: text.trim(), then: '' })
  return parts.filter((part) => part.text)
}
