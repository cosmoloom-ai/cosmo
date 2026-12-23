import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AgentKind } from '../../src/core/providers'
import * as places from '../../src/core/skill_places'
import { backUp, clear, look } from '../../src/core/skill_places/locations'
import { builtIn, readDirSkills, type Skill } from '../../src/core/skills'
import { useTemp } from './util/temp'

const unix = process.platform !== 'win32'
const limited = unix && process.getuid?.() !== 0
const temp = useTemp()
const { at, write, read } = temp
const { Plan } = places

const skill = (name: string, body = 'v1'): Skill => ({ name, description: 'd', short: 'd', body, source: { kind: 'workspace' }, references: [], dir: null })
const project = (...names: string[]) => at('project', ...names)
const shared = (...names: string[]) => project('.agents', 'skills', ...names)
const claude = (...names: string[]) => project('.claude', 'skills', ...names)
const ledger = () => project('.cosmo', 'skills-placed.json')

const plan = (skills: Skill[], mode: places.Mode = 'install', base = project()) => places.plan('project', base, skills, mode)
const place = async (skills: Skill[], mode: places.Mode = 'install') => places.apply(await plan(skills, mode), new Set())
/** Everything left alone is replaced too. */
const replaceAll = async (skills: Skill[]) => {
  const all = await plan(skills)
  return places.apply(all, new Set(Plan.leftAlone(all).map((op) => op.path)))
}
const actionAt = (p: places.Plan, file: string) => p.ops.find((op) => op.path === file)?.action
const isLink = (file: string) => fs.lstatSync(file).isSymbolicLink()

describe('destinations', () => {
  it('in a project: the shared folder, Claude Code’s, and only the agents’ folders it has', async () => {
    const [first, ...rest] = await places.destinations('project', project())
    expect(first).toMatchObject({ shared: true, root: shared() })
    expect(first!.agents).toEqual(expect.arrayContaining([AgentKind.label('codex'), AgentKind.label('antigravity')]))
    expect(new Set(first!.agents).size).toBe(first!.agents.length)
    expect(rest.map((d) => d.root)).toEqual([claude()])
    fs.mkdirSync(project('.factory'), { recursive: true })
    expect((await places.destinations('project', project())).map((d) => d.root)).toContain(project('.factory', 'skills'))
  })

  it.runIf(unix)('an agent’s folder that is a link to the shared one is the same place: its copy never gives way to a link to itself', async () => {
    fs.mkdirSync(shared(), { recursive: true })
    fs.mkdirSync(project('.claude'))
    fs.symlinkSync('../.agents/skills', claude())
    const [only, ...rest] = await places.destinations('project', project())
    expect(rest).toEqual([])
    expect(only!.agents).toContain(AgentKind.label('claude_code'))
    await place([skill('one')])
    await place([skill('one')])
    expect(read(shared('one', 'SKILL.md'))).toContain('v1')
  })

  it('on this computer: agents that have their folder; the variables of the real home do not count for a moved one', async () => {
    const before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = at('elsewhere')
    try {
      fs.mkdirSync(temp.home('.claude'))
      const roots = (await places.destinations('global', temp.home())).map((d) => d.root)
      expect(roots).toContain(temp.home('.claude', 'skills'))
      expect(roots.every((root) => root.startsWith(temp.home()))).toBe(true)
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = before
    }
  })
})

describe('installing', () => {
  it('makes one copy and links the agents’ folders to it; planning writes nothing', async () => {
    const planned = await plan([skill('one')])
    expect([actionAt(planned, shared('one')), actionAt(planned, claude('one'))]).toEqual(['install', 'link'])
    expect(fs.existsSync(project())).toBe(false)
    expect(await places.apply(planned, new Set())).toMatchObject({ written: 1, linked: 1, copied: 0 })
    expect(isLink(claude('one'))).toBe(true)
    expect(read(claude('one', 'SKILL.md'))).toContain('v1')
    expect(Plan.pending(await plan([skill('one')]))).toBe(0)
    expect(await place([skill('one')])).toMatchObject({ written: 0, unchanged: 2 })
  })

  it('replaces only copies nobody changed; Replace keeps the user’s in the backups first', async () => {
    await place([skill('one'), skill('two')])
    const edited = write(shared('one', 'SKILL.md'), 'mine')
    const planned = await plan([skill('one', 'v2'), skill('two', 'v2')], 'update')
    expect(actionAt(planned, shared('one'))).toEqual({ left_alone: 'changed' })
    expect(actionAt(planned, shared('two'))).toBe('update')
    expect((await places.apply(planned, new Set())).kept).toEqual([shared('one')])
    expect(read(edited)).toBe('mine')
    expect(read(shared('two', 'SKILL.md'))).toContain('v2')

    const [backup, ...others] = (await replaceAll([skill('one', 'v2'), skill('two', 'v2')])).backed_up
    expect(others).toEqual([])
    expect(read(path.join(backup!, 'SKILL.md'))).toBe('mine')
    expect(read(edited)).toContain('v2')
  })

  it('takes away what it placed and no longer offers, and nothing else', async () => {
    await place([skill('one'), skill('two')])
    const theirs = [write(claude('note.md'), 'user'), write(claude('mine', 'SKILL.md'), 'user skill')]
    expect(await place([skill('one')])).toMatchObject({ removed: 2 })
    expect([shared('two'), claude('two')].some((file) => fs.existsSync(file))).toBe(false)
    expect(theirs.map(read)).toEqual(['user', 'user skill'])
    // An update never removes and never adds.
    expect(await place([skill('three')], 'update')).toMatchObject({ written: 0, linked: 0, removed: 0 })
    expect(fs.existsSync(shared('one'))).toBe(true)
  })

  it('an update does not bring a skill to the other agents because one agent’s folder has something of that name', async () => {
    write(claude('one', 'SKILL.md'), 'the user’s own')
    const planned = await plan([skill('one')], 'update')
    expect(planned.ops.map((op) => [op.path, op.action])).toEqual([[claude('one'), { left_alone: 'changed' }]])
  })

  it('skips a place that changed after it was planned', async () => {
    const planned = await plan([skill('one')])
    write(shared('one', 'SKILL.md'), 'someone else')
    expect((await places.apply(planned, new Set())).changed_since_review).toEqual([shared('one')])
    expect(read(shared('one', 'SKILL.md'))).toBe('someone else')
  })

  it('leaves a plain file of that name alone', async () => {
    write(claude('one'), 'a file of the user’s')
    expect(actionAt(await plan([skill('one')]), claude('one'))).toEqual({ left_alone: 'other' })
    await place([skill('one')])
    expect(read(claude('one'))).toBe('a file of the user’s')
  })

  it.runIf(limited)('a file it cannot read is not one of its own', async () => {
    fs.chmodSync(write(claude('one', 'secret.txt'), 'x'), 0o000)
    expect(actionAt(await plan([skill('one')]), claude('one'))).toEqual({ left_alone: 'changed' })
  })

  it('what the desktop leaves in a folder is no change', async () => {
    await place([skill('one')])
    write(shared('one', '.DS_Store'), 'x')
    expect(actionAt(await plan([skill('one', 'v2')]), shared('one'))).toBe('update')
  })

  it('a copy of an older version loses the files the new one has not', async () => {
    const folder = project('.cosmo', 'skills', 'mine')
    write(path.join(folder, 'SKILL.md'), '---\nname: mine\ndescription: d\n---\nx\n')
    write(path.join(folder, 'old.md'), 'old')
    const own = () => readDirSkills(path.dirname(folder), { kind: 'workspace' })
    await place(own())
    expect(read(shared('mine', 'old.md'))).toBe('old')
    fs.unlinkSync(path.join(folder, 'old.md'))
    expect(await place(own())).toMatchObject({ written: 1 })
    expect(fs.readdirSync(shared('mine'))).toEqual(['SKILL.md'])
  })

  it('places a workspace skill with all its files, and scripts that run', async () => {
    const folder = project('.cosmo', 'skills', 'mine')
    const text = write(path.join(folder, 'SKILL.md'), '---\nname: mine\ndescription: Mine: all of it\nextra: kept\n---\nBody\n')
    fs.chmodSync(write(path.join(folder, 'scripts', 'go.sh'), 'echo hi'), 0o755)
    await place(readDirSkills(path.dirname(folder), { kind: 'workspace' }))
    expect(read(shared('mine', 'SKILL.md'))).toBe(read(text))
    expect(read(shared('mine', 'scripts', 'go.sh'))).toBe('echo hi')
    if (unix) expect(fs.statSync(shared('mine', 'scripts', 'go.sh')).mode & 0o111).toBe(0o111)
  })

  it('an older copy in an agent’s folder stays until it is replaced', async () => {
    write(claude('cosmo-uml', 'SKILL.md'), 'old copy with my note')
    const uml = builtIn().filter((s) => s.name === 'cosmo-uml')
    expect(actionAt(await plan(uml), claude('cosmo-uml'))).toEqual({ left_alone: 'changed' })
    const { backed_up } = await replaceAll(uml)
    expect(read(path.join(backed_up[0]!, 'SKILL.md'))).toBe('old copy with my note')
    expect(read(claude('cosmo-uml', 'SKILL.md'))).toContain('name: cosmo-uml')
  })
})

describe('names', () => {
  it('one that is no folder name is never placed, and clears nothing', async () => {
    const theirs = [write(shared('theirs', 'SKILL.md'), 'user'), write(project('README.md'), 'repo')]
    const bad = ['', '.', '..', '../..', 'a/b', 'a\\b'].map((name) => skill(name))
    expect((await plan(bad)).ops).toEqual([])
    await replaceAll(bad)
    expect(theirs.map(read)).toEqual(['user', 'repo'])
    await expect(clear(`${shared()}${path.sep}..`)).rejects.toThrow('refusing')
    expect(theirs.map(read)).toEqual(['user', 'repo'])
  })

  it('a ledger that came with a repository names no folder outside the places', async () => {
    await place([skill('one')])
    const file = JSON.parse(read(ledger())) as { files: Record<string, string>; links: string[] }
    file.links.push('.claude/skills/..')
    file.files['.agents/skills/../README.md'] = 'x'
    file.files['.agents/README.md'] = 'x'
    write(ledger(), JSON.stringify(file))
    write(project('.agents', 'README.md'), 'repo')
    expect(new Set((await plan([])).ops.map((op) => op.skill))).toEqual(new Set(['one']))
    await replaceAll([])
    expect(read(project('.agents', 'README.md'))).toBe('repo')
  })
})

describe.runIf(unix)('links', () => {
  it('in a project they are relative, and the ledger moves with it', async () => {
    await place([skill('one')])
    expect(fs.readlinkSync(claude('one'))).toBe('../../.agents/skills/one')
    expect(read(ledger())).toContain('".agents/skills/one/SKILL.md"')
    expect(read(ledger())).not.toContain(project())
    const moved = at('moved')
    fs.renameSync(project(), moved)
    expect(read(path.join(moved, '.claude/skills/one/SKILL.md'))).toContain('v1')
    expect(Plan.pending(await plan([skill('one')], 'install', moved))).toBe(0)

    // A ledger with whole paths, as an older Cosmo wrote them.
    const file = path.join(moved, '.cosmo', 'skills-placed.json')
    const { files, links } = JSON.parse(read(file)) as { files: Record<string, string>; links: string[] }
    const whole = { files: Object.fromEntries(Object.entries(files).map(([k, v]) => [`${moved}/${k}`, v])), links: links.map((k) => `${moved}/${k}`) }
    write(file, JSON.stringify(whole))
    expect(await places.apply(await plan([], 'install', moved), new Set())).toMatchObject({ removed: 2 })
  })

  it('whole where a folder on the way is a link, which would send `..` elsewhere', async () => {
    fs.mkdirSync(at('dotfiles', 'deep', 'claude'), { recursive: true })
    fs.mkdirSync(project())
    fs.symlinkSync(at('dotfiles', 'deep', 'claude'), project('.claude'))
    await place([skill('one')])
    expect(isLink(claude('one'))).toBe(true)
    expect(read(claude('one', 'SKILL.md'))).toContain('v1')
    expect(Plan.pending(await plan([skill('one')]))).toBe(0)
  })

  it('one of the user’s that leads elsewhere stays, and Replace keeps it too', async () => {
    write(at('own', 'one', 'SKILL.md'), 'own')
    fs.mkdirSync(claude(), { recursive: true })
    fs.symlinkSync('../../../own/one', claude('one'))
    await place([skill('one')])
    expect(fs.readlinkSync(claude('one'))).toBe('../../../own/one')
    const [backup] = (await replaceAll([skill('one')])).backed_up
    expect(read(path.join(backup!, 'SKILL.md'))).toBe('own')
    expect(read(at('own', 'one', 'SKILL.md'))).toBe('own')
    expect(read(claude('one', 'SKILL.md'))).toContain('v1')
  })

  it('Cosmo’s own that leads nowhere is made again; one the user turned to another folder is not', async () => {
    await place([skill('one'), skill('two')])
    for (const name of ['one', 'two']) fs.unlinkSync(claude(name))
    fs.symlinkSync(at('gone', 'one'), claude('one'))
    fs.mkdirSync(at('own'))
    fs.symlinkSync(at('own'), claude('two'))
    const planned = await plan([skill('one'), skill('two')])
    expect([actionAt(planned, claude('one')), actionAt(planned, claude('two'))]).toEqual(['link', { left_alone: 'other' }])
    await places.apply(planned, new Set())
    expect(read(claude('one', 'SKILL.md'))).toContain('v1')
    // No longer offered: the user's link stays.
    await place([])
    expect(fs.readlinkSync(claude('two'))).toBe(at('own'))
  })

  it('a copy where no link can be made, which then counts as up to date', async () => {
    const planned = await plan([skill('one')])
    // Without the shared copy there is nothing to link to.
    planned.ops = planned.ops.filter((op) => !op.shared)
    expect(await places.apply(planned, new Set())).toMatchObject({ linked: 1, copied: 1 })
    expect(isLink(claude('one'))).toBe(false)
    expect(actionAt(await plan([skill('one')]), claude('one'))).toBe('no_change')
    expect(actionAt(await plan([skill('one', 'v2')]), claude('one'))).toBe('link')
  })
})

describe('when something fails', () => {
  it.runIf(limited)('the rest is done, written down, and the failure told', async () => {
    fs.mkdirSync(claude(), { recursive: true })
    fs.chmodSync(claude(), 0o555)
    try {
      await expect(place([skill('one'), skill('two')])).rejects.toThrow(claude('one'))
    } finally {
      fs.chmodSync(claude(), 0o755)
    }
    const { files } = JSON.parse(read(ledger())) as { files: Record<string, string> }
    expect(Object.keys(files)).toEqual(['.agents/skills/one/SKILL.md', '.agents/skills/two/SKILL.md'])
  })

  it('the backup of a place outside the base is a copy of its own', async () => {
    const outside = path.dirname(write(at('elsewhere', 'skills', 'one', 'SKILL.md'), 'mine'))
    const to = await backUp(outside, await look(outside), project(), at('backups'))
    expect(to.startsWith(at('backups') + path.sep)).toBe(true)
    expect(read(path.join(to, 'SKILL.md'))).toBe('mine')
  })
})

describe('this computer', () => {
  it('installs, tells of updates and takes away its own', async () => {
    fs.mkdirSync(temp.home('.claude'))
    expect([places.globalInstalled(), await places.globalUpdates(builtIn())]).toEqual([false, 0])
    await places.apply(await places.planGlobal('install', builtIn()), new Set())
    const one = builtIn()[0]!.name
    expect(isLink(temp.home('.claude', 'skills', one))).toBe(true)
    expect(fs.existsSync(at('config', 'skills-placed.json'))).toBe(true)
    expect([places.globalInstalled(), await places.globalUpdates(builtIn())]).toEqual([true, 0])
    // One that was switched off goes with the next update.
    const others = builtIn().slice(1)
    expect(await places.globalUpdates(others)).toBeGreaterThan(0)
    await places.apply(await places.planGlobal('install', others), new Set())
    expect(fs.existsSync(temp.home('.claude', 'skills', one))).toBe(false)
    const theirs = write(temp.home('.agents', 'skills', 'theirs', 'SKILL.md'), 'user')
    await places.uninstallGlobal()
    expect(places.globalInstalled()).toBe(false)
    expect(fs.readdirSync(temp.home('.agents', 'skills'))).toEqual(['theirs'])
    expect(fs.readdirSync(temp.home('.claude', 'skills'))).toEqual([])
    expect(read(theirs)).toBe('user')
  })
})
