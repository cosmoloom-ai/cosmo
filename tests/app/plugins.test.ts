import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { CLAUDE, CODEX } from './stand_ins'

const programs = { claude: CLAUDE, codex: CODEX }
const NOTIFY = `id = "example.notify"
name = "Notify"
version = "0.3.0"
description = "Tells the team chat when a task is done."
platforms = ["linux", "macos", "windows"]

[[build]]
command = ["npm", "ci", "--omit=dev"]

[[events]]
on = "task_done"
command = ["node", "notify.js", "--channel", "releases"]

[[actions]]
id = "send"
title = "Send a message to the team"
command = "node send.js"
`
const SKILL = '---\nname: notify-rules\ndescription: When a message to the team is worth sending.\n---\n\n# Rules\n\nSend one line.\n'
const at = (t: TestApp, ...parts: string[]) => path.join(t.home, ...parts)
const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')

async function openSkills({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-skills').click()
  await page.getByRole('switch', { name: 'Linear' }).waitFor()
}

test('a plugin of the project is turned on only after its commands were seen, and one of Cosmo is turned off', async () => {
  await using t = await launch({ projects: { shop: { '.cosmo/plugins/notify/cosmo-plugin.toml': NOTIFY, '.cosmo/plugins/notify/skills/notify-rules/SKILL.md': SKILL } }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openSkills(t)
  await t.shot('skills-list')
  const state = () => JSON.parse(read(at(t, 'shop/.cosmo/plugins.json')) || '{}').enabled ?? {}

  await page.getByRole('switch', { name: 'Notify' }).click()
  const question = page.getByRole('dialog', { name: 'Turn on Notify?' })
  await question.getByText('node notify.js --channel releases').waitFor()
  await t.shot('skills-turn-on')
  expect(state()).toEqual({})
  await question.getByRole('button', { name: 'Turn on' }).click()
  await expect.poll(state).toEqual({ 'example.notify': true })

  // In the list: for every project.
  const offEverywhere = () => JSON.parse(read(at(t, 'config/plugins/off.json')) || '{}')
  await page.getByRole('switch', { name: 'Linear' }).click()
  await expect.poll(offEverywhere).toEqual({ plugins: ['linear'], skills: [] })
  await expect.poll(() => fs.existsSync(at(t, 'shop/.cosmo/skills/cosmo-linear'))).toBe(false)
  expect(state()).toEqual({ 'example.notify': true })
  // A switch never puts files into a project that has none of Cosmo's.
  expect(fs.existsSync(at(t, 'shop/CLAUDE.md'))).toBe(false)

  await page.getByRole('button', { name: /^Notify/ }).click()
  await page.getByText('Commands it runs').waitFor()
  await t.shot('plugin-page')
  // Its own page has the switch too, and asks the same.
  await page.getByRole('switch', { name: 'Turned on' }).click()
  await expect.poll(() => state()['example.notify']).toBe(false)
  await page.getByRole('switch', { name: 'Turned on', checked: false }).click()
  await question.getByRole('button', { name: 'Turn on' }).click()
  await expect.poll(() => state()['example.notify']).toBe(true)
  await page.getByRole('button', { name: /notify-rules/ }).click()
  await page.getByText('Send one line.').waitFor()
  await t.shot('skill-page')
  await page.keyboard.press('Escape')
  await page.getByText('Commands it runs').waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('switch', { name: 'Linear' }).waitFor()
  expect(t.errors).toEqual([])
})

test('a single skill, a plugin in one project, and what an agent brings itself can be switched off', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openSkills(t)
  const json = (file: string) => JSON.parse(read(at(t, file)) || '{}')
  const cost = async (): Promise<number> => Number(/about ([\d,]+) tokens to every new session/.exec(await page.locator('main').last().innerText())?.[1]!.replace(',', ''))
  const before = await cost()

  await page.getByRole('button', { name: /^Architecture & Diagrams/ }).click()
  await page.getByRole('switch', { name: 'cosmo-uml' }).click()
  await expect.poll(() => json('config/plugins/off.json').skills).toEqual(['cosmo-uml'])
  await page.getByRole('button', { name: /^cosmo-erd/ }).click()
  await page.getByRole('switch', { name: 'In this project' }).click()
  await expect.poll(() => json('shop/.cosmo/plugins.json').skills).toEqual({ 'cosmo-erd': false })
  await t.shot('skill-switches')
  await page.keyboard.press('Escape')
  await page.getByText('Off in this project').waitFor()
  await t.shot('plugin-switches')
  await page.keyboard.press('Escape')
  await page.getByText('2 of 4 skills on').waitFor()
  expect(await cost()).toBeLessThan(before)
  for (const name of ['cosmo-uml', 'cosmo-erd']) await expect.poll(() => fs.existsSync(at(t, 'shop/.cosmo/skills', name))).toBe(false)

  await page.getByRole('switch', { name: /its MCP servers and connectors/ }).click()
  await expect.poll(() => json('config/config.json').providers.find(({ kind }: { kind: string }) => kind === 'claude_code').own_servers).toBe(false)
  await t.shot('skills-own-things')

  const more = page.getByRole('button', { name: /^Cosmo's plugins, version/ })
  await more.click()
  await t.shot('skills-all-menu')
  await page.getByRole('menuitem', { name: /^Turn all off/ }).click()
  await page.getByText('All of it is off, so it costs nothing.').waitFor()
  await more.click()
  await page.getByRole('menuitem', { name: /^Turn all on/ }).click()
  await page.getByText('3 of 4 skills on').waitFor()
  expect(json('config/plugins/off.json')).toEqual({ plugins: [], skills: [] })
  expect(t.errors).toEqual([])
})

test('a folder is looked at, linked and removed', async () => {
  await using t = await launch({ projects: { shop: {}, notify: { 'cosmo-plugin.toml': NOTIFY, 'skills/notify-rules/SKILL.md': SKILL } }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openSkills(t)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await t.shot('skills-add-menu')
  await page.getByRole('menuitem', { name: /^Plugin/ }).click()
  await page.getByTestId('plugin-from').fill(at(t, 'nothing-here'))
  await page.keyboard.press('Enter')
  await page.getByRole('alert').waitFor()
  await t.shot('plugin-add-wrong')
  await page.getByTestId('plugin-from').fill(at(t, 'notify'))
  await page.keyboard.press('Enter')
  const preview = page.getByRole('dialog', { name: 'Install Notify?' })
  await preview.getByText('node send.js').waitFor()
  await t.shot('plugin-preview')
  await preview.getByRole('button', { name: 'Install' }).click()
  await page.getByRole('switch', { name: 'Notify' }).waitFor()
  await page.getByRole('button', { name: /^Notify/ }).click()
  await page.getByRole('button', { name: 'Remove…' }).click()
  await page.getByRole('dialog', { name: 'Remove Notify?' }).getByRole('button', { name: 'Remove' }).click()
  await page.getByText('Nothing yet').waitFor()
  expect(fs.existsSync(at(t, 'notify/cosmo-plugin.toml'))).toBe(true)
  expect(t.errors).toEqual([])
})

test('a skill is written, kept when the settings close before it is saved, and deleted', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openSkills(t)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Write a skill/ }).click()
  await page.getByTestId('skill-name').fill('cosmo-uml')
  await page.getByTestId('skill-when').fill('Use it to write the release notes.')
  await page.getByTestId('skill-body').fill('1. Read the commits.\n2. Write what changed for the user.')
  await page.getByRole('button', { name: 'Save' }).click()
  await page.getByText("is one of Cosmo's own skills").waitFor()
  await t.shot('skill-editor')
  await page.getByTestId('skill-name').fill('release-notes')
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('project').waitFor()
  await openSkills(t)
  await page.getByRole('button', { name: /release-notes/ }).click()
  expect(await page.getByTestId('skill-body').inputValue()).toContain('Write what changed')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect.poll(() => read(at(t, 'shop/.cosmo/skills/release-notes/SKILL.md'))).toContain('description: Use it to write the release notes.')
  await page.getByRole('button', { name: 'Delete skill' }).click()
  await page.getByRole('dialog', { name: 'Delete release-notes?' }).getByRole('button', { name: 'Delete skill' }).click()
  await expect.poll(() => fs.existsSync(at(t, 'shop/.cosmo/skills/release-notes'))).toBe(false)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Have one made/ }).click()
  await page.getByText('cosmo-plugin-maker').first().waitFor()
  await t.shot('skill-have-made')
  expect(t.errors).toEqual([])
})

test('putting the skills where agents read them is shown first, and what the user changed stays', async () => {
  const mine = '---\nname: cosmo-uml\ndescription: mine\n---\nmy own'
  await using t = await launch({ projects: { shop: { '.agents/skills/cosmo-uml/SKILL.md': mine } }, config: { trust_workspaces: false, locale: 'tr', theme: 'light' }, programs, size: [1000, 680] })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-skills').click()
  await page.getByRole('switch', { name: 'Linear' }).waitFor()
  await page.getByRole('switch', { name: 'Ajanlar ve terminaller' }).waitFor()
  await t.shot('skills-small')
  // Why something did not work is in the user's language, too.
  const begin = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Ekle', exact: true }).click()
    await page.getByRole('menuitem', { name: /^Yeni eklenti/ }).click()
    await page.getByRole('textbox', { name: 'Eklenti adı' }).fill('Zil')
    await page.getByRole('dialog', { name: 'Yeni eklenti' }).getByRole('button', { name: 'Oluştur' }).click()
  }
  await begin()
  await page.getByRole('button', { name: 'Dosyasını aç' }).waitFor()
  await page.getByRole('button', { name: 'Geri' }).click()
  await begin()
  await page.getByRole('alert').getByText(/plugins\/zil içinde zaten bir eklenti var/).waitFor()
  await t.shot('plugin-new-there')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Gözden geçir…' }).click()
  await page.getByText('Kalıyor: bu adda başka bir şey var').or(page.getByText('Kalıyor: bu kopyayı değiştirmişsiniz')).waitFor()
  await t.shot('skills-review')
  expect(fs.existsSync(at(t, 'shop/AGENTS.md'))).toBe(false)
  await page.getByRole('button', { name: 'Uygula', exact: true }).click()
  await expect.poll(() => read(at(t, 'shop/AGENTS.md'))).toContain('cosmo-uml')
  expect(read(at(t, 'shop/.agents/skills/cosmo-uml/SKILL.md'))).toBe(mine)
  // Another agent's folder is written after that file.
  const forClaude = at(t, 'shop/.claude/skills')
  await expect.poll(() => (fs.existsSync(forClaude) ? fs.readdirSync(forClaude).length : 0)).toBeGreaterThan(5)
  expect(t.errors).toEqual([])
})

test('a plugin of the project is begun with a name, and its file opens to be written', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs })
  const { page } = t
  await openSkills(t)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('menuitem', { name: /^New plugin/ }).click()
  const dialog = page.getByRole('dialog', { name: 'New plugin' })
  await dialog.getByRole('textbox', { name: 'Plugin name' }).fill('Release Bell')
  await t.shot('plugin-new')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await page.getByText('echo task done').waitFor()
  await t.shot('plugin-new-made')
  await page.getByRole('button', { name: 'Open its file' }).click()
  await page.getByText('"task_done"').waitFor()
  await t.shot('plugin-new-file')
  expect(JSON.parse(read(at(t, 'shop/.cosmo/plugins/release-bell/plugin.json')))).toMatchObject({ id: 'release-bell', name: 'Release Bell' })
  expect(t.errors).toEqual([])
})

test('at the start it says once that agents outside of Cosmo have older skills', async () => {
  const first = await launch({ trusted: true, projects: { shop: {} }, programs })
  await first.page.getByTestId('project').waitFor()
  const call = <T>(name: string, args: unknown[]): Promise<T> => first.page.evaluate(([name, args]) => (window as never as { cosmo: { call: (name: string, args: unknown[]) => Promise<{ ok: never }> } }).cosmo.call(name, args).then(({ ok }) => ok), [name, args] as const)
  const { id } = await call<{ id: number }>('plugins.plan', [null])
  await call('plugins.apply', [id, []])
  expect(await first.page.getByText(/Cosmo has newer skills/).count()).toBe(0)
  fs.rmSync(at(first, '.agents/skills/cosmo-uml'), { recursive: true })
  await first.quit()
  await using t = await launch({ home: first.home, programs })
  await t.page.getByText(/Cosmo has newer skills/).waitFor()
  await t.shot('skill-updates')
  await t.page.waitForTimeout(600)
  await t.page.getByRole('button', { name: 'Open', exact: true }).click()
  await t.page.getByRole('switch', { name: 'Linear' }).waitFor()
  expect(t.errors).toEqual([])
})
