import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { launch, type TestApp } from './harness'

const DAY = 86_400_000
const at = (back: number): Date => new Date(Date.now() - back * DAY)
const dateOf = (day: Date): string => [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-')

/** A conversation of Claude Code in `folder`, with a request on each of these days; every number is made up. */
function claude(home: string, folder: string, id: string, days: readonly number[], model = 'claude-opus-5-6'): void {
  const file = path.join(home, '.claude/projects', folder.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
  const lines = days.map((back, i) => ({
    type: 'assistant', cwd: folder, sessionId: id, timestamp: at(back).toISOString(), requestId: `${id}-${i}`,
    message: { id: `${id}-${i}`, model, content: [], usage: { input_tokens: 2400, output_tokens: 21_000 + back * 900, cache_read_input_tokens: 2_100_000 + (back % 4) * 700_000, cache_creation_input_tokens: 160_000 } }
  }))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, [{ type: 'user', cwd: folder, sessionId: id, timestamp: at(days[0]!).toISOString(), message: { role: 'user', content: 'Add discount codes' } }, ...lines].map((line) => `${JSON.stringify(line)}\n`).join(''))
}

/** What agents without records told Cosmo, as it is noted. */
function told({ home }: TestApp, rows: readonly [agent: string, model: string, back: number, tokens: number, cost: number | null][]): void {
  const db = new DatabaseSync(path.join(home, 'shop/.cosmo/runs/sessions.db'), { timeout: 2000 })
  const add = db.prepare('INSERT INTO usage (agent, conversation, turn, day, model, input, output, cache_read, cache_write, cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
  for (const [i, [agent, model, back, tokens, cost]] of rows.entries()) add.run(agent, 'c', `t:${i}`, dateOf(at(back)), model, tokens / 4, tokens / 100, tokens, cost)
  db.close()
}

it('shows what each agent used in this project, and nothing of others', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {}, payments: {} } })
  const { page, home } = t
  await page.getByRole('radio', { name: 'Usage' }).click()
  await page.getByText('No tokens used yet').waitFor()
  await page.getByText('What the agents use in this project shows here.').waitFor()
  await t.shot('project-usage-empty')

  const shop = path.join(home, 'shop')
  claude(home, shop, 'one', [24, 23, 20, 17, 16, 9, 8, 6, 3, 2, 1, 0])
  claude(home, path.join(shop, 'web'), 'two', [15, 14, 5, 1], 'claude-haiku-5-5')
  claude(home, shop, 'old', [50])
  claude(home, path.join(home, 'payments'), 'other', [1], 'claude-sonnet-5')
  told(t, [
    ['codex', 'gpt-6.2-sol', 13, 5_200_000, 3.4], ['codex', 'gpt-6.2-sol', 6, 3_100_000, 2.05], ['antigravity', 'gemini-4-neon-high', 9, 2_600_000, 2.7], ['antigravity', 'gemini-4-neon-high', 2, 1_900_000, 1.98],
    ['opencode', 'opencode/deepseek-v4.1-flash-free', 2, 1_200_000, 0], ['grok', 'grok-4.7', 1, 900_000, 0.95], ['kimi', 'kimi-k3', 0, 700_000, null]
  ])
  await page.getByRole('button', { name: 'Read again' }).click()
  const agents = page.getByTestId('usage-agents')
  const rows = (): Promise<string[]> => agents.locator('tr:not([data-model]) td:first-child').allInnerTexts()
  await expect.poll(rows).toEqual(['Claude Code', 'Codex', 'Antigravity', 'OpenCode', 'Grok', 'Kimi Code'])
  await agents.getByText('claude-haiku-5-5').waitFor()
  await agents.getByText('not priced').first().waitFor()
  expect(await agents.getByText('claude-sonnet-5').count()).toBe(0)
  await page.mouse.move(0, 0)
  await t.shot('project-usage')
  await t.shotOther('project-usage')

  // The day under the pointer is read out, with who used it.
  await page.getByTestId('usage-chart').focus()
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowLeft')
  await page.locator('figcaption').getByText(/^Grok/).waitFor()
  await t.shot('project-usage-day')

  const tokens = (): Promise<string> => page.getByTestId('usage-tokens').innerText()
  const month = await tokens()
  await page.getByRole('button', { name: 'Period' }).click()
  await page.getByRole('menuitemradio', { name: 'All time' }).click()
  await expect.poll(tokens).not.toBe(month)
  expect(await page.getByTestId('usage-chart').locator('> [class*="day"]').count()).toBe(51)
  await t.shot('project-usage-all')
  await page.getByText(/^Counts what ran in this project/).scrollIntoViewIfNeeded()
  await t.shot('project-usage-end')

  // Another project has its own numbers.
  await page.evaluate((root) => window.cosmo.call('workspaces.open', [root]), path.join(home, 'payments'))
  await page.getByTestId('project').click()
  await page.getByRole('menuitemradio', { name: /payments/ }).click()
  await page.getByRole('radio', { name: 'Usage' }).click()
  await agents.getByText('claude-sonnet-5').waitFor()
  expect(await rows()).toEqual(['Claude Code'])
  expect(t.errors).toEqual([])
})
