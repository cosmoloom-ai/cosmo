import fs from 'node:fs'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { describe, expect, test } from 'vitest'
import { find, parse } from '../../src/cmd/command'
import { SECTIONS } from '../../src/cmd/table'
import { bundled } from '../../src/core/plugin_catalog'
import { checkManifest, Event, PluginManifest } from '../../src/core/plugins/manifest'

/** Agents do what Cosmo's skills say, so what they say has to be true of this Cosmo. */

const PLUGINS = path.join(import.meta.dirname, '../../resources/plugins')
const read = (file: string): string => fs.readFileSync(path.join(PLUGINS, file), 'utf8')
const files = fs.readdirSync(PLUGINS, { recursive: true, encoding: 'utf8' }).filter((file) => /(^|[\\/])(SKILL|references[\\/].+)\.md$/.test(file))

/** Every `cosmo …` a text shows: lines of code blocks, and code in a sentence. */
function commandsIn(text: string): string[] {
  const blocks = [...text.matchAll(/^```.*\n([^]*?)^```/gm)].flatMap(([, code]) => code!.split('\n'))
  const inline = [...text.replace(/^```.*\n[^]*?^```/gm, '').matchAll(/`([^`]+)`/g)].map(([, code]) => code!.replaceAll(/\s*\n\s*/g, ' '))
  return [...blocks, ...inline].flatMap((line) => /(?:^|\| )(cosmo [a-z].*)$/.exec(line.trim())?.[1] ?? [])
}

/** The words of a line as a shell gives them to the program; of what is optional all counts as given, `N` and `<i>` as numbers. */
const wordsOf = (line: string): string[] =>
  [...line.replace(/\s#\s.*$/, '').replaceAll(/[[\]]|(?<= )\|(?= )/g, '').matchAll(/"([^"]*)"|'([^']*)'|(<[^>]*>\S*)|(\S+)/g)]
    .filter(([word]) => !/^[….]+$/.test(word))
    .map(([, double, single, placeholder, word]) => double ?? single ?? placeholder ?? word!)
    // Every command takes it.
    .filter((word) => word !== '--json')
    .map((word) => (word === 'N' || word === '<i>' ? '1' : word))

/** What is wrong with a line. A command that is only named (`cosmo task`, `cosmo ask --wait`) may lack its words. */
function problem(line: string): string | null {
  const argv = wordsOf(line).slice(1)
  try {
    const found = find(SECTIONS, argv)
    const isNamed = found.args.every((arg) => /^--[a-z-]+$/.test(arg))
    try {
      parse(found)
    } catch (e) {
      if (!isNamed || !(e as Error).message.startsWith('usage: ')) throw e
    }
    return null
  } catch (e) {
    const { message } = e as Error
    return argv.length === 1 && message.startsWith('usage: ') ? null : `${line}\n   ${message.split('\n')[0]}`
  }
}

describe('the commands Cosmo’s skills show', () => {
  test.each(files)('%s', (file) => {
    expect(commandsIn(read(file)).map(problem).filter(Boolean)).toEqual([])
  })

  test('are found, and a wrong one is noticed', () => {
    expect(files.flatMap((file) => commandsIn(read(file))).length).toBeGreaterThan(100)
    expect(commandsIn('`cosmo done "x"` and\n```\ncosmo inbox   # read\nprintf x | cosmo linear connect\n```\n')).toEqual(['cosmo inbox   # read', 'cosmo linear connect', 'cosmo done "x"'])
    expect(problem('cosmo terminal wait <id> --for idle --quiet-ms 2000')).toBeNull()
    for (const wrong of ['cosmo terminal watch <id>', 'cosmo gate list --opened', 'cosmo frobnicate', 'cosmo spawn codex', 'cosmo ask --waiting']) expect(problem(wrong), wrong).toContain(wrong)
  })
})

describe('the plugin maker’s skill', () => {
  const skill = read('plugin-studio/skills/cosmo-plugin-maker/SKILL.md')
  const reference = read('references/plugin-manifest.md')

  test('shows a manifest that Cosmo takes without a note', () => {
    const manifest = PluginManifest.from(parseToml(/^```toml\n([^]*?)^```/m.exec(skill)![1]!))
    expect(checkManifest(manifest)).toEqual([])
    expect(manifest).toMatchObject({ skills: ['release-notes'], hooks: [{ event: 'task_done' }], actions: [{ id: 'notes', contexts: ['workspace'] }] })
  })

  test('names every event there is', () => {
    const table = reference.slice(reference.indexOf('## Events'), reference.indexOf('## What every command finds'))
    expect([...table.matchAll(/^\| `([\w.]+)` \|/gm)].map(([, name]) => name).sort()).toEqual([...Event.ALL].sort())
  })
})

test('every plugin says what it is for, and every skill when to use it', () => {
  const { plugins, skills } = bundled()
  const onDisk = files.filter((file) => file.endsWith('SKILL.md')).map((file) => path.basename(path.dirname(file)))
  expect(skills.map((s) => s.name).sort()).toEqual(onDisk.sort())
  for (const { id, name, description } of plugins) expect([name, description].every(Boolean), id).toBe(true)
  for (const { name, description, body } of skills) {
    expect(description, name).toMatch(/\bUse (only )?(when|before|at|if)\b/)
    // Agents read every description at every start.
    expect(description.length, name).toBeLessThan(500)
    expect(body.startsWith(`# ${name}\n`), name).toBe(true)
  }
})
