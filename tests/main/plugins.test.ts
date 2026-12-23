import { read, root, write } from '../core/util/sandbox'
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, test } from 'vitest'
import { Store } from '../../src/core/store'
import { Plugins } from '../../src/main/plugins'
import type { Workspaces } from '../../src/main/workspaces'

const shop = path.join(root, 'shop')
const store = new Store(shop)
const open = { root: shop, ws: { store } }
const plugins = new Plugins({ get: () => open, all: () => [open] } as unknown as Workspaces)

beforeEach(() => {
  fs.rmSync(shop, { recursive: true, force: true })
  fs.mkdirSync(path.join(shop, '.cosmo'), { recursive: true })
})

test('a switch rewrites only files that have Cosmo’s part, and never the words of the user (P5)', async () => {
  write(path.join(shop, 'CLAUDE.md'), '# Mine\n\nUse tabs.\n')
  await plugins.setOn(shop, { id: 'linear', from: 'cosmo' }, false)
  expect(read(path.join(shop, 'CLAUDE.md'))).toBe('# Mine\n\nUse tabs.\n')
  expect(fs.existsSync(path.join(shop, 'AGENTS.md'))).toBe(false)
  // The user put the skills into the project: from now on it follows.
  const { id } = await plugins.plan(shop)
  await plugins.apply(id, [])
  expect(read(path.join(shop, 'CLAUDE.md'))).toMatch(/^# Mine\n\nUse tabs\.\n[^]*cosmo-uml/)
  expect(read(path.join(shop, 'CLAUDE.md'))).not.toContain('cosmo-linear')
  await plugins.setOn(shop, { id: 'linear', from: 'cosmo' }, true)
  expect(read(path.join(shop, 'CLAUDE.md'))).toMatch(/^# Mine\n\nUse tabs\.\n[^]*cosmo-linear/)
})

test('says where something is off and what it costs, and switches all of it at once', async () => {
  const uml = (from: string | null = shop) => {
    const { plugins: all, tokens } = plugins.list(from)
    const plugin = all.find(({ id }) => id === 'uml-studio')!
    const skill = plugin.skills.find(({ name }) => name === 'cosmo-uml')!
    return { plugin: [plugin.on, plugin.off_here], skill: [skill.on, skill.off_here], tokens }
  }
  const before = uml()
  expect(before).toMatchObject({ plugin: [true, false], skill: [true, false] })
  expect(before.tokens).toBeGreaterThan(200)
  await plugins.setSkillOn(shop, 'cosmo-uml', false)
  await plugins.setOn(shop, { id: 'uml-studio', from: 'cosmo' }, false)
  expect([uml(), uml(null)]).toMatchObject([{ plugin: [true, true], skill: [true, true] }, { plugin: [true, false], skill: [true, false] }])
  expect(uml().tokens).toBeLessThan(before.tokens)
  await plugins.setSkillOn(null, 'cosmo-uml', false)
  expect(uml(null).skill).toEqual([false, false])
  await plugins.setAllOn(false)
  expect(uml(null)).toEqual({ plugin: [false, false], skill: [false, false], tokens: 0 })
  await plugins.setAllOn(true)
  expect(uml(null)).toEqual({ ...before })
})

test('a skill of the project is switched there', async () => {
  const name = await plugins.saveSkill(shop, 'mine', 'When.', 'Do.')
  expect(plugins.list(shop).skills).toMatchObject([{ name, on: true, off_here: false, tokens: { text: 1 } }])
  await plugins.setSkillOn(shop, name, false)
  expect(plugins.list(shop).skills).toMatchObject([{ name, on: false, off_here: false }])
})

test('only the plan the user looked at last is carried out', async () => {
  const old = await plugins.plan(shop)
  const { id } = await plugins.plan(shop)
  await expect(plugins.apply(old.id, [])).rejects.toThrow()
  await plugins.apply(id, [])
  await expect(plugins.apply(id, [])).rejects.toThrow()
})

test('the name of a skill never leads out of the folder of skills (P4)', async () => {
  const skills = path.join(shop, '.cosmo/skills')
  for (const name of ['../out', '..', '/etc/out', 'a/../../out', 'C:\\out']) {
    const saved = await plugins.saveSkill(shop, name, 'When.', 'Do.').catch(() => null)
    if (saved) expect(fs.existsSync(path.join(skills, saved, 'SKILL.md')), name).toBe(true)
  }
  write(path.join(shop, 'kept/SKILL.md'), 'Mine.')
  await plugins.deleteSkill(shop, '../../kept').catch(() => {})
  await plugins.deleteSkill(shop, '../..').catch(() => {})
  expect(read(path.join(shop, 'kept/SKILL.md'))).toBe('Mine.')
  expect(fs.readdirSync(shop).sort()).toEqual(['.cosmo', 'kept'])
  expect(fs.readdirSync(path.join(shop, '.cosmo'))).toContain('skills')
})

test('each of Cosmo’s own plugins and skills has a text in both languages, the English one as it says it itself', () => {
  const part = (name: string, locale: string) => JSON.parse(read(path.join(import.meta.dirname, `../../resources/locales/${name}/${locale}.json`))) as Record<string, string>
  const texts = (locale: string) => ({ ...part('core', locale), ...part('app', locale) })
  const [en, tr] = [texts('en'), texts('tr')]
  const own = plugins.list(null).plugins.filter(({ from }) => from === 'cosmo')
  expect(own.length).toBeGreaterThan(5)
  for (const { id, name, description, skills } of own) {
    expect([en[`plugins.own.${id}`], en[`plugins.own.${id}.about`]], id).toEqual([name, description])
    expect(tr[`plugins.own.${id}.about`], id).toBeTruthy()
    for (const skill of skills) {
      expect(en[`skills.own.${skill.name}`], skill.name).toBe(skill.short)
      expect(tr[`skills.own.${skill.name}`], skill.name).toBeTruthy()
    }
  }
})
