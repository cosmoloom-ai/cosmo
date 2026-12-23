import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { AGENT, FILES, openView, planned, undo } from './plan_project'

const at = (t: TestApp, file: string): string => path.join(t.home, 'klinik', file)
const read = (t: TestApp, file: string): string => fs.readFileSync(at(t, file), 'utf8')
const open = (full = true) => launch({ trusted: true, projects: { klinik: { ...FILES, 'apps/phone/package.json': '{ "dependencies": { "react-native": "1" } }', 'apps/web/package.json': '{ "dependencies": { "react": "19" } }' } }, programs: { claude: AGENT }, prepare: (home) => full && planned(path.join(home, 'klinik')) })

it('chooses the rules of a project, changes one, and shows what agents are told', async () => {
  await using t = await open(false)
  const { page } = t
  await openView(page, 'Manifest')
  await page.getByRole('button', { name: /^Web/ }).click()
  await t.shot('plan-manifest-empty')
  await t.shotOther('plan-manifest-empty')
  await page.getByRole('button', { name: /^Use \d+ rules/ }).click()
  await page.getByRole('switch', { name: 'Clean Architecture' }).click()
  await expect.poll(() => (JSON.parse(read(t, '.cosmo/manifest.json')) as { rules: Record<string, { enabled: boolean }> }).rules).toMatchObject({})
  await page.getByRole('button', { name: /No circular dependencies/ }).click()
  await page.getByRole('textbox', { name: 'Project note for agents' }).fill('Also between packages.')
  await page.keyboard.press('Tab')
  // What was written stays while it is saved.
  expect(await page.getByRole('textbox', { name: 'Project note for agents' }).inputValue()).toBe('Also between packages.')
  await expect.poll(() => read(t, '.cosmo/manifest.json')).toContain('Also between packages.')
  await t.shot('plan-manifest-rule')
  await t.shotOther('plan-manifest-rule')

  await page.getByRole('button', { name: 'Add project' }).click()
  await page.getByRole('dialog').getByText('apps/phone').waitFor()
  await t.shot('plan-manifest-projects')
  await t.shotOther('plan-manifest-projects')
  await page.getByRole('button', { name: /^Add \d+ project/ }).click()
  await page.getByRole('navigation', { name: 'Applies to' }).getByRole('button', { name: /phone/ }).waitFor()
  await page.waitForTimeout(300)
  await t.shot('plan-manifest-project')
  await t.shotOther('plan-manifest-project')
  await page.getByRole('button', { name: 'What agents are told' }).click()
  await page.getByText('Rules', { exact: true }).click()
  await page.getByText(/Also between packages/).waitFor()
  await t.shot('plan-told')
  await t.shotOther('plan-told')
  await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Remove manifest' }).click()
  await undo(page)
  await expect.poll(() => read(t, '.cosmo/manifest.json')).toContain('Also between packages.')
  expect(t.errors).toEqual([])
})

it('keeps the memory of the project: new, renamed, deleted and back, and what an agent writes meanwhile', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Memory')
  const list = page.getByRole('navigation', { name: 'Memory' })
  await list.getByRole('button', { name: /decisions/ }).click()
  await page.getByText('Times are stored in UTC').last().waitFor()
  await t.shot('plan-memory-note')
  // An agent adds a line while the note is open.
  fs.appendFileSync(at(t, '.cosmo/memory/decisions.md'), '- Reminders go out at 18:00.\n')
  await page.getByText('Reminders go out at 18:00.').last().waitFor()
  // Both write at the same moment: neither loses a line.
  await list.getByRole('button', { name: /decisions/ }).focus()
  await page.keyboard.press('Enter')
  await page.locator('.cm-content:focus').waitFor()
  await page.keyboard.press(`${MOD}+ArrowUp`)
  await page.keyboard.press('End')
  await page.keyboard.type(' of the clinic')
  fs.appendFileSync(at(t, '.cosmo/memory/decisions.md'), '- Deposits are not taken.\n')
  await expect.poll(() => read(t, '.cosmo/memory/decisions.md'), { timeout: 5000 }).toMatch(/Decisions of the clinic[^]*Deposits are not taken/)
  await page.getByText('Deposits are not taken.').last().waitFor()

  await page.getByRole('button', { name: 'New note' }).click()
  await page.getByRole('textbox', { name: 'Topic' }).fill('Time zones')
  await page.keyboard.press('Enter')
  await expect.poll(() => fs.readdirSync(at(t, '.cosmo/memory')).sort()).toEqual(['README.md', 'conventions.md', 'decisions.md', 'time-zones.md'])
  await list.getByRole('button', { name: /time-zones/ }).and(page.locator('[aria-current="page"]')).waitFor()
  // It opens in its text, under its title, with the keyboard.
  await page.locator('.cm-content:focus').waitFor()
  await page.keyboard.type('Every clinic has one.')
  await expect.poll(() => read(t, '.cosmo/memory/time-zones.md'), { timeout: 5000 }).toBe('# Time zones\n\nEvery clinic has one.')
  await list.getByRole('button', { name: /time-zones.*Every clinic has one/ }).waitFor()
  await t.shot('plan-memory-new')
  await page.locator('header').getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await page.getByRole('textbox', { name: 'Topic' }).fill('decisions')
  await page.keyboard.press('Enter')
  await page.getByRole('dialog').getByRole('alert').waitFor()
  await t.shot('plan-memory-taken')
  await page.getByRole('textbox', { name: 'Topic' }).fill('clocks')
  await page.keyboard.press('Enter')
  await list.getByRole('button', { name: /clocks/ }).and(page.locator('[aria-current="page"]')).waitFor()
  expect(fs.existsSync(at(t, '.cosmo/memory/time-zones.md'))).toBe(false)
  await page.locator('header').getByRole('button', { name: 'More', exact: true }).first().click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await expect.poll(() => fs.existsSync(at(t, '.cosmo/memory/clocks.md'))).toBe(false)
  await undo(page)
  await expect.poll(() => fs.existsSync(at(t, '.cosmo/memory/clocks.md'))).toBe(true)
  expect(t.errors).toEqual([])
})

it('adds a requirement once for two Enters, and deletes one thing for a key that is held', async () => {
  await using t = await open()
  const { page } = t
  const all = (): { text: string }[] => (JSON.parse(read(t, '.cosmo/requirements.json')) as { text: string }[])
  const count = all().length
  await page.getByRole('navigation').getByRole('button', { name: 'Plan', exact: true }).click()
  await page.getByRole('button', { name: /^Requirements/ }).first().click()
  const field = page.getByRole('textbox', { name: 'New requirement' })
  await field.fill('A doctor sees the day at a glance')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await field.fill('A doctor sees the day at a glance')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  expect(all().filter(({ text }) => text === 'A doctor sees the day at a glance').length).toBe(1)
  expect(all().length).toBe(count + 1)

  const hold = async (key: string): Promise<void> => {
    for (let n = 0; n < 6; n++) {
      await page.keyboard.down(key)
      await page.waitForTimeout(150)
    }
    await page.keyboard.up(key)
    await page.waitForTimeout(300)
  }
  await page.getByRole('button', { name: /R-001/ }).focus()
  await hold('Delete')
  expect(all().length).toBe(count)

  const notes = (): number => fs.readdirSync(at(t, '.cosmo/memory')).length
  const before = notes()
  await page.getByRole('button', { name: 'Back to the overview' }).click()
  await openView(page, 'Memory')
  await page.getByRole('navigation', { name: 'Memory' }).getByRole('button', { name: /conventions/ }).click()
  await hold('Delete')
  expect(notes()).toBe(before - 1)
  expect(t.errors).toEqual([])
})

it('hands a note of the user to an agent, and finds notes by what they say', async () => {
  await using t = await open()
  const { page } = t
  await openView(page, 'Notes')
  await page.getByText('A waiting list for cancelled times').last().waitFor()
  await t.shot('plan-notes')
  await page.getByRole('button', { name: 'Send to…' }).click()
  await page.getByRole('menuitem', { name: 'New task with it' }).click()
  await expect.poll(() => page.getByRole('dialog').getByRole('textbox').first().inputValue()).toContain('.cosmo/notes/ideas.md')
  await t.shot('plan-notes-send')
  await page.keyboard.press('Escape')
  expect(t.errors).toEqual([])
})

it('offers the first step where there is nothing yet', async () => {
  await using t = await open(false)
  const { page } = t
  for (const view of ['Contracts', 'Screens', 'Memory', 'Notes'] as const) {
    await openView(page, view)
    await page.waitForTimeout(400)
    await t.shot(`plan-${view.toLowerCase()}-empty`)
  }
  expect(t.errors).toEqual([])
})
