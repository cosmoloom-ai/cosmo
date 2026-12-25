import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

/** Starts an agent as the New task window will: through the bridge the window has. */
const start = (t: TestApp, project: string, title: string, prompt: string) =>
  t.page.evaluate(async ([root, title, prompt]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt, placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(t.home, project), title, prompt] as const)

it('shows who waits for the user, and takes the answer where it is seen', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: {}, payments: {} },
    programs: {
      claude: claude(`heard(async (text) => {
        if (text.includes('refund')) {
          say('Two states could be final.')
          await cosmo(['ask', '--wait', 'Which refund states count as final?\\n- Only succeeded\\n- Succeeded and canceled'])
          return void await endTurn()
        }
        say('I will run the tests.')
        const yes = await permission('npm test -- cart')
        say(yes ? 'All 12 tests passed.' : 'I did not run them.')
        await endTurn()
      })`)
    }
  })
  const { page } = t
  await page.getByRole('heading', { name: 'All quiet' }).waitFor()
  await start(t, 'shop', 'Discount codes at checkout', 'Add discount codes')
  await page.getByRole('heading', { name: 'One agent waits for you' }).waitFor({ timeout: 20_000 })
  await start(t, 'shop', 'Stripe webhook for refunds', 'Handle refund events')
  await page.getByRole('heading', { name: '2 agents wait for you' }).waitFor({ timeout: 20_000 })
  const card = (name: string) => page.getByRole('article', { name })
  await card('Discount codes').getByText('npm test -- cart').waitFor()
  await card('Stripe webhook').getByRole('button', { name: 'Only succeeded' }).waitFor()
  // What stands on the page does not come up as a card too.
  await expect.poll(() => page.locator('[popover]').getByRole('button', { name: 'Allow' }).count()).toBe(0)
  await t.shot('home-turn')

  await card('Stripe webhook').getByRole('button', { name: 'Only succeeded' }).click()
  await page.getByRole('heading', { name: 'One agent waits for you' }).waitFor()
  // The row in the sidebar answers too, by its key.
  const row = page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Discount codes/ })
  await row.focus()
  await page.keyboard.press('y')
  await page.getByRole('heading', { name: '2 results to review' }).waitFor()
  await t.shot('home-review')
  const chats = fs.readdirSync(path.join(t.home, '.claude/projects'), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.jsonl'))
  expect(chats.map((name) => fs.readFileSync(path.join(t.home, '.claude/projects', name), 'utf8')).join()).toContain('All 12 tests passed.')
  expect(t.errors).toEqual([])
})

it('keeps a session at the top when it is pinned, and renames, starts again and removes one', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: {}, payments: {} },
    programs: { claude: claude(`heard(async (text) => { say('Done: ' + text); await endTurn() })`) }
  })
  const { page } = t
  await page.getByRole('heading', { name: 'All quiet' }).waitFor()
  const tasks = page.getByRole('navigation', { name: 'Tasks' })
  const rows = (): Promise<string[]> => tasks.locator('[data-row] b').allTextContents()
  const row = (name: string) => tasks.getByRole('button', { name: new RegExp(name) })
  for (const title of ['Oldest task', 'Middle task', 'Newest task']) {
    await start(t, 'shop', title, title)
    // Whoever ends last stands above the others: they are not to overtake each other.
    await expect.poll(() => row(title).textContent(), { timeout: 20_000 }).toContain('Finished')
  }
  await expect.poll(rows).toEqual(['Newest task', 'Middle task', 'Oldest task'])

  await row('Oldest task').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).click()
  await expect.poll(rows).toEqual(['Oldest task', 'Newest task', 'Middle task'])
  await tasks.getByRole('region', { name: 'Pinned' }).waitFor()
  await t.shot('sidebar-pinned')
  await t.shotOther('sidebar-pinned')
  // The keys go by what is seen.
  await page.keyboard.press(process.platform === 'darwin' ? 'Control+1' : 'Alt+1')
  await page.getByRole('heading', { name: 'Oldest task', exact: true }).waitFor()

  await row('Oldest task').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await page.getByRole('dialog').getByRole('textbox').waitFor()
  await t.shot('session-rename')
  await page.keyboard.type('First of all')
  await page.keyboard.press('Enter')
  await expect.poll(rows).toEqual(['First of all', 'Newest task', 'Middle task'])

  // It ends, and goes on with its conversation when it is started again.
  await row('First of all').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Stop', exact: true }).click()
  await expect.poll(() => row('First of all').textContent(), { timeout: 15_000 }).toMatch(/Stopped/)
  await row('First of all').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Start again' }).click()
  await expect.poll(() => row('First of all').textContent(), { timeout: 15_000 }).not.toMatch(/Stopped/)
  await row('First of all').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Stop', exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByText('Done:').first().waitFor()

  await row('First of all').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  await page.getByRole('dialog').getByText('Its agent stops').waitFor()
  await t.shotOther('session-remove')
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click()
  await expect.poll(rows).toEqual(['Newest task', 'Middle task'])
  await expect.poll(() => JSON.parse(fs.readFileSync(path.join(t.home, 'config/app.json'), 'utf8')).sidebar?.pinned_runs ?? []).toEqual([])
  expect(t.errors).toEqual([])
})
