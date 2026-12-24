import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { git, repository, write } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { inToast, item, soon, undo } from './menu_kit'

// What the menus, keys and dialogs of Git do in a repository on this computer: each thing once, as a person reaches it.

const FILES = { 'src/a.ts': 'export const a = 1\n', 'src/b.ts': 'export const b = 1\n', 'src/c.ts': 'export const c = 1\n', 'docs/guide.md': '# Guide\n' }
const CHANGED = { 'src/a.ts': 'export const a = 2\n', 'src/b.ts': 'export const b = 2\n', 'src/c.ts': 'export const c = 2\nexport const d = 3\n' }
/** Answers a question of Cosmo's with `answer`; as a session it settles the conflict of `src/a.ts`. */
const agent = (answer: string): string => claude(`
if (args.includes('-p')) {
  fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, 'asked.txt'), fs.readFileSync(0, 'utf8'))
  process.stdout.write(${JSON.stringify(answer)}); return
}
heard(async (text) => {
  fs.writeFileSync(path.join(process.env.COSMO_HOME_DIR, 'told.txt'), text)
  if (/conflict/i.test(text)) fs.writeFileSync('src/a.ts', 'export const a = 5\\n')
  say('It is done.')
  await endTurn()
})`)
const view = async ({ page }: TestApp, name: string): Promise<void> => {
  await page.getByTestId('place-git').click()
  await page.getByRole('radiogroup', { name: 'Git' }).or(page.getByRole('group', { name: 'Git' })).or(page.getByRole('tablist', { name: 'Git' })).getByText(name, { exact: true }).click()
}
const files = ({ page }: TestApp) => page.getByRole('listbox', { name: 'Changes' })
const file = (t: TestApp, name: string) => files(t).getByRole('option', { name })
const more = ({ page }: TestApp): Promise<void> => page.getByRole('button', { name: 'More' }).last().click()
const text = (home: string, name: string): string => fs.readFileSync(path.join(home, name), 'utf8')

it('goes through the changed files with the keys and their menu', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES }, programs: { claude: agent('Count twice\n\nBoth counts were one short.') },
    prepare(home) {
      repository(path.join(home, 'shop'), { remote: true })
      write(path.join(home, 'shop'), CHANGED)
    }
  })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await view(t, 'Changes')
  await file(t, 'src/a.ts').click()
  await page.getByText('export const a = 2').waitFor()
  await files(t).focus()
  await page.keyboard.press('ArrowDown')
  await page.getByText('export const b = 2').waitFor()
  // Looked at, and on to the next one that was not.
  await page.keyboard.press('Space')
  await page.getByText('export const d = 3').waitFor()
  await soon(() => file(t, 'src/b.ts').locator('[aria-label="Not looked at"]').count()).toBe(1)
  await page.keyboard.press('ArrowUp')
  await page.getByText('export const b = 2').waitFor()
  await page.keyboard.press('s')
  await soon(() => git(shop, 'diff', '--cached', '--name-only')).toBe('src/b.ts')
  await page.getByText('Goes into the commit').waitFor()
  await t.shot('git-keys')
  await file(t, 'src/a.ts').click()
  await files(t).focus()
  await page.keyboard.press('Backspace')
  await soon(() => text(shop, 'src/a.ts')).toBe(FILES['src/a.ts'])
  await undo(t)
  await soon(() => text(shop, 'src/a.ts')).toBe(CHANGED['src/a.ts'])

  await file(t, 'src/a.ts').click({ button: 'right' })
  await t.shot('git-file-menu')
  await item(t, 'Copy Relative Path').click()
  await soon(() => t.copied()).toBe('src/a.ts')
  await file(t, 'src/a.ts').click({ button: 'right' })
  await item(t, 'Copy Path').click()
  await soon(() => t.copied()).toBe(path.join(shop, 'src/a.ts'))
  await file(t, 'src/a.ts').click({ button: 'right' })
  await item(t, 'Stage').click()
  await soon(() => git(shop, 'diff', '--cached', '--name-only')).toBe('src/a.ts\nsrc/b.ts')
  await soon(() => files(t).locator('[role=option][data-kind=staged]').count()).toBe(2)
  await file(t, 'src/a.ts').click({ button: 'right' })
  await item(t, 'Unstage').click()
  await soon(() => git(shop, 'diff', '--cached', '--name-only')).toBe('src/b.ts')
  await file(t, 'src/b.ts').click({ button: 'right' })
  await item(t, 'Not looked at').click()
  await soon(() => files(t).locator('[aria-label="Not looked at"]').count()).toBe(0)

  // Without words an agent writes them; the lines that go into the commit are what it is told of.
  await page.getByRole('button', { name: 'Let an agent write the message' }).click()
  const message = page.getByRole('textbox', { name: 'Commit message' })
  await soon(() => message.inputValue()).toBe('Count twice\n\nBoth counts were one short.')
  expect(text(home, 'asked.txt')).toContain('export const b = 2')
  await message.fill('')
  await page.getByRole('button', { name: 'Commit 1 file' }).click()
  await soon(() => git(shop, 'log', '-1', '--format=%B')).toBe('Count twice\n\nBoth counts were one short.')
  expect(git(shop, 'show', '--name-only', '--format=')).toBe('src/b.ts')
  await message.fill('The other counts')
  await message.press(`${MOD}+Enter`)
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toBe('The other counts')
  await page.getByRole('button', { name: 'Push 2 commits' }).waitFor()

  // Against something else than usual, and back.
  await more(t)
  await item(t, 'Compare with').hover()
  await item(t, 'A branch, tag or commit').click()
  const dialog = page.getByRole('dialog', { name: 'Compare with' })
  await dialog.getByRole('textbox').fill('HEAD~1')
  await t.shot('git-compare-with')
  await dialog.getByRole('textbox').press('Enter')
  await page.getByText('Against HEAD~1').waitFor()
  await soon(() => files(t).getByRole('option').count()).toBe(2)
  await more(t)
  await item(t, 'Compare with').hover()
  await item(t, 'As usual').click()
  await soon(() => page.getByText('Against HEAD~1').count()).toBe(0)
  write(shop, { 'src/a.ts': 'export const a = 7\n' })
  await file(t, 'src/a.ts').dblclick()
  await page.getByTestId('code-tab').filter({ hasText: 'a.ts' }).waitFor()
  expect(t.errors).toEqual([])
})

it('merges a branch into its base, says what conflicts, and lets an agent settle it', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES }, programs: { claude: agent('') },
    prepare(home) {
      const shop = path.join(home, 'shop')
      repository(shop)
      git(shop, 'worktree', 'add', '-q', path.join(home, 'gifts'), '-b', 'gifts')
      write(path.join(home, 'gifts'), { 'src/a.ts': 'export const a = 3\n' })
      git(path.join(home, 'gifts'), 'commit', '-qam', 'Three gifts')
      git(shop, 'worktree', 'add', '-q', path.join(home, 'cards'), '-b', 'cards')
      write(path.join(home, 'cards'), { 'src/card.ts': 'export const card = 1\n' })
      git(path.join(home, 'cards'), 'add', '-A')
      git(path.join(home, 'cards'), 'commit', '-qm', 'A card')
      write(shop, { 'src/a.ts': 'export const a = 4\n' })
      git(shop, 'commit', '-qam', 'Four on main')
    }
  })
  const { page, home } = t
  const [shop, gifts] = [path.join(home, 'shop'), path.join(home, 'gifts')]
  await view(t, 'Changes')
  const folders = page.getByRole('listbox', { name: 'Folders of the project' })
  await folders.getByRole('option', { name: /cards/ }).click()
  await page.getByRole('button', { name: 'Merge into main' }).click()
  await soon(() => git(shop, 'log', '--format=%s', 'main')).toContain('A card')
  await t.shot('git-merged')

  // This one does not fit: main stays as it is, and the branch is brought up to date first.
  await folders.getByRole('option', { name: /gifts/ }).click()
  await page.getByText('export const a = 3').waitFor()
  await page.getByRole('button', { name: 'Merge into main' }).click()
  await page.getByText(/conflicts?, nothing was merged/).waitFor()
  await t.shot('git-merge-stopped')
  expect(git(shop, 'status', '--porcelain')).toBe('')
  await inToast(t, 'Update from main')
  await page.getByRole('button', { name: 'Let the agent resolve 1 conflict' }).click()
  await soon(() => fs.existsSync(path.join(home, 'told.txt'))).toBe(true)
  await soon(() => text(gifts, 'src/a.ts')).toBe('export const a = 5\n')
  expect(t.errors).toEqual([])
})

it('does with a commit what its menu offers', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare(home) {
      const shop = path.join(home, 'shop')
      repository(shop)
      for (const n of [2, 3, 4]) {
        write(shop, { 'src/a.ts': `export const a = ${n}\n` })
        git(shop, 'commit', '-qam', `Count to ${n}`)
      }
    }
  })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await view(t, 'History')
  const list = page.getByRole('listbox', { name: 'History' })
  const on = async (name: string, ...steps: string[]): Promise<void> => {
    await list.getByText(name).click({ button: 'right' })
    for (const step of steps.slice(0, -1)) await item(t, step).hover()
    await item(t, steps.at(-1)!).click()
  }
  await on('Count to 2', 'New branch from here')
  await page.getByRole('textbox', { name: 'Name of the branch' }).fill('two')
  await t.shot('git-new-branch')
  await page.getByRole('checkbox', { name: 'Switch to it' }).click()
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: 'Create branch' }).click({ timeout: 1000 }).catch(() => {})
  await soon(() => git(shop, 'log', '-1', '--format=%s', 'two')).toBe('Count to 2')
  expect(git(shop, 'branch', '--show-current')).toBe('main')
  await on('Count to 3', 'New tag here')
  await page.getByRole('textbox', { name: 'Name of the tag' }).fill('three')
  await page.keyboard.press('Enter')
  await soon(() => git(shop, 'tag')).toBe('three')
  await on('Count to 3', 'Copy hash')
  await soon(() => t.copied()).toBe(git(shop, 'rev-parse', 'three'))

  // Taken back by a new commit; where that does not fit, it stops and says so.
  await on('Count to 4', 'Revert')
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toContain('Revert "Count to 4"')
  expect(text(shop, 'src/a.ts')).toBe('export const a = 3\n')
  await on('Count to 2', 'Revert')
  await page.getByText('Conflicts to resolve').first().waitFor()
  await t.shot('git-revert-stopped')
  await inToast(t, 'Show changes')
  await more(t)
  await item(t, /Give up the/).click()
  await page.getByRole('dialog').getByRole('button', { name: /Give up/ }).click()
  await soon(() => git(shop, 'status', '--porcelain')).toBe('')

  await view(t, 'History')
  await list.getByText('Count to 3').waitFor()
  await on('Count to 3', 'Move main here', 'Keep the changes, staged')
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toBe('Count to 3')
  await undo(t)
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toContain('Revert')
  await on('Count to 2', 'Move main here', 'Throw all changes away')
  await page.getByRole('dialog').getByRole('button', { name: 'Throw all changes away' }).click()
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toBe('Count to 2')
  await soon(() => text(shop, 'src/a.ts')).toBe('export const a = 2\n')
  await undo(t)
  await soon(() => text(shop, 'src/a.ts')).toBe('export const a = 3\n')

  await on('Count to 2', 'Compare with')
  const dialog = page.getByRole('dialog', { name: 'Compare with' })
  await dialog.getByRole('textbox').fill('thr')
  await dialog.getByRole('menuitem', { name: 'three' }).or(dialog.getByText('three', { exact: true })).first().click()
  await page.getByRole('heading', { name: /compared with three/ }).waitFor()
  await page.getByRole('button', { name: 'The other way round' }).click()
  await page.getByRole('heading', { name: /^three compared with/ }).waitFor()
  await t.shot('git-compared')

  await on('Count to 2', 'Check out')
  await page.getByRole('dialog').getByRole('button', { name: 'Check out' }).click()
  await soon(() => git(shop, 'branch', '--show-current')).toBe('')
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toBe('Count to 2')
  await page.getByRole('textbox', { name: 'Search commits' }).fill('start')
  await soon(() => list.getByRole('option').count()).toBe(1)
  expect(t.errors).toEqual([])
})

it('does with a branch and a tag what their menus offer', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare(home) {
      const shop = path.join(home, 'shop')
      repository(shop, { remote: true })
      git(shop, 'branch', 'gifts')
      git(shop, 'tag', 'v1')
      git(shop, 'worktree', 'add', '-q', path.join(home, 'cards'), '-b', 'cards')
      git(shop, 'push', '-q', 'origin', 'gifts:far')
      git(shop, 'fetch', '-q')
    }
  })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await view(t, 'History')
  const list = page.getByRole('listbox', { name: 'Branches' })
  const on = async (name: string, what: string): Promise<void> => {
    await list.getByRole('option', { name }).click({ button: 'right' })
    await item(t, what).click()
  }
  await on('gifts', 'Copy the name')
  await soon(() => t.copied()).toBe('gifts')
  await on('gifts', 'Rename')
  const name = page.getByRole('textbox', { name: 'Name of the branch' })
  expect(await name.inputValue()).toBe('gifts')
  await name.fill('presents')
  await page.keyboard.press('Enter')
  await soon(() => git(shop, 'branch', '--list', 'presents')).toContain('presents')
  await on('presents', 'Switch to it')
  await soon(() => git(shop, 'branch', '--show-current')).toBe('presents')
  // A branch of the remote comes here by switching to it; Enter does the same.
  await list.getByRole('option', { name: 'far' }).last().click()
  await list.focus()
  await page.keyboard.press('Enter')
  await soon(() => git(shop, 'branch', '--show-current')).toBe('far')
  await list.getByRole('option', { name: 'v1' }).click({ button: 'right' })
  await t.shot('git-tag-menu')
  await item(t, 'Delete').click()
  await soon(() => git(shop, 'tag')).toBe('')
  await undo(t)
  await soon(() => git(shop, 'tag')).toBe('v1')
  await on('presents', 'New branch from here')
  await name.fill('ribbons')
  await page.keyboard.press('Enter')
  await soon(() => git(shop, 'branch', '--list', 'ribbons')).toContain('ribbons')
  await on('cards', 'Show its changes')
  await page.getByRole('listbox', { name: 'Folders of the project' }).getByRole('option', { name: /cards/, selected: true }).waitFor()

  await view(t, 'History')
  await page.getByRole('textbox', { name: 'Find a branch or tag' }).fill('rib')
  await soon(() => list.getByRole('option').filter({ hasNotText: 'Branches' }).count()).toBe(1)
  await page.keyboard.press('Escape')
  await on('ribbons', 'Make a worktree')
  await page.getByRole('dialog').getByText(/ribbons/).first().waitFor()
  await t.shot('git-branch-worktree')
  expect(t.errors).toEqual([])
})

it('keeps what was put away until it is wanted or thrown away', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare(home) {
      repository(path.join(home, 'shop'))
      write(path.join(home, 'shop'), CHANGED)
    }
  })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await view(t, 'Changes')
  await more(t)
  await item(t, 'Put changes away').click()
  await soon(() => git(shop, 'status', '--porcelain')).toBe('')
  await page.getByRole('button', { name: 'Take back and keep here, too' }).focus()
  await page.keyboard.press('Enter')
  await soon(() => text(shop, 'src/a.ts')).toBe(CHANGED['src/a.ts'])
  expect(git(shop, 'stash', 'list')).not.toBe('')
  // It does not fit over what is there: nothing is lost, and that is said.
  write(shop, { 'src/a.ts': 'export const a = 9\n' })
  await page.getByRole('button', { name: 'Take back', exact: true }).focus()
  await page.keyboard.press('Enter')
  await page.getByText('The changes were not taken back').or(page.getByText('That did not work')).first().waitFor()
  await t.shot('git-stash-refused')
  expect(text(shop, 'src/a.ts')).toBe('export const a = 9\n')
  await page.getByRole('button', { name: 'Delete', exact: true }).focus()
  await page.keyboard.press('Enter')
  await soon(() => git(shop, 'stash', 'list')).toBe('')
  await undo(t)
  await soon(() => git(shop, 'stash', 'list')).not.toBe('')
  expect(t.errors).toEqual([])
})

it('makes a folder without git a repository', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES } })
  const { page, home } = t
  const shop = path.join(home, 'shop')
  await page.getByTestId('place-git').click()
  await page.getByText('Not a git repository').first().waitFor()
  await t.shot('git-none')
  await page.getByRole('button', { name: 'Create a repository' }).click()
  await soon(() => fs.existsSync(path.join(shop, '.git'))).toBe(true)
  await page.getByRole('textbox', { name: 'Commit message' }).fill('Start')
  await t.shot('git-first')
  await page.getByRole('button', { name: /^Commit \d+ files?$/ }).click()
  await soon(() => git(shop, 'log', '-1', '--format=%s')).toBe('Start')
  expect(t.errors).toEqual([])
})
