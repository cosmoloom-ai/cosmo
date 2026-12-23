// Makes the folders for the blind reviewers, one for each task and round. Starts no reviewer.
// node judge.mjs [--set final]    writes work/judge/<name>/ and, apart from it, work/judge-key.json
import { randomBytes, randomInt } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bench, copies, isMain, options, readJson, task, work, writeJson } from './lib/common.mjs'
import { allRuns, sides } from './lib/results.mjs'

const lockFile = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock)$/
const trace = /cosmo|claude|anthropic|codex|co-authored-by|\bmission\b|\bworktree\b/i

// A diff without what tells the sides apart. `seen` are lines a person should look at before a reviewer does.
export function anonymous(diff) {
  const seen = []
  const files = diff.split(/^(?=diff --git )/m).filter(Boolean).flatMap(part => {
    const path = /^diff --git a\/(.*) b\/\1$/m.exec(part)?.[1] ?? ''
    if (/(^|\/)\.(cosmo|claude)(\/|$)/.test(path)) return []
    if (lockFile.test(path)) return [`diff --git a/${path} b/${path}\n(lock file, left out)\n`]
    const clean = part.replace(/^index .*\n/m, '').replaceAll(copies, '').replaceAll(process.env.HOME ?? '\0', '~')
    seen.push(...clean.split('\n').filter(line => line.startsWith('+') && trace.test(line)).map(line => `${path}: ${line.slice(0, 200)}`))
    return [clean]
  })
  return { text: files.join(''), seen }
}

export function pairs(runs) {
  const found = new Map()
  for (const run of runs) if (!run.void) found.set(`${run.task} ${run.round}`, { ...found.get(`${run.task} ${run.round}`), [run.side]: run })
  return [...found.values()].filter(pair => sides.every(side => pair[side]))
}

if (isMain(import.meta)) {
  const { set } = options()
  const file = join(work, 'judge-key.json')
  const key = existsSync(file) ? readJson(file) : {}
  const known = new Set(Object.values(key).flatMap(one => [one[1], one[2]]))
  for (const pair of pairs(allRuns().filter(run => !set || run.set === set))) {
    if (known.has(pair.claude.name)) continue
    const name = randomBytes(4).toString('hex')
    const dir = join(work, 'judge', name)
    const order = randomInt(2) ? sides : sides.toReversed()
    mkdirSync(dir, { recursive: true })
    copyFileSync(join(task(pair.claude.task).dir, 'prompt.md'), join(dir, 'task.md'))
    copyFileSync(join(bench, 'sheet.md'), join(dir, 'sheet.md'))
    order.forEach((side, i) => {
      const { text, seen } = anonymous(readFileSync(join(pair[side].dir, 'diff.patch'), 'utf8'))
      writeFileSync(join(dir, `${i + 1}.diff`), text || '(no change)\n')
      for (const line of seen) console.warn(`${name}/${i + 1}.diff could give the side away: ${line}`)
    })
    key[name] = { task: pair.claude.task, round: pair.claude.round, 1: pair[order[0]].name, 2: pair[order[1]].name, sides: { 1: order[0], 2: order[1] } }
  }
  writeJson(file, key)
  console.log(`${Object.keys(key).length} folders in ${join(work, 'judge')}. Do not give ${file} to a reviewer.`)
}
