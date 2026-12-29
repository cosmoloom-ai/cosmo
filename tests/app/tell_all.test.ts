import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'

const start = (t: TestApp, project: string, title: string) =>
  t.page.evaluate(async ([root, title]) => {
    const result = await window.cosmo.call('sessions.start', [root, { title, prompt: 'Say hello.', placement: 'main' }])
    if ('error' in result) throw new Error(result.error.message)
  }, [path.join(t.home, project), title] as const)

it('sends one message to every agent that runs, or to those of one project', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: {}, payments: {} },
    programs: { claude: claude(`heard(async (text) => { say('You said: ' + text.split('\\n').at(-1)); await endTurn() })`) }
  })
  const { page } = t
  expect(await page.getByRole('button', { name: 'Message all' }).count()).toBe(0)
  await page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(t.home, 'payments'))
  await start(t, 'shop', 'Tidy up')
  await start(t, 'shop', 'New cart')
  await start(t, 'payments', 'Refunds')
  const tell = page.getByRole('button', { name: 'Message all' })
  await tell.waitFor({ timeout: 20_000 })
  await page.getByRole('heading', { name: '3 results to review' }).waitFor({ timeout: 20_000 })
  await tell.click()
  const dialog = page.getByRole('dialog', { name: 'Message running agents' })
  await dialog.getByText('Goes to 3 running sessions').waitFor()
  // Who gets it is there to read before it is sent.
  expect((await dialog.getByRole('list', { name: 'To' }).getByRole('listitem').allInnerTexts()).map((row) => row.replace(/\s+/g, ' ').trim()).sort()).toEqual(['New cart shop', 'Refunds payments', 'Tidy up shop'])
  await page.keyboard.type('We ship on Friday.')
  await t.shot('tell-all')
  await page.keyboard.press('Enter')
  await page.getByText('Sent to 3 agents').waitFor()
  await dialog.waitFor({ state: 'detached' })

  await tell.click()
  await dialog.getByRole('button', { name: 'To' }).click()
  await page.getByRole('menuitemradio', { name: /payments/ }).click()
  await dialog.getByText('Goes to 1 running session').waitFor()
  await t.shotOther('tell-all')
  await dialog.getByRole('textbox').fill('Only you: wait for the bank.')
  await dialog.getByRole('button', { name: 'Send' }).click()
  await page.getByText('Sent to 1 agent', { exact: true }).waitFor()

  const open = (title: string) => page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: new RegExp(title) }).click()
  await open('Refunds')
  await page.getByText('You said: Only you: wait for the bank.', { exact: true }).waitFor({ timeout: 10_000 })
  await page.getByText('You said: We ship on Friday.', { exact: true }).waitFor()
  await open('New cart')
  // The page before says the same: this one has to be there.
  await page.getByRole('main').getByRole('heading', { name: 'New cart' }).waitFor()
  await page.getByText('You said: We ship on Friday.', { exact: true }).waitFor()
  expect(await page.getByText('Only you').count()).toBe(0)

  // Closing a project ends what runs in it: it asks first, and says how much that is.
  await page.getByTestId('project').click()
  await page.getByRole('menuitem', { name: /^Close/ }).click()
  const ask = page.getByRole('dialog', { name: /^Close .+\?$/ })

  await ask.getByText(/2 running agents in shop will be stopped/).waitFor()
  await t.shot('close-project')
  await ask.getByRole('button', { name: 'Cancel' }).click()
  await ask.waitFor({ state: 'detached' })
  await page.getByTestId('project').click()
  await page.getByRole('menuitem', { name: /^Close/ }).click()
  await ask.getByRole('button', { name: 'Stop and close' }).click()
  await ask.waitFor({ state: 'detached' })
  await page.getByTestId('project').click()
  expect(await page.getByRole('menuitem', { name: /^(shop|payments)/ }).count()).toBeGreaterThan(0)
  expect(t.errors).toEqual([])
}, 60_000)
