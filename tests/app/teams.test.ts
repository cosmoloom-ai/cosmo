import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { CODEX } from './stand_ins'

/** Hands a part to a member of its team, and says when it has the answer. */
const AGENT = claude(`
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.com' })); process.exit() }
heard(async (text) => {
  fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'heard.txt'), text + '\\n---\\n')
  if (text.startsWith('Build the shop')) {
    await cosmo(['task', 'start', '--title', 'Cart API', '--to', 'backend', 'Write the cart API'])
    say('The server side is on its way.')
  } else if (text.startsWith('Write the cart')) say('The cart API is in src/cart.ts.')
  else say('Together it works.')
  await endTurn()
})`)

const heard = (t: TestApp): string => (fs.existsSync(path.join(t.home, 'heard.txt')) ? fs.readFileSync(path.join(t.home, 'heard.txt'), 'utf8') : '')

it('makes a team from a template, starts a task with it, and takes it away again in the chat', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export {}\n' } }, programs: { claude: AGENT, codex: CODEX } })
  const { page } = t
  await page.getByRole('heading', { name: 'All quiet' }).waitFor()

  // From the window where a task starts there is a way to the teams.
  await page.keyboard.press(`${MOD}+n`)
  const window = page.getByTestId('launcher')
  await window.getByRole('button', { name: /^Claude Code, [^.]*$/ }).waitFor()
  await window.getByTestId('team-picker').click()
  await t.shot('teams-none')
  await page.getByRole('menuitem', { name: 'Set up a team…' }).click()
  await page.getByTestId('make-full_stack').waitFor()
  await t.shot('teams-page')
  await t.shotOther('teams-page')
  await page.getByTestId('make-full_stack').click()
  const backend = page.getByTestId('member-backend')
  await backend.waitFor()
  expect(await page.getByTestId('member-tests').getByRole('textbox', { name: 'What tests takes care of' }).inputValue()).toContain('Tests that run through')

  // One member gets an agent of its own, and goes back to what the lead has.
  await backend.getByRole('button', { name: 'Like the lead' }).click()
  await t.shot('teams-member')
  await page.getByRole('radio', { name: 'Codex' }).click()
  await page.keyboard.press('Escape')
  await backend.getByRole('button', { name: /Codex/ }).waitFor()
  await t.shot('teams-editor')
  await t.shotOther('teams-editor')
  await backend.getByRole('button', { name: /Codex/ }).click()
  await page.getByRole('radio', { name: 'Like the lead' }).click()
  await page.keyboard.press('Escape')
  await backend.getByRole('button', { name: 'Token limit of backend' }).or(backend.getByRole('combobox', { name: 'Token limit of backend' })).click()
  await t.shot('teams-tokens')
  await page.getByRole('option', { name: 'At most 1M tokens' }).or(page.getByRole('menuitemradio', { name: 'At most 1M tokens' })).click()
  await page.getByTestId('member-frontend').getByRole('checkbox', { name: 'Always in a worktree of its own' }).click()
  const saved = () => (JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8')) as { teams: { name: string; members: { role: string; seat: unknown; worktree: boolean; max_tokens: number }[] }[] }).teams
  await expect.poll(() => saved().map(({ name, members }) => [name, members.map(({ role, seat, worktree }) => [role, seat, worktree])])).toEqual([['Full stack', [['backend', null, false], ['frontend', null, true], ['tests', null, false]]]])
  expect(saved()[0]!.members.map(({ max_tokens }) => max_tokens)).toEqual([1_000_000, 0, 0])
  await page.keyboard.press('Escape')
  await page.getByTestId('make-full_stack').waitFor()
  await page.keyboard.press('Escape')

  await page.getByTestId('new-task').click()
  await window.getByTestId('team-picker').click()
  await page.getByRole('menuitemradio', { name: /Full stack/ }).click()
  await page.keyboard.type('Build the shop')
  await t.shot('teams-launcher')
  await t.shotOther('teams-launcher')
  await window.getByTestId('start').click()
  const chat = page.getByRole('log', { name: 'Build the shop' })
  await chat.getByText('Together it works.').waitFor({ timeout: 20_000 })
  // Its agent was told of the team, and the member what it is; the chat shows neither.
  expect(heard(t)).toMatch(/^Build the shop\n\n<how_to_work>/)
  expect(heard(t)).toContain('- backend: The server side')
  expect(heard(t)).toContain('Write the cart API\n\n<your_role name="backend">')
  expect(await chat.getByText('how_to_work').count()).toBe(0)
  await chat.getByRole('button', { name: /backend/ }).waitFor()
  await t.shot('teams-chat')
  await t.shotOther('teams-chat')

  // From the next message on it works alone; the next task starts without a team.
  await page.getByTestId('team-picker').click()
  await t.shot('teams-composer')
  await page.getByRole('menuitemradio', { name: /Works alone/ }).click()
  await page.getByRole('textbox', { name: 'Message to Claude Code' }).fill('Now the footer')
  await page.keyboard.press('Enter')
  await expect.poll(() => heard(t), { timeout: 20_000 }).toMatch(/Now the footer\n\n<how_to_work>\nFrom now on do the work yourself/)
  await page.getByTestId('new-task').click()
  await window.getByRole('button', { name: 'Who does it: Works alone' }).waitFor()
})

it('takes a team of one’s own: names it, adds members, says what each does, and gives back what was taken out', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT } })
  const { page } = t
  const saved = () => (JSON.parse(fs.readFileSync(path.join(t.home, 'config/config.json'), 'utf8')) as { teams?: { name: string; at_once: number; rounds: number; members: { role: string; does: string; looks: boolean; worktree: boolean }[] }[] }).teams ?? []
  const roles = (): string[] => saved()[0]?.members.map(({ role }) => role) ?? []
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByRole('dialog').getByRole('button', { name: 'Teams', exact: true }).click()
  await page.getByText('An empty team').locator('xpath=ancestor::*[.//button][1]').getByRole('button').first().click()
  const name = page.getByTestId('team-name')
  await name.fill('Two of us')
  await name.press('Enter')
  // It begins with one.
  const add = page.getByRole('button', { name: 'Add a member' })
  await add.click()
  await expect.poll(roles).toEqual(['member-1', 'member-2'])
  // A name that is taken is not given twice.
  await page.getByTestId('member-member-1').getByRole('textbox', { name: 'Name of the member' }).fill('member-3')
  await page.keyboard.press('Enter')
  await expect.poll(roles).toEqual(['member-3', 'member-2'])
  await add.click()
  await expect.poll(roles).toEqual(['member-3', 'member-2', 'member-4'])

  const second = page.getByTestId('member-member-2')
  await second.getByRole('textbox', { name: 'What member-2 takes care of' }).fill('Looks at the result')
  await second.getByRole('checkbox', { name: 'Always in a worktree of its own' }).click()
  await expect.poll(() => saved()[0]!.members[1]).toMatchObject({ does: 'Looks at the result', worktree: true, looks: false })
  // Who only looks needs no folder of its own, and then there are rounds of corrections.
  await second.getByRole('checkbox', { name: 'Only looks, changes nothing' }).click()
  await expect.poll(() => saved()[0]!.members[1]).toMatchObject({ worktree: false, looks: true })
  expect(await second.getByRole('checkbox', { name: 'Always in a worktree of its own' }).isDisabled()).toBe(true)
  await page.getByRole('spinbutton', { name: 'Corrections' }).or(page.getByRole('group', { name: 'Corrections' })).first().waitFor()
  await t.shot('teams-own')

  await page.getByRole('button', { name: 'Take member-2 out' }).click()
  await expect.poll(roles).toEqual(['member-3', 'member-4'])
  await page.getByText('member-2 was taken out').waitFor()
  // What is changed in the meantime stays when it comes back; the text is saved by the press of the button.
  await page.getByTestId('member-member-4').getByRole('textbox', { name: 'What member-4 takes care of' }).fill('The words')
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(roles).toEqual(['member-3', 'member-2', 'member-4'])
  expect(saved()[0]!.members.map(({ does }) => does)).toEqual(['', 'Looks at the result', 'The words'])

  await page.getByRole('button', { name: 'Delete the team' }).click()
  await page.getByRole('dialog', { name: /Delete Two of us/ }).getByRole('button', { name: /^Delete/ }).click()
  await expect.poll(() => saved().length).toBe(0)
  expect(t.errors).toEqual([])
})
