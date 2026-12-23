import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import * as plugins from '../../src/core/plugins'
import * as skills from '../../src/core/skills'
import { Store } from '../../src/core/store'
import { useTemp } from './util/temp'

const { Skill } = skills
const unix = process.platform !== 'win32'
const temp = useTemp()
const { at, write, read } = temp

let store: Store
beforeEach(() => {
  store = new Store(at('project'))
  store.ensure()
})

const own = { kind: 'workspace' } as const
const skill = (name: string, description: string, body = 'Body'): skills.Skill => ({ name, description, short: description, body, source: own, references: [], dir: null })
const parsed = (text: string, folder = 'folder') => Skill.parse(text, own, folder)
/** The front matter as an agent's YAML reader sees it. */
const frontOf = (markdown: string) => parse(/^---\n([^]*?)\n---/.exec(markdown)![1]!) as Record<string, unknown>
const mine = (...names: string[]) => path.join(store.skillsDir(), 'mine', ...names)

describe('front matter', () => {
  it.each([
    'does x', 'Use it: always', 'ends with:', '- a dash', 'yes', '1.5', '0x1f', '.inf', '2024-01-01', 'a # not a comment', '"quoted" and \'single\'', 'plain words, commas (and parens)',
    'two\nlines', 'Türkçe: ğüş', '', '@at', '~',
  ])('writes %j as valid YAML, and reads it back', (description) => {
    const text = Skill.toMarkdown(skill('x', description))
    expect(frontOf(text)).toEqual({ name: 'x', description })
    expect(parsed(text)).toMatchObject({ name: 'x', description, body: 'Body\n' })
  })

  it('leaves safe text plain', () => {
    expect(Skill.toMarkdown(skill('x', 'does x'))).toBe('---\nname: x\ndescription: does x\n---\n\nBody\n')
  })

  it.each([
    ['quotes', '---\nname: \'my-skill\'\ndescription: "Use it: when \\"x\\""\n---\nBody', { name: 'my-skill', description: 'Use it: when "x"' }],
    ['no valid YAML: line by line, still without quotes', "---\nname: x\ndescription: 'it''s: fine'\nrefs: [\n---\n", { description: "it's: fine" }],
    ['folded text and a list', '---\nname: x\ndescription: >\n  first line\n  second line\nreferences:\n  - a\n  - b\n---\nBody', { description: 'first line second line', references: ['a', 'b'] }],
    ['an unquoted colon', '---\nname: x\ndescription: Does: things, a lot\nreferences: a, b\n---\nBody', { description: 'Does: things, a lot', references: ['a', 'b'] }],
    ['folded text in no valid YAML', '---\nname: x\ndescription: >\n  first: line\n  second\nrefs: [\n---\n', { description: 'first: line second' }],
    ['a nested name, which is another thing', '---\nname: x\nmeta:\n  name: other\ndescription: a: b\n---\n', { name: 'x', description: 'a: b' }],
    ['a byte-order mark and Windows line ends', '\uFEFF---\r\nname: x\r\ndescription: d\r\n---\r\n\r\nBody\r\n', { name: 'x', description: 'd', body: 'Body\r\n' }],
    ['none', '# Just text\n', { name: 'folder', description: '', body: '# Just text\n' }],
  ])('reads %s', (_, text, expected) => {
    expect(parsed(text)).toMatchObject(expected)
  })

  it.each(['', '""', '..', '../..', 'a/b', 'a\\b', '.', '.hidden', 'Upper', 'has space', 'x'.repeat(65)])('a name that is no folder name (%j) gives way to the folder’s', (bad) => {
    expect(parsed(`---\nname: ${bad}\ndescription: d\n---\n`, 'my-folder').name).toBe('my-folder')
    expect(skills.validName(bad)).toBe(false)
  })

  it('takes names that are', () => {
    for (const good of ['a', '0x', 'my.skill_v2-1', 'x'.repeat(64)]) expect(skills.validName(good)).toBe(true)
    expect(skills.validName('-x')).toBe(false)
  })
})

describe('the workspace’s skills', () => {
  it('deleting takes the folder a skill was read from, and refuses a name that is a path', async () => {
    const folder = path.dirname(write(path.join(store.skillsDir(), 'folder-name', 'SKILL.md'), '---\nname: named\ndescription: d\n---\nBody'))
    const keep = write(path.join(store.skillsDir(), 'keep.md'), 'not a skill')
    for (const bad of ['', '.', '..', '../..', 'missing', 'folder-name']) await expect(skills.deleteWorkspaceSkill(store, bad)).rejects.toThrow('no workspace skill')
    expect(fs.existsSync(folder)).toBe(true)
    await skills.deleteWorkspaceSkill(store, 'named')
    expect([fs.existsSync(folder), read(keep)]).toEqual([false, 'not a skill'])
  })

  it('saving makes a folder name of the name, and refuses one of Cosmo’s own', () => {
    expect(skills.saveWorkspaceSkill(store, 'My Skill', 'Use: often', 'Body')).toBe('my-skill')
    expect(skills.workspace(store)).toMatchObject([{ name: 'my-skill', description: 'Use: often', body: 'Body\n' }])
    expect(() => skills.saveWorkspaceSkill(store, 'cosmo-uml', 'd', 'b')).toThrow('one of Cosmo')
    // A name that is a path becomes a folder's name.
    const names = ['..', '../../up'].map((name) => skills.saveWorkspaceSkill(store, name, 'd', 'b'))
    expect(names.every(skills.validName)).toBe(true)
    expect(fs.readdirSync(store.skillsDir()).sort()).toEqual(['my-skill', ...names].sort())
  })

  it('an edit is written where the skill was read, and keeps what else its front matter says', () => {
    const file = write(path.join(store.skillsDir(), 'other-folder', 'SKILL.md'), '---\nname: named\ndescription: old\nallowed-tools: Bash # mine\n---\nOld\n')
    skills.saveWorkspaceSkill(store, 'named', 'new: one', 'New')
    expect(read(file)).toBe('---\nname: named\ndescription: "new: one"\nallowed-tools: Bash # mine\n---\n\nNew\n')
    expect(fs.readdirSync(store.skillsDir())).toEqual(['other-folder'])
  })

  it('saving writes over no other skill, and over no text it cannot read', () => {
    const other = write(path.join(store.skillsDir(), 'taken', 'SKILL.md'), '---\nname: named\ndescription: d\n---\nMine')
    expect(() => skills.saveWorkspaceSkill(store, 'taken', 'd', 'b')).toThrow('holds another skill')
    expect(read(other)).toContain('Mine')
    const old = mine('SKILL.md')
    fs.mkdirSync(path.dirname(old), { recursive: true })
    fs.writeFileSync(old, Buffer.from('---\nname: mine\ndescription: d\n---\nd\xe9j\xe0', 'latin1'))
    const before = fs.readFileSync(old)
    expect(() => skills.saveWorkspaceSkill(store, 'mine', 'd', 'b')).toThrow('not UTF-8')
    expect(fs.readFileSync(old)).toEqual(before)
  })

  it.runIf(unix)('saving one that is a link writes where it leads', () => {
    const real = write(at('dotfiles', 'SKILL.md'), '---\nname: mine\ndescription: d\n---\nOld')
    fs.mkdirSync(path.dirname(mine('SKILL.md')), { recursive: true })
    fs.symlinkSync(real, mine('SKILL.md'))
    skills.saveWorkspaceSkill(store, 'mine', 'd', 'New')
    expect([fs.readlinkSync(mine('SKILL.md')), read(real)]).toEqual([real, expect.stringContaining('New')])
  })

  it('syncing never rewrites them, and takes all their files but links', async () => {
    const text = '---\nname: mine\ndescription: >\n  Two lines: of text\n  here.\nallowed-tools: Bash\nreferences: diagram-format\n---\nBody\n'
    write(mine('SKILL.md'), text)
    write(mine('references', 'diagram-format.md'), 'my own reference')
    fs.mkdirSync(mine('scripts'))
    fs.writeFileSync(mine('scripts', 'run.sh'), Buffer.from([0, 159, 146, 150]))
    if (unix) fs.symlinkSync(at('project', '.cosmo'), mine('escape'))
    const active = plugins.activeSkills(store)
    const found = active.find((s) => s.name === 'mine')!
    expect(found.description).toBe('Two lines: of text here.')
    await skills.sync(store, at('project'), active)
    expect([read(mine('SKILL.md')), read(mine('references', 'diagram-format.md'))]).toEqual([text, 'my own reference'])
    const files = await skills.files(found)
    expect(files.map((f) => f.path)).toEqual(['SKILL.md', 'references/diagram-format.md', 'scripts/run.sh'])
    expect(files[1]!.data.toString()).toBe('my own reference')
    expect([...files[2]!.data]).toEqual([0, 159, 146, 150])
  })
})

describe('Cosmo’s own', () => {
  it('have their references', () => {
    expect(skills.builtIn().some((s) => s.name === 'cosmo-protocol')).toBe(true)
    for (const s of skills.builtIn()) {
      expect(s.body.trim(), s.name).not.toBe('')
      for (const name of s.references) expect(skills.reference(name), `${s.name}: ${name}`).toBeTruthy()
    }
  })

  it('are written when a workspace opens, and only when they differ', async () => {
    await skills.installBuiltIns(store, skills.builtIn())
    const file = path.join(store.skillsDir(), 'cosmo-uml', 'references', 'diagram-format.md')
    fs.utimesSync(file, 1, 1)
    await skills.installBuiltIns(store, skills.builtIn())
    expect(fs.statSync(file).mtimeMs).toBe(1000)
    expect(skills.workspace(store)).toEqual([])
  })
})

describe('the list an agent gets with every task', () => {
  const md = (short: string, description: string) => parsed(`---\nname: a\ndescription: ${description}\n${short}---\n`).short

  it('says in a few words what a skill is for: the author’s own, or the start of the description', () => {
    expect(md('metadata:\n  short-description: draw it\n', 'Draw a thing. Use when asked.')).toBe('draw it')
    expect(md('', 'Draw a v1.2 thing. Use when asked.')).toBe('Draw a v1.2 thing')
    expect(md('', 'word '.repeat(60))).toMatch(/^(word ){20,}word…$/)
  })

  it('names the folder once, and only what lies elsewhere by its path', () => {
    const list = skills.listing([skill('one', 'first'), skill('two', 'second'), skill('far', 'third')], ({ name }) => (name === 'far' ? '/plugin/far.md' : `C:\\shop\\skills\\${name}\\SKILL.md`))
    expect(list).toContain('`C:\\shop\\skills/<name>/SKILL.md`')
    expect(list).toContain('\n- one: first\n- two: second\n- far: third (`/plugin/far.md`)\n')
  })

  it('stays short with every skill of Cosmo: it is paid for with each of them', () => {
    const all = skills.builtIn()
    for (const { name, short } of all) expect(short.length, name).toBeLessThan(75)
    expect(skills.listing(all, (one) => Skill.pathHint(one, at('project'))).length).toBeLessThan(2_000)
  })
})

describe('the project’s files', () => {
  const instructions = () => ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].map((name) => at('project', name))

  it('get a block of Cosmo’s own; the rest, line ends and links stay', async () => {
    write(at('project', 'CLAUDE.md'), '# Mine\r\n')
    if (unix) fs.symlinkSync('CLAUDE.md', at('project', 'GEMINI.md'))
    await skills.writeProjectFiles(store, at('project'), skills.builtIn())
    const text = read(at('project', 'CLAUDE.md'))
    expect(text.startsWith('# Mine\r\n')).toBe(true)
    expect(text).toContain('`.cosmo/skills/<name>/SKILL.md`')
    expect(text).toContain('- cosmo-uml: draw UML diagrams\r\n')
    expect(text.replaceAll('\r\n', '')).not.toContain('\n')
    if (unix) expect(fs.lstatSync(at('project', 'GEMINI.md')).isSymbolicLink()).toBe(true)
    await skills.writeProjectFiles(store, at('project'), skills.builtIn())
    expect(read(at('project', 'CLAUDE.md'))).toBe(text)
  })

  it('only those that have the block follow when what is on changes', async () => {
    const file = write(at('project', 'CLAUDE.md'), '# Mine\n')
    await skills.writeProjectFiles(store, at('project'), [], 'present')
    expect(read(file)).toBe('# Mine\n')
    expect(fs.existsSync(at('project', 'AGENTS.md'))).toBe(false)
    await skills.writeProjectFiles(store, at('project'), [])
    await skills.writeProjectFiles(store, at('project'), skills.builtIn(), 'present')
    for (const name of instructions()) expect(read(name)).toContain('cosmo-uml')
  })

  it('one that is not UTF-8 text is never written over', async () => {
    const bytes = Buffer.from('caf\xe9', 'latin1')
    fs.writeFileSync(at('project', 'AGENTS.md'), bytes)
    await expect(skills.writeProjectFiles(store, at('project'), [])).rejects.toThrow('not UTF-8')
    expect(fs.readFileSync(at('project', 'AGENTS.md'))).toEqual(bytes)
  })

  it('name a skill from outside the project by its copy in it, never by a path of this computer', async () => {
    const dir = path.dirname(write(temp.home('plugin', 'skills', 'far', 'SKILL.md'), '---\nname: far\ndescription: d\n---\nx'))
    const [far] = skills.readDirSkills(path.dirname(dir), { kind: 'plugin', value: 'p' })
    await skills.writeProjectFiles(store, at('project'), [far!])
    for (const file of instructions()) {
      expect(read(file)).toContain('`.agents/skills/<name>/SKILL.md`')
      expect(read(file)).toContain('- far: d\n')
      expect(read(file)).not.toContain(temp.dir)
    }
    expect(Skill.pathHint(far!, at('project'))).toBe(path.join(dir, 'SKILL.md'))
  })
})
