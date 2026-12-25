import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

/** Hands two pieces of its work to others and says what came of them; one of the two needs a permission, the other an answer. */
const AGENT = claude(`const until = async (file) => { while (!fs.existsSync(file)) await wait(50) }
heard(async (text) => {
  if (text.startsWith('Build the checkout')) {
    await cosmo(['task', 'start', '--title', 'Discount rules', 'Write the rules for discount codes'])
    await cosmo(['task', 'start', '--title', 'Refund states', 'Find out which refund states are final'])
    say('Two others are on it.')
  } else if (text.startsWith('Write the rules')) {
    say(await permission('npm test -- rules') ? 'The rules are in src/rules.ts.' : 'I did not run the tests.')
  } else if (text.startsWith('Find out')) {
    await until('asked')
    await cosmo(['ask', '--wait', 'Which refund states count as final?\\n- Only succeeded\\n- Succeeded and canceled'])
    say('Only succeeded is final.')
  } else say('Heard: ' + [/The rules are in src.rules.ts/, /Only succeeded is final/].filter((part) => part.test(text)).length + ' answers')
  await endTurn()
})`)

const start = (t: TestApp, title: string, prompt: string) =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(t.home, 'shop'), title, prompt] as const)

it('shows work an agent handed to others in its chat, with what they ask, and gives it their answers together', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'src/cart.ts': 'export const total = 0\n' } }, programs: { claude: AGENT } })
  const { page } = t
  await start(t, 'Checkout', 'Build the checkout')
  const tasks = page.getByRole('navigation', { name: 'Tasks' })
  await tasks.getByRole('button', { name: /Checkout/ }).first().click()
  const chat = page.getByRole('log', { name: 'Checkout' })
  await chat.waitFor()
  await chat.getByText('Two others are on it.').waitFor({ timeout: 20_000 })
  const cards = chat.getByRole('list', { name: 'Handed to other agents' })
  const card = (name: string) => cards.getByRole('button', { name: new RegExp(name) })
  await card('Discount rules').waitFor()
  await card('Refund states').waitFor()

  // What they ask is answered here, and says who asks.
  const main = page.getByRole('main')
  await main.getByRole('button', { name: 'Allow Y' }).waitFor({ timeout: 20_000 })
  await main.getByText('npm test -- rules').first().waitFor()
  fs.writeFileSync(path.join(t.home, 'shop/asked'), '')
  await main.getByText('1 of 2').waitFor({ timeout: 20_000 })
  // The one that asks says so under its task, and is answered there too.
  await tasks.getByRole('group', { name: 'Working for Checkout' }).locator('[data-asks]').filter({ hasText: 'Discount rules' }).waitFor()
  await t.shot('tasks-asks')
  await t.shotOther('tasks-asks')
  await main.getByRole('button', { name: 'Allow Y' }).click()
  await main.getByRole('button', { name: 'Only succeeded 1' }).waitFor()
  await main.getByRole('button', { name: 'Only succeeded 1' }).click()

  // The answers come in one message, so it goes on once.
  await chat.getByText('Heard: 2 answers').waitFor({ timeout: 20_000 })
  await expect.poll(() => chat.getByText(/^Heard:/).count()).toBe(1)
  await t.shot('tasks-done')
  await t.shotOther('tasks-done')

  // Each has a chat of its own, from its card and from the menu above, and a way back. Without a repository no changes come up beside it.
  await page.evaluate(() => {
    const seen = Object.assign(globalThis, { changesSeen: 0 })
    new MutationObserver(() => (seen.changesSeen += Number(document.querySelector('[data-of=changes]') !== null))).observe(document.body, { subtree: true, childList: true })
  })
  await card('Discount rules').click()
  await page.getByRole('log', { name: 'Discount rules' }).getByText('The rules are in src/rules.ts.').waitFor()
  await t.shot('tasks-helper')
  await page.getByRole('button', { name: 'Back to Checkout' }).click()
  await chat.getByText('Heard: 2 answers').waitFor()
  await page.getByRole('button', { name: 'Agents it handed work to' }).click()
  const agents = page.getByRole('region', { name: 'Agents' })
  await agents.getByText('2 done').waitFor()
  await expect.poll(() => agents.getByRole('listitem').count()).toBe(3)
  await t.shot('tasks-agents')
  await t.shotOther('tasks-agents')
  await agents.getByRole('button', { name: /Refund states/ }).click()
  await page.getByRole('log', { name: 'Refund states' }).getByText('Only succeeded is final.').waitFor()
  expect(await page.evaluate(() => (globalThis as unknown as { changesSeen: number }).changesSeen)).toBe(0)

  // In the sidebar they stand under the task: its row opens the task and never one of them, theirs open them.
  const tree = tasks.getByRole('group', { name: 'Working for Checkout' })
  const row = (name: string) => tree.getByRole('button', { name: new RegExp(name) })
  const lead = tasks.locator('[data-row]').first()
  expect(await tree.locator('[data-row]').count()).toBe(2)
  expect(await row('Refund states').getAttribute('aria-current')).toBe('page')
  expect(await lead.getAttribute('aria-current')).toBe(null)
  await lead.click()
  await chat.waitFor()
  await t.shot('tasks-tree')
  await t.shotOther('tasks-tree')
  await row('Discount rules').click()
  await page.getByRole('log', { name: 'Discount rules' }).waitFor()
  // Folded away, the one on screen stays until another is.
  const fold = tasks.getByRole('button', { name: /^2 helper/ })
  await fold.click()
  await expect.poll(() => tree.locator('[data-row]').count()).toBe(1)
  await lead.click()
  await tree.waitFor({ state: 'detached' })
  await t.shot('tasks-folded')
  await fold.click()
  await row('Refund states').waitFor()
  expect(t.errors).toEqual([])
}, 60_000)
