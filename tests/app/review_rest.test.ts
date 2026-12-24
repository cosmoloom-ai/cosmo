import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { git, repository, write } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { soon, until } from './menu_kit'

// Changes, by what stands on each file's row, and a commit whose message an agent writes.

const WIDE = `export const words = '${'long '.repeat(60)}'\n`
/** Answers a question without a session, as `claude -p` does. */
const answers = (text: string): string => `
if (args.includes('--version')) { console.log('2.9.0 (Claude Code)'); process.exit() }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'ada@example.com' })); process.exit() }
if (args.includes('-p')) {
  let asked = ''
  process.stdin.on('data', (data) => (asked += data))
  process.stdin.on('end', () => {
    fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, 'asked.txt'), asked)
    if (fs.existsSync(path.join(process.env.COSMO_HOME_DIR, 'refuse'))) { console.error('You have reached your limit'); process.exit(1) }
    console.log(${JSON.stringify(text)})
  })
}`
const start = (): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { 'a.ts': 'export const a = 1\n', 'b.ts': 'export const b = 1\n', 'wide.ts': WIDE } }, programs: { claude: answers('Sell tea by weight\n\nThe price is for a hundred grams.') },
  prepare: (home) => {
    repository(path.join(home, 'shop'))
    write(path.join(home, 'shop'), { 'a.ts': 'export const a = 2\n', 'b.ts': 'export const b = 2\n', 'wide.ts': WIDE.replace('words', 'texts') })
  }
})
/** What is staged and what is only changed. */
const status = (t: TestApp): string => [['--cached'], []].map((staged) => git(path.join(t.home, 'shop'), 'diff', '--name-only', ...staged).trim().split('\n').join(' ')).join(' | ')

it('stages, marks and takes back a file from its row, and has an agent write the message', async () => {
  await using t = await start()
  const { page } = t
  await page.getByTestId('place-git').click()
  const row = (name: string) => page.getByRole('option', { name, exact: true })
  await row('a.ts').hover()
  await row('a.ts').getByRole('button', { name: 'Stage' }).click()
  await until(() => expect(status(t)).toBe('a.ts | b.ts wide.ts'))
  // The row is drawn anew in the other part: only then does the pointer find it.
  await page.locator('[role=option][data-kind=staged]').waitFor()
  await row('a.ts').hover()
  await t.shot('changes-row')
  await row('a.ts').getByRole('button', { name: 'Unstage' }).click()
  await until(() => expect(status(t)).toBe(' | a.ts b.ts wide.ts'))
  await page.locator('[role=option][data-kind=staged]').waitFor({ state: 'detached' })
  await row('a.ts').hover()
  await row('a.ts').getByRole('button', { name: 'Looked at' }).click()
  await row('a.ts').hover()
  await row('a.ts').getByRole('button', { name: 'Not looked at' }).click()
  await row('b.ts').hover()
  await row('b.ts').getByRole('button', { name: 'Discard changes' }).click()
  await until(() => expect(status(t)).toBe(' | a.ts wide.ts'))

  // The agent's words come into the box; what fails says why.
  const refuse = path.join(t.home, 'refuse')
  fs.writeFileSync(refuse, '')
  await page.getByRole('button', { name: 'Let an agent write the message' }).click()
  await page.getByText('No message was written').waitFor()
  await page.getByText(/You have reached your limit/).waitFor()
  fs.rmSync(refuse)
  await page.getByRole('button', { name: 'Let an agent write the message' }).click()
  const box = page.getByRole('main').getByRole('textbox').last()
  await soon(() => box.inputValue()).toBe('Sell tea by weight\n\nThe price is for a hundred grams.')
  expect(fs.readFileSync(path.join(t.home, 'asked.txt'), 'utf8')).toContain('export const a = 2')
  await t.shot('commit-written')
  // Emptied and sent with the keys: the agent is asked again, and it is committed with its words.
  await box.fill('')
  await box.press(`${MOD}+Enter`)
  await soon(() => git(path.join(t.home, 'shop'), 'log', '-1', '--format=%B').trim()).toBe('Sell tea by weight\n\nThe price is for a hundred grams.')
  expect(status(t)).toBe(' | ')
})

it('moves long lines sideways, both halves together', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: { 'wide.ts': WIDE } }, programs: {}, prefs: { diff: { split: true, wrap: false, spaces: false, authors: false } },
    prepare: (home) => {
      repository(path.join(home, 'shop'))
      write(path.join(home, 'shop'), { 'wide.ts': WIDE.replace("'\n", "end'\n") })
    }
  })
  const { page } = t
  await page.getByTestId('place-git').click()
  await page.getByRole('option', { name: 'wide.ts', exact: true }).click()
  const lines = page.getByRole('group', { name: 'wide.ts' })
  await lines.waitFor()
  const place = (await lines.boundingBox())!
  /** Where the last word is on each side, from the left edge of the lines. */
  const ends = () => lines.locator('code').evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().right - one.closest('[role=group]')!.getBoundingClientRect().left)))
  await soon(async () => (await ends()).length).toBe(2)
  const before = await ends()
  await page.mouse.move(place.x + 80, place.y + 30)
  await page.mouse.wheel(300, 0)
  await soon(async () => (await ends())[0]! - before[0]!).toBeLessThan(-200)
  const after = await ends()
  expect(after[0]! - before[0]!).toBe(after[1]! - before[1]!)
  await t.shot('diff-shifted')
  // To the very end, and no further than that.
  await page.mouse.wheel(20_000, 0)
  await page.waitForTimeout(300)
  await t.shot('diff-shifted-end')
  expect((await ends())[1]).toBeLessThanOrEqual(place.width + 2)
  expect((await ends())[1]).toBeGreaterThan(place.width / 2)
  expect(t.errors).toEqual([])
})
