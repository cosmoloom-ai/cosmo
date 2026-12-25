import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch } from './harness'

const HOUR = 3_600_000
const REFUND = '11111111-aaaa-4bbb-8ccc-000000000001'

const AGENT = claude(`heard(async (text) => { say('I go on: ' + text); await endTurn() })`)

/** A conversation as Claude Code keeps it, last written `hours` ago. */
function talk(home: string, id: string, cwd: string, hours: number, ...said: string[]): void {
  const file = path.join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), `${id}.jsonl`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const at = new Date(Date.now() - hours * HOUR)
  const records = said.map((content, i) => ({
    type: i % 2 ? 'assistant' : 'user', uuid: `${id}-${i}`, parentUuid: i ? `${id}-${i - 1}` : null, sessionId: id, timestamp: at.toISOString(), cwd, gitBranch: 'main',
    message: i % 2 ? { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: content }] } : { role: 'user', content }
  }))
  fs.writeFileSync(file, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`)
  fs.utimesSync(file, at, at)
}

function codex(home: string, cwd: string): void {
  const folder = path.join(home, '.codex/sessions/2026/12/20')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'rollout-2026-12-20T09-00-00-c.jsonl'), [
    { type: 'session_meta', payload: { id: '27000edd-8c7b-4ac5-a076-8c92e8d63fb7', cwd, git: { branch: 'dev' } } }, { type: 'turn_context', payload: { model: 'gpt-6-astra' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Speed up the build' } }, { type: 'event_msg', payload: { type: 'agent_message', message: 'Enabled incremental compilation.' } }
  ].map((record) => JSON.stringify({ timestamp: new Date().toISOString(), ...record })).join('\n') + '\n')
}

it('finds old conversations by what they were about and what was said, and goes on with one', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: {}, payments: {} }, programs: { claude: AGENT },
    prepare: (home) => {
      talk(home, REFUND, path.join(home, 'shop'), 30, 'Handle refunds in the webhook', 'Only succeeded refunds count as final.', 'Now write a test for it', 'The test is in refunds.test.ts.')
      talk(home, '11111111-aaaa-4bbb-8ccc-000000000002', path.join(home, 'shop'), 3, 'Rename the cart module', 'Renamed it and its 4 callers.')
      talk(home, '11111111-aaaa-4bbb-8ccc-000000000003', path.join(home, 'gone'), 90, 'Draw the logo', 'Here it is.')
      codex(home, path.join(home, 'payments'))
    }
  })
  const { page } = t
  await page.getByRole('radio', { name: 'History' }).click()
  const main = page.getByRole('main')
  const field = main.getByPlaceholder('Find by title')
  await main.getByRole('button', { name: /Rename the cart module/ }).waitFor()
  // The project's own first; the others are one choice away.
  expect(await main.getByRole('button', { name: /Speed up the build/ }).count()).toBe(0)
  await page.getByRole('button', { name: 'Where' }).click()
  await page.getByRole('menuitemradio', { name: 'All folders' }).click()
  await main.getByRole('button', { name: /Speed up the build/ }).waitFor()
  await main.getByRole('button', { name: /Draw the logo/ }).click()
  await main.getByText('Its folder is not there any more').waitFor()
  expect(await main.getByRole('button', { name: 'Resume', exact: true }).isDisabled()).toBe(true)
  await t.shot('history')
  await t.shotOther('history')
  await page.getByRole('button', { name: 'Agent', exact: true }).click()
  await page.getByRole('menuitemradio', { name: 'Codex' }).click()
  await expect.poll(() => main.getByRole('button', { name: /Rename the cart module/ }).count()).toBe(0)
  await page.getByRole('button', { name: 'Agent', exact: true }).click()
  await page.getByRole('menuitemradio', { name: 'All agents' }).click()

  // What only the agent said is found while it is typed.
  await field.fill('succeeded')
  await main.getByText('One conversation contains that').waitFor()
  await main.locator('mark', { hasText: 'succeeded' }).waitFor()
  await t.shot('history-inside')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await main.getByText('Now write a test for it').waitFor()
  await t.shot('history-open')
  await t.shotOther('history-open')
  await field.fill('zebra')
  await main.getByText('No conversation contains that').waitFor()
  // From the search over everything, in all folders or here.
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-search').fill('refunds count')
  await t.shot('history-palette')
  await page.getByRole('option', { name: 'Find “refunds count” in all conversations' }).click()
  await main.getByText('One conversation contains that').waitFor()
  await main.getByRole('button', { name: 'Resume', exact: true }).click()

  // Its chat is there from the start, and the agent goes on where it was.
  await main.getByRole('heading', { name: 'Handle refunds in the webhook' }).waitFor()
  await main.getByText('Only succeeded refunds count as final.').waitFor({ timeout: 20_000 })
  // It opens where that was said.
  await main.getByRole('search').getByText('1 / 1').waitFor({ timeout: 20_000 })
  await t.shot('history-found')
  await main.getByRole('textbox').last().fill('And the docs?')
  await page.keyboard.press('Enter')
  await main.getByText('I go on: And the docs?').waitFor({ timeout: 20_000 })

  // It is a session of Cosmo now: the history leads to it instead of starting a second one.
  await page.getByTestId('place-home').click()
  await page.getByRole('radio', { name: 'History' }).click()
  // What was looked for is still there.
  expect(await field.inputValue()).toBe('refunds count')
  await field.fill('')
  await main.getByRole('button', { name: /Handle refunds/ }).click()
  await main.getByRole('button', { name: 'Open session' }).click()
  await main.getByText('I go on: And the docs?').waitFor()
  expect(t.errors).toEqual([])
})

it('says where conversations are when the project has none', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, prepare: (home) => talk(home, REFUND, path.join(home, 'elsewhere'), 2, 'Draw the logo', 'Here it is.') })
  const { page } = t
  await page.getByRole('radio', { name: 'History' }).click()
  await page.getByText('No conversations yet').waitFor()
  await t.shot('history-none')
  await page.getByRole('button', { name: 'Show all' }).click()
  await page.getByRole('main').getByRole('button', { name: /Draw the logo/ }).waitFor()
  expect(t.errors).toEqual([])
})
