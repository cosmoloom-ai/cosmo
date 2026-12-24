import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { GH, HUB, hub } from './gh'
import { call, git, repository, write } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { choose, item, outside, soon } from './menu_kit'

// What the board and the automations offer beside the usual: each thing once, as a person reaches it.

const AGENT = claude(`heard(async (text) => {
  fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'told.txt'), text + '\\n---\\n')
  say('I look at both.')
  await endTurn()
})`)
const card = ({ page }: TestApp, name: string) => page.getByTestId('tree-card').filter({ has: page.getByText(name, { exact: true }) })
const lane = ({ page }: TestApp, name: string) => page.getByRole('region', { name, exact: true })
const trees = (t: TestApp): string => path.join(t.home, 'trees')

it('renames, links, joins, warns and deletes from the card of a worktree', async () => {
  const [one] = HUB.pulls as { number: number; url: string }[]
  const pulls = [{
    ...one!, headRefName: 'cart', reviewDecision: 'APPROVED', statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'FAILURE' }]
  }]
  await using t = await launch({
    trusted: true, projects: { shop: { 'src/a.ts': 'one\ntwo\nthree\n' } }, programs: { gh: GH, claude: AGENT },
    prepare(home) {
      const shop = path.join(home, 'shop')
      repository(shop, { remote: true })
      for (const name of ['cart', 'search', 'ideas']) git(shop, 'worktree', 'add', '-q', '-b', name, path.join(home, 'trees', name))
      write(path.join(home, 'trees/cart'), { 'src/a.ts': 'one\nmine\nthree\n' })
      write(path.join(home, 'trees/search'), { 'src/a.ts': 'one\nyours\nthree\n' })
      hub(home, { pulls })
    }
  })
  const { page, home } = t
  const done = await outside(t)
  await page.getByRole('radio', { name: 'Board' }).click()
  await card(t, 'cart').waitFor({ timeout: 20_000 })

  const pull = card(t, 'cart').getByRole('button', { name: String(pulls[0]!.number), exact: true })
  await pull.waitFor({ timeout: 20_000 })
  await pull.hover()
  await page.getByRole('tooltip').getByText('approved · 1 check failed').waitFor()
  await t.shot('board-pull')
  await pull.click()
  await soon(done).toContain(`link ${pulls[0]!.url}`)

  const act = async (name: string, entry: string | RegExp): Promise<void> => {
    await card(t, name).click({ button: 'right' })
    await item(t, entry).click()
  }
  await act('ideas', 'Rename')
  const rename = page.getByRole('dialog', { name: 'Rename' })
  await rename.getByRole('textbox').fill('Later ideas')
  await page.keyboard.press('Enter')
  await rename.waitFor({ state: 'detached' })
  await card(t, 'Later ideas').waitFor()

  await act('Later ideas', 'Linked work…')
  const links = page.getByRole('dialog', { name: 'Linked work of Later ideas' })
  await links.getByText('No linked pull requests or issues yet.').waitFor()
  await links.getByRole('textbox').fill('nothing')
  await page.keyboard.press('Enter')
  await links.getByText('Paste a full GitHub').waitFor()
  for (const url of ['https://github.com/acme/shop/issues/7', 'https://linear.app/acme/issue/ACM-12/a-gift']) {
    await links.getByRole('textbox').fill(url)
    await links.getByRole('button', { name: 'Add link' }).click()
    await soon(() => links.getByRole('textbox').inputValue()).toBe('')
  }
  await soon(() => links.getByRole('button', { name: 'Remove link' }).count()).toBe(2)
  await t.shot('board-links')
  await links.getByRole('button', { name: 'Remove link' }).first().click()
  await soon(() => links.getByRole('button', { name: 'Remove link' }).count()).toBe(1)
  await page.keyboard.press('Escape')
  await links.waitFor({ state: 'detached' })
  await card(t, 'Later ideas').getByRole('button', { name: 'ACM-12' }).click()
  await soon(done).toContain('link https://linear.app/acme/issue/ACM-12/a-gift')

  await act('search', 'Pin')
  await card(t, 'search').click({ button: 'right' })
  await item(t, 'Unpin').waitFor()
  await item(t, 'Mute notifications').click()
  await card(t, 'search').click({ button: 'right' })
  await item(t, 'Unmute notifications').waitFor()
  await item(t, 'Make it part of').hover()
  await item(t, 'cart').click()
  await card(t, 'cart').click({ button: 'right' })
  await item(t, 'Delete with the 1 inside…').waitFor()
  await t.shot('board-menu')
  await page.keyboard.press('Escape')
  await act('search', 'On its own')

  // Both changed the same line: the one that is told hears it from Cosmo.
  await soon(async () => {
    await page.keyboard.press('Escape')
    await card(t, 'cart').click({ button: 'right' })
    return item(t, 'Tell its agent about the other changes').count()
  }).toBe(1)
  await item(t, 'Tell its agent about the other changes').click()
  await page.getByText('Told the agent where the work overlaps.').waitFor()
  await soon(() => fs.existsSync(path.join(home, 'told.txt')) && fs.readFileSync(path.join(home, 'told.txt'), 'utf8')).toMatch(/src\/a\.ts/)
  await page.getByRole('radio', { name: 'Board' }).click()

  // Nothing that fits, then all of them again; and the keys of a card.
  const find = page.getByRole('textbox', { name: 'Search worktrees' })
  await find.fill('nowhere')
  await page.getByRole('button', { name: 'Show all' }).click()
  await card(t, 'Later ideas').focus()
  await page.keyboard.press('n')
  await page.getByTestId('tree-name').waitFor()
  await page.keyboard.press('Escape')
  await page.getByTestId('tree-name').waitFor({ state: 'detached' })
  await card(t, 'Later ideas').focus()
  await page.keyboard.press('Delete')
  const ask = page.getByRole('dialog', { name: /Delete/ })
  await ask.waitFor()
  await t.shot('board-delete')
  await ask.getByRole('button', { name: /^Delete/ }).click()
  await card(t, 'Later ideas').waitFor({ state: 'detached' })
  await soon(() => fs.existsSync(path.join(trees(t), 'ideas'))).toBe(false)

  await page.getByRole('button', { name: 'Statuses' }).click()
  const statuses = page.getByRole('dialog', { name: 'Statuses', exact: true })
  await statuses.getByRole('textbox', { name: 'New status' }).fill('Blocked')
  await page.keyboard.press('Enter')
  await statuses.getByRole('group', { name: 'Blocked' }).waitFor()
  await statuses.getByRole('button', { name: 'Reset to the usual ones' }).click()
  await page.getByRole('dialog', { name: 'Reset the statuses?' }).getByRole('button', { name: /Reset/ }).click()
  await statuses.getByRole('group', { name: 'Blocked' }).waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await lane(t, 'Done').waitFor()
  expect(t.errors).toEqual([])
}, 60_000)

it('changes when and where an automation runs, starts it, and starts one again', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'a.txt': 'a\n' }, klinik: { 'a.txt': 'a\n' } }, programs: { claude: AGENT },
    prepare(home) {
      for (const name of ['shop', 'klinik']) execFileSync('git', ['init', '-q'], { cwd: path.join(home, name) })
    }
  })
  const { page, home } = t
  await call(t, 'workspaces.open', path.join(home, 'klinik'))
  await page.getByRole('radio', { name: 'Automations' }).click()
  await page.getByRole('button', { name: 'New automation' }).click()
  const editor = page.getByRole('dialog', { name: 'New automation' })
  await editor.waitFor()
  // Nothing is saved without what it needs, and each thing says so.
  await editor.getByRole('button', { name: 'Create' }).click()
  await editor.getByText('Give it a name.').waitFor()
  await editor.getByText('Say what the agent should do.').waitFor()
  await t.shot('automation-missing')
  await editor.getByRole('textbox', { name: 'Name' }).fill('Hourly look')
  await editor.getByRole('textbox', { name: 'Prompt' }).fill('Look at the queue.')
  await editor.getByRole('radio', { name: 'Hourly' }).click()
  const minute = editor.getByRole('textbox', { name: 'Minute' })
  await minute.fill('75')
  await editor.getByText('Enter a minute from 0 to 59.').waitFor()
  await minute.fill('5')
  await soon(() => editor.getByTestId('next-times').textContent()).toMatch(/:05 · .+:05 · .+:05$/)
  await editor.getByRole('radio', { name: 'Weekly' }).click()
  await choose(t, 'Day', 'Wednesday')
  await editor.getByRole('textbox', { name: 'Time' }).fill('25:00')
  await editor.getByText('Enter the time as HH:MM.').waitFor()
  await editor.getByRole('textbox', { name: 'Time' }).fill('10:15')
  await soon(() => editor.getByTestId('next-times').textContent()).toMatch(/10:15 · .+10:15 · .+10:15$/)
  await editor.getByRole('radio', { name: 'Hourly' }).click()
  await choose(t, 'Workspace', 'klinik')
  await choose(t, 'Runs in', 'A new worktree per run')
  await editor.getByRole('button', { name: 'More options' }).click()
  await editor.getByRole('textbox', { name: 'Check first' }).fill('false')
  await editor.getByRole('textbox', { name: 'Time zone' }).fill('Mars/Olympus')
  await editor.getByText('No such time zone. Example: Europe/Istanbul').waitFor()
  await editor.getByRole('textbox', { name: 'Time zone' }).fill('Europe/Lisbon')
  // Emptied with the keys and written anew.
  const late = editor.getByRole('textbox', { name: 'Start late by up to (minutes)' })
  await late.focus()
  for (let n = 0; n < 4; n++) await page.keyboard.press('Backspace')
  await page.keyboard.type('30')
  await soon(() => late.inputValue()).toBe('30')
  await t.shot('automation-more')
  await editor.getByRole('button', { name: 'Create' }).click()
  await editor.waitFor({ state: 'detached' })
  const saved = () => (JSON.parse(fs.readFileSync(path.join(home, 'config/automations.json'), 'utf8')) as { automations: Record<string, unknown>[]; runs: { state: string; by: string; session: string | null }[] })
  await soon(() => saved().automations[0]).toMatchObject({
    title: 'Hourly look', workspace: path.join(home, 'klinik'), run_in: 'new_worktree', catch_up_minutes: 30, gate: { command: 'false' }, when: { rule: 'FREQ=HOURLY;BYMINUTE=5', zone: 'Europe/Lisbon' }
  })

  const heading = page.getByRole('main').getByRole('heading', { name: 'Hourly look' })
  if (!(await heading.count())) await page.getByRole('button', { name: /Hourly look/ }).first().click()
  await heading.waitFor()
  await page.getByText('Hourly at :05').first().waitFor()
  await page.getByText('No runs yet.').waitFor()
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const edit = page.getByRole('dialog', { name: 'Edit automation' })
  await soon(() => edit.getByRole('textbox', { name: 'Minute', exact: true }).inputValue()).toBe('5')
  await edit.getByRole('radio', { name: 'Custom' }).click()
  await edit.getByRole('textbox', { name: 'Cron or RRULE' }).fill('0 */6 * * *')
  await choose(t, 'Runs in', "The workspace's main folder")
  await edit.getByRole('switch', { name: 'Go on in the last session' }).click()
  await edit.getByRole('button', { name: 'Save', exact: true }).click()
  await edit.waitFor({ state: 'detached' })
  await soon(() => saved().automations[0]).toMatchObject({ continue_session: true, when: { rule: '0 */6 * * *' } })
  await page.getByText('Continues in the previous live session').waitFor()
  await t.shot('automation-one')

  // By hand the check is not asked.
  await page.getByRole('button', { name: 'Run now' }).click()
  await page.getByText('Automation “Hourly look” started').waitFor()
  // A session may be idle before it begins: it counts as finished some seconds later.
  await expect.poll(() => saved().runs.map(({ state, by }) => `${by} ${state}`), { timeout: 25_000 }).toEqual(['hand finished'])
  await page.getByRole('main').getByText('I look at both.').first().waitFor()
  await page.getByRole('main').getByText('I look at both.').first().hover()
  await page.getByRole('button', { name: 'Rerun' }).first().click()
  await soon(() => saved().runs.length).toBe(2)
  // It goes on in the session of the first run.
  await soon(() => saved().runs.map(({ session }) => session)).toEqual([saved().runs[0]!.session, saved().runs[0]!.session])
  expect(saved().runs[0]!.session).toBeTruthy()
  const enabled = page.getByRole('switch', { name: 'Enabled' })
  await enabled.click()
  await page.getByText('Paused').first().waitFor()
  await page.keyboard.press(`${MOD}+n`)
  await page.getByTestId('launcher').waitFor()
  expect(t.errors).toEqual([])
}, 60_000)
