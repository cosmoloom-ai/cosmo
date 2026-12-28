import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'
import { writeUsage } from './records'

/** Asks for a command, asks a question, fails, or just answers: as its task says. */
const AGENT = claude(`heard(async (text) => {
  if (text.includes('refund')) {
    say('Two states could be final.')
    const answer = await cosmo(['ask', '--wait', 'Which refund states count as final?\\n- Only succeeded\\n- Succeeded and canceled'])
    say('Then I count: ' + answer.replace(/<[^>]+>/g, '').trim())
    return void await endTurn()
  }
  if (text.includes('coupon')) {
    say('I will run the tests.')
    say(await permission('npm test -- cart') ? 'All 12 tests passed.' : 'I did not run them.')
    return void await endTurn()
  }
  await wait(300)
  say('Renamed the module and its 4 callers. All tests pass.')
  await cosmo(['send', 'user', 'Renamed the module.\\n\\nIt had **4 callers**. All tests pass.'])
  await endTurn()
})`)

const start = (t: TestApp, project: string, title: string, prompt: string): Promise<string> =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
    return result.ok as string
  }, [path.join(t.home, project), title, prompt] as const)

const CARD = '[popover="manual"] [role="status"], [popover="manual"] [role="alert"]'
const card = (page: Page, title: string) => page.locator(CARD).filter({ hasText: title })

it('tells what happens in sessions nobody looks at, and takes the answer there', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT }, prefs: { notices: { delay_ms: 200 } } })
  const { page } = t
  await page.getByTestId('place-code').click()
  await start(t, 'shop', 'Discount codes at checkout', 'Add coupon codes')
  const asks = card(page, 'Discount codes at checkout')
  await asks.getByText('npm test -- cart').waitFor({ timeout: 20_000 })
  await t.shot('card-permission')
  await t.shotOther('card-permission')
  // Whoever clicks the moment it comes meant something else.
  await page.waitForTimeout(600)
  await asks.getByRole('button', { name: 'Allow' }).click()
  await asks.getByText('Claude Code finished').waitFor()

  await start(t, 'shop', 'Refunds in the webhook', 'Handle refund events')
  await card(page, 'Refunds in the webhook').getByRole('button', { name: 'Only succeeded' }).waitFor({ timeout: 20_000 })
  await t.shot('card-question')

  // The bell has them all, and the ones that wait can be answered in it.
  const bell = page.getByTestId('bell')
  await expect.poll(() => bell.getAttribute('aria-label')).toBe('Notifications, 2 new')
  await bell.click()
  const panel = page.getByRole('dialog', { name: 'Notifications' })
  await panel.getByRole('button', { name: 'Only succeeded' }).waitFor()
  await t.shot('bell')
  await t.shotOther('bell')
  await panel.getByRole('button', { name: 'Only succeeded' }).click()
  // The panel has it: no card says it again.
  expect(await page.locator(CARD).count()).toBe(0)
  await panel.getByText('Then I count: Only succeeded').waitFor()
  await panel.getByRole('button', { name: 'Mark all read' }).click()
  await expect.poll(() => bell.getAttribute('aria-label')).toBe('Notifications')
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })

  // A key leads to the newest one that nobody looked at, in whatever workspace.
  await start(t, 'shop', 'Rename the cart module', 'Rename it')
  await card(page, 'Rename the cart module').waitFor({ timeout: 20_000 })
  await page.keyboard.press(`${MOD}+Alt+o`)
  await page.getByRole('main').getByRole('heading', { name: 'Rename the cart module' }).waitFor()
  await expect.poll(() => card(page, 'Rename the cart module').count()).toBe(0)
  await expect.poll(() => bell.getAttribute('aria-label')).toBe('Notifications')
  expect(t.errors).toEqual([])
})

it('tells the system when Cosmo is not in front, and shows how many wait on its icon', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prefs: { notices: { delay_ms: 200 } } })
  await t.app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getFocusedWindow = () => null
    app.emit('browser-window-blur')
  })
  await start(t, 'shop', 'Discount codes at checkout', 'Add coupon codes')
  const told = (): Promise<string[]> => t.app.evaluate(() => (globalThis as unknown as { cosmoNotices: string[] }).cosmoNotices)
  // Only macOS has a line under the title: elsewhere what happened is the title.
  await expect.poll(told, { timeout: 20_000 }).toEqual([process.platform === 'darwin' ? 'Discount codes at checkout' : 'Claude Code needs you'])
  if (process.platform === 'darwin') await expect.poll(() => t.app.evaluate(({ app }) => app.dock!.getBadge())).toBe('1')
  // Answered: nobody waits any more.
  await t.page.getByTestId('bell').click()
  await t.page.getByRole('dialog', { name: 'Notifications' }).getByRole('button', { name: 'Allow' }).click()
  if (process.platform === 'darwin') await expect.poll(() => t.app.evaluate(({ app }) => app.dock!.getBadge()), { timeout: 10_000 }).toBe('')
})

it('keeps what agents asked and reported in the Inbox', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'shop', 'Refunds in the webhook', 'Handle refund events')
  await start(t, 'shop', 'Rename the cart module', 'Rename it')
  await page.getByRole('heading', { name: 'One agent waits for you' }).waitFor({ timeout: 20_000 })
  await page.keyboard.press(`${MOD}+i`)
  const inbox = page.getByRole('dialog', { name: 'Inbox' })
  await inbox.getByRole('article').getByRole('button', { name: 'Only succeeded' }).waitFor()
  await t.shot('inbox-open')
  await inbox.getByRole('article').getByPlaceholder('Or write an answer').fill('Ask finance first')
  await page.keyboard.press('Enter')
  await inbox.getByText('All clear').waitFor()
  await inbox.getByRole('radio', { name: 'All' }).click()
  await inbox.getByRole('button', { name: /Renamed the module/ }).click()
  await inbox.getByRole('article').getByText('4 callers').waitFor()
  await t.shot('inbox-all')
  await t.shotOther('inbox-all')
  await inbox.getByPlaceholder('Search').fill('finance')
  await inbox.getByRole('article').getByText('Ask finance first').waitFor()
  await expect.poll(() => inbox.getByRole('button', { name: /Renamed the module/ }).count()).toBe(0)
  await inbox.getByPlaceholder('Search').fill('')
  await inbox.getByRole('button', { name: 'Archive what is done' }).click()
  await inbox.getByText('All clear').waitFor()
  await inbox.getByRole('radio', { name: 'Archive' }).click()
  await inbox.getByRole('button', { name: /Renamed the module/ }).waitFor()

  // Deleting all asks with the number, and leaves what still waits for an answer.
  await start(t, 'shop', 'Refunds once more', 'Handle refund events')
  await start(t, 'shop', 'Rename the order module', 'Rename it')
  await inbox.getByRole('radio', { name: 'All' }).click()
  await inbox.getByRole('button', { name: /Renamed the module/ }).waitFor({ timeout: 20_000 })
  await inbox.getByRole('button', { name: /refund/i }).first().waitFor({ timeout: 20_000 })
  await inbox.getByRole('button', { name: 'Delete all' }).click()
  const question = page.getByRole('dialog', { name: /^Delete one message/ })
  await question.waitFor()
  await t.shot('inbox-delete-all')
  await t.shotOther('inbox-delete-all')
  await question.getByRole('button', { name: 'Delete' }).click()
  await expect.poll(() => inbox.getByRole('button', { name: /Renamed the module/ }).count()).toBe(0)
  expect(await inbox.getByRole('article').getByRole('button', { name: 'Only succeeded' }).count()).toBe(1)
  await inbox.getByRole('radio', { name: 'Archive' }).click()
  await inbox.getByRole('button', { name: /Renamed the module/ }).waitFor()
  await inbox.getByRole('button', { name: 'Delete all' }).click()
  await page.getByRole('dialog', { name: /^Delete 2 messages/ }).getByRole('button', { name: 'Delete' }).click()
  await inbox.getByText('Nothing archived').waitFor()
  expect(t.errors).toEqual([])
})

it('hands a failure in the Inbox to an agent that fixes it', async () => {
  const programs = { claude: claude(`heard(async () => { await cosmo(['send', 'nobody-here', 'The mirror is down.']); await endTurn() })`) }
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs })
  const { page } = t
  await start(t, 'shop', 'Mirror', 'Tell someone')
  await page.getByText('Mirror').first().waitFor()
  await page.keyboard.press(`${MOD}+i`)
  const inbox = page.getByRole('dialog', { name: 'Inbox' })
  await inbox.getByRole('radio', { name: 'All' }).click()
  await inbox.getByRole('button', { name: /nobody-here/ }).click({ timeout: 20_000 })
  await t.shot('inbox-failure')
  await t.shotOther('inbox-failure')
  await inbox.getByRole('button', { name: 'Fix with an agent' }).click()
  await expect.poll(() => page.getByRole('dialog').getByRole('textbox').first().inputValue()).toMatch(/nobody-here[^]*The mirror is down\./)
  await t.shot('inbox-fix')
  await t.shotOther('inbox-fix')
  expect(t.errors).toEqual([])
})

it('says at the foot of the sidebar how much of the limits is used', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} } })
  writeUsage(t.home, 3)
  await t.page.reload()
  const line = t.page.getByTestId('usage-line')
  await line.waitFor()
  expect(await line.textContent()).toBe('86% of the week\'s limit')
  await line.click()
  const more = t.page.getByRole('dialog').filter({ hasText: 'Codex' })
  await more.getByText('42%').waitFor()
  await t.shot('usage-line')
  await t.shotOther('usage-line')
  await more.getByRole('button', { name: 'All usage…' }).click()
  await t.page.getByTestId('usage-tokens').waitFor()
  expect(t.errors).toEqual([])
})

it('reports a name on the command line that is no folder', async () => {
  await using t = await launch({ args: ['nowhere-to-be-found'] })
  await t.page.getByText('nowhere-to-be-found is not a folder').waitFor()
  expect(fs.existsSync(path.join(t.home, 'config/app.json'))).toBe(true)
})
