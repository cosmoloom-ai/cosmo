import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { launch, MOD, type TestApp } from './harness'
import { CLAUDE, CODEX } from './stand_ins'

const programs = { claude: CLAUDE, codex: CODEX }
const crews = (t: TestApp) => JSON.parse(fs.readFileSync(path.join(t.home, 'shop/.cosmo/teams.json'), 'utf8'))

async function openCrews({ page }: TestApp): Promise<void> {
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-crews').click()
  await page.getByTestId('make-blank').waitFor()
}

test('a crew is made from a template, changed and deleted', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await openCrews(t)
  await t.shot('crews-empty')
  await page.getByTestId('make-coder-reviewer').click()
  await page.getByTestId('seat-reviewer').waitFor()
  await t.shot('crew-page')
  expect(crews(t)).toMatchObject([{ name: 'Coder + reviewer', leader: { role: 'lead' }, members: [{ role: 'coder' }, { role: 'reviewer', permission: 'plan' }] }])

  // A role is a folder's name later: the same one twice is refused, and the old one comes back.
  const role = page.getByTestId('seat-reviewer').getByLabel('Role')
  await role.fill('coder')
  await role.press('Enter')
  await page.getByText('Two seats would be named coder').waitFor()
  await expect.poll(() => role.inputValue()).toBe('reviewer')

  await page.getByRole('button', { name: 'Add member' }).click()
  await page.getByTestId('seat-member-3').getByLabel('Role').fill('tester')
  await page.getByTestId('seat-member-3').getByLabel('Role').press('Enter')
  await page.getByTestId('seat-tester').getByTestId('agent-picker').click()
  await page.getByRole('radio', { name: 'Codex' }).click()
  await t.shot('crew-member-picker')
  await page.keyboard.press('Escape')
  await page.getByTestId('seat-tester').getByLabel('What tester always does').fill('Run the tests and report.')
  await page.getByTestId('crew-name').fill('Night shift')
  await page.getByRole('button', { name: 'Icon and colour' }).click()
  await page.getByRole('radio', { name: 'rocket' }).click()
  await t.shot('crew-badge')
  await page.keyboard.press('Escape')
  await page.getByRole('radio', { name: 'A copy each' }).click()
  await expect.poll(() => crews(t)[0]).toMatchObject({ name: 'Night shift', workplace: 'worktree', badge: { icon: 1 }, members: [{}, {}, { role: 'tester', agent: 'codex', model: 'default', permission: 'inherit', instructions: 'Run the tests and report.' }] })

  await page.getByRole('button', { name: 'Remove coder' }).click()
  await expect.poll(() => crews(t)[0].members.length).toBe(2)
  // A note takes no press in its first moment: that one was meant for what was there before.
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => crews(t)[0].members.map(({ role }: { role: string }) => role)).toEqual(['coder', 'reviewer', 'tester'])

  // Back to the list with Escape; the settings stay open.
  await page.keyboard.press('Escape')
  await page.getByTestId('make-blank').waitFor()
  await t.shot('crews-list')
  await page.getByRole('button', { name: /Night shift/ }).click()
  await page.getByRole('button', { name: 'Delete crew' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete crew' }).last().click()
  await expect.poll(() => crews(t)).toEqual([])
  expect(t.errors).toEqual([])
})

test('in a small window in Turkish everything of a crew has room', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false, locale: 'tr', theme: 'light' }, programs, size: [1000, 680] })
  const { page } = t
  await openCrews(t)
  await t.shot('crews-small')
  await page.getByTestId('make-full-team').click()
  await page.getByTestId('seat-refactorer').waitFor()
  await t.shot('crew-small')
  const wide = await page.getByTestId('seat-refactorer').evaluate((seat) => seat.scrollWidth > seat.clientWidth)
  expect(wide).toBe(false)
  expect(t.errors).toEqual([])
})

test('a template takes only efforts the CLI of its agent lists', async () => {
  // The template wants the highest there is; this one ends at high.
  const claude = CLAUDE.replace(", 'xhigh', 'max']", ']').replace('const models = [', "const models = [{ value: 'default', resolvedModel: 'claude-opus-5-6', supportsEffort: true, supportedEffortLevels: all },")
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs: { claude } })
  await openCrews(t)
  const listed = () => JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8')).providers?.find(({ kind }: { kind: string }) => kind === 'claude_code').listed
  await expect.poll(listed).toBeTruthy()
  await t.page.getByTestId('make-full-team').click()
  await t.page.getByTestId('seat-refactorer').waitFor()
  const [{ leader, members }] = crews(t)
  expect(leader).toMatchObject({ agent: 'claude_code', effort: 'high' })
  for (const seat of members) expect(['default', 'low', 'medium', 'high'], seat.role).toContain(seat.effort ?? 'default')
  expect(t.errors).toEqual([])
})

test('a crew can be made from the command palette', async () => {
  await using t = await launch({ projects: { shop: {} }, config: { trust_workspaces: false }, programs })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+k`)
  await page.keyboard.type('new crew')
  await page.getByRole('option', { name: 'New crew', exact: true }).waitFor()
  await page.keyboard.press('Enter')
  await page.getByRole('dialog', { name: 'New crew' }).getByTestId('make-coder-reviewer').click()
  const dialog = page.getByRole('dialog', { name: 'Edit crew' })
  await dialog.getByTestId('seat-reviewer').waitFor()
  await t.shot('crew-dialog')
  await t.shotOther('crew-dialog')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect.poll(() => crews(t).length).toBe(1)
  expect(t.errors).toEqual([])
})
