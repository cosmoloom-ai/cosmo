import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { asked, GH, hub, readHub } from './gh'
import { git, repository, write } from './git_tools'
import { launch, type TestApp } from './harness'

const FILES = { 'src/cart.ts': 'export const cart = []\n', 'src/price.ts': 'export const price = 1\n', 'notes.md': '# Notes\n' }

const view = async ({ page }: TestApp, name: string): Promise<void> => {
  await page.getByTestId('place-git').click()
  await page.getByRole('radiogroup', { name: 'Git' }).or(page.getByRole('group', { name: 'Git' })).or(page.getByRole('tablist', { name: 'Git' })).getByText(name, { exact: true }).click()
}
/** As a person does: a message ignores clicks right after it came. */
const undo = async ({ page }: TestApp): Promise<void> => {
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Undo' }).last().click()
}
const more = async ({ page }: TestApp, item: string): Promise<void> => {
  await page.getByRole('region', { name: 'Changes' }).getByRole('button', { name: 'More' }).click()
  await page.waitForTimeout(150)
  await page.getByRole('menuitem', { name: item }).click()
}
const text = (dir: string, file: string): string | null => (fs.existsSync(path.join(dir, file)) ? fs.readFileSync(path.join(dir, file), 'utf8') : null)
const last = (dir: string, format: string, rev = 'HEAD'): string => git(dir, 'log', '-1', `--format=${format}`, rev)

it('throws away the changes of a file and brings them back, but never over what came after', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir)
      write(dir, { 'src/cart.ts': 'export const cart = [1]\n' })
      git(dir, 'add', 'src/cart.ts')
      write(dir, { 'src/cart.ts': 'export const cart = [1, 2]\n', 'new.txt': 'only here\n' })
      fs.rmSync(path.join(dir, 'src/price.ts'))
    }
  })
  const { page, home } = t
  const dir = path.join(home, 'shop')
  await view(t, 'Changes')
  const files = page.getByRole('listbox', { name: 'Changes' })
  const discard = async (name: string): Promise<void> => {
    await files.getByRole('option', { name }).last().click({ button: 'right' })
    await page.waitForTimeout(150)
    await page.getByRole('menuitem', { name: 'Discard changes' }).click()
    await page.getByText(`Changes to ${name} discarded`).waitFor()
  }

  // What was staged stays; only what came after it goes.
  await discard('src/cart.ts')
  expect(text(dir, 'src/cart.ts')).toBe('export const cart = [1]\n')
  await t.shot('risky-discarded')
  await undo(t)
  await expect.poll(() => text(dir, 'src/cart.ts')).toBe('export const cart = [1, 2]\n')
  expect(git(dir, 'show', ':src/cart.ts')).toBe('export const cart = [1]')

  await discard('new.txt')
  expect(text(dir, 'new.txt')).toBeNull()
  await undo(t)
  await expect.poll(() => text(dir, 'new.txt')).toBe('only here\n')

  await discard('src/price.ts')
  expect(text(dir, 'src/price.ts')).toBe(FILES['src/price.ts'])
  await undo(t)
  await expect.poll(() => text(dir, 'src/price.ts')).toBeNull()

  // Something else wrote the file since: that text stays, and the message says so.
  await discard('src/cart.ts')
  write(dir, { 'src/cart.ts': 'export const cart = [9]\n' })
  await undo(t)
  await page.getByText(/src\/cart\.ts/).last().waitFor()
  await page.waitForTimeout(300)
  expect(text(dir, 'src/cart.ts')).toBe('export const cart = [9]\n')
  expect(t.errors).toEqual([])
})

it('changes the last commit with a way back, and replaces it on the remote only over its own copies', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare: (home) => {
      const dir = path.join(home, 'shop')
      repository(dir, { remote: true })
      git(dir, 'switch', '-qc', 'gifts')
      write(dir, { 'gift.md': 'Gifts\n' })
      git(dir, 'add', '-A')
      git(dir, 'commit', '-qm', 'Sell gifs')
      git(dir, 'push', '-q', '-u', 'origin', 'gifts')
      write(dir, { 'src/cart.ts': 'export const cart = [1]\n', 'src/price.ts': 'export const price = 2\n' })
      git(dir, 'add', 'src/cart.ts')
    }
  })
  const { page, home } = t
  const [dir, origin] = [path.join(home, 'shop'), path.join(home, 'shop.git')]
  await view(t, 'Changes')
  await page.getByRole('listbox', { name: 'Changes' }).waitFor()
  const before = git(dir, 'rev-parse', 'HEAD')

  const amend = async (message: string): Promise<void> => {
    await more(t, 'Change the last commit…')
    const dialog = page.getByRole('dialog')
    await dialog.getByText('a forced push later').or(dialog.getByText('goes into it as well')).waitFor()
    await dialog.getByRole('textbox').fill(message)
    await dialog.getByRole('button', { name: 'Change commit' }).click()
    await page.getByText('Last commit changed').waitFor()
  }
  await amend('Sell gifts')
  expect(last(dir, '%s')).toBe('Sell gifts')
  expect(git(dir, 'show', '--format=', '--name-only', 'HEAD').split('\n')).toEqual(['gift.md', 'src/cart.ts'])
  expect(git(dir, 'diff', '--name-only')).toBe('src/price.ts')
  await t.shot('risky-amended')
  await undo(t)
  await expect.poll(() => git(dir, 'rev-parse', 'HEAD')).toBe(before)
  expect(git(dir, 'diff', '--cached', '--name-only')).toBe('src/cart.ts')
  expect(git(dir, 'diff', '--name-only')).toBe('src/price.ts')

  // Rewritten for good now, and nothing left to commit: it takes the place of its older copy, after a question.
  git(dir, 'stash', '-q')
  await amend('Sell gifts, wrapped')
  await page.getByRole('button', { name: 'Replace 1 commit' }).click()
  const sure = page.getByRole('dialog')
  await sure.getByText('Replace what is on origin/gifts?').waitFor()
  await t.shot('risky-force')
  await t.shotOther('risky-force')

  // Somebody pushes while the question is open, and a fetch in a terminal even brings it here: theirs stays.
  const other = path.join(home, 'other')
  git(home, 'clone', '-q', '-b', 'gifts', origin, other)
  write(other, { 'theirs.md': 'Theirs\n' })
  git(other, 'add', '-A')
  git(other, 'commit', '-qm', 'Of a colleague')
  git(other, 'push', '-q')
  await sure.getByRole('button', { name: 'Force push with lease' }).click()
  await sure.getByText(/stale info|rejected/).first().waitFor()
  expect(last(origin, '%s', 'gifts')).toBe('Of a colleague')
  git(dir, 'fetch', '-q')
  await sure.getByRole('button', { name: 'Force push with lease' }).click()
  await sure.getByText('the branch on the remote has commits that this one does not have').waitFor()
  await sure.getByText('make way for 1 commit from here').waitFor()
  await t.shot('risky-force-refused')
  expect(last(origin, '%s', 'gifts')).toBe('Of a colleague')
  await sure.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('button', { name: 'Replace 1 commit' }).waitFor({ state: 'detached' })

  // Without them it goes.
  git(other, 'reset', '-q', '--hard', 'HEAD~')
  git(other, 'push', '-q', '--force')
  git(dir, 'fetch', '-q')
  await page.getByRole('button', { name: 'Replace 1 commit' }).click()
  await sure.getByRole('button', { name: 'Force push with lease' }).click()
  await expect.poll(() => last(origin, '%s', 'gifts')).toBe('Sell gifts, wrapped')
  await sure.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

/** main and `other` changed the same line; `other` has a commit before that which fits. */
function twoSides(home: string): void {
  const dir = path.join(home, 'shop')
  repository(dir)
  git(dir, 'switch', '-qc', 'other')
  write(dir, { 'gift.md': 'Gifts\n' })
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'Sell gift cards')
  write(dir, { 'src/cart.ts': 'export const cart = [2]\n' })
  git(dir, 'commit', '-qam', 'Two in the cart')
  git(dir, 'switch', '-q', 'main')
  write(dir, { 'src/cart.ts': 'export const cart = [3]\n' })
  git(dir, 'commit', '-qam', 'Three in the cart')
  // Of the user, not committed.
  write(dir, { 'notes.md': '# Notes\n\nMine, not committed.\n' })
}

it('takes commits over and back, and gives up what stopped without touching other work', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, prepare: twoSides })
  const { page, home } = t
  const dir = path.join(home, 'shop')
  const mine = text(dir, 'notes.md')
  await view(t, 'History')
  const list = page.getByRole('listbox', { name: 'History' })
  const onCommit = async (subject: string, item: string): Promise<void> => {
    await view(t, 'History')
    await list.getByText(subject, { exact: true }).first().click({ button: 'right' })
    await page.waitForTimeout(150)
    await page.getByRole('menuitem', { name: item, exact: true }).click()
  }
  await onCommit('Sell gift cards', 'Cherry-pick onto main')
  await expect.poll(() => last(dir, '%s')).toBe('Sell gift cards')
  await onCommit('Three in the cart', 'Revert')
  await expect.poll(() => last(dir, '%s')).toBe('Revert "Three in the cart"')
  expect(text(dir, 'src/cart.ts')).toBe(FILES['src/cart.ts'])
  git(dir, 'reset', '-q', '--keep', 'HEAD~')
  const head = git(dir, 'rev-parse', 'HEAD')

  // One that does not fit stops, says so and leads to the files; given up, all is as it was.
  const giveUp = async (what: string): Promise<void> => {
    await more(t, `Give up the ${what}`)
    const sure = page.getByRole('dialog')
    await sure.getByText('Conflicts you resolved are lost').waitFor()
    await sure.getByRole('button', { name: `Give up the ${what}` }).click()
    await sure.waitFor({ state: 'detached' })
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
    expect(text(dir, 'src/cart.ts')).toBe('export const cart = [3]\n')
    expect(text(dir, 'notes.md')).toBe(mine)
    expect(git(dir, 'status', '--porcelain')).toBe('M notes.md')
  }
  await onCommit('Two in the cart', 'Cherry-pick onto main')
  await page.getByText('Conflicts to resolve').waitFor()
  await t.shot('risky-pick-stopped')
  await t.shotOther('risky-pick-stopped')
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Show changes' }).click()
  await page.getByRole('listbox', { name: 'Changes' }).getByRole('option', { name: 'src/cart.ts' }).waitFor()
  await giveUp('cherry-pick')

  try { git(dir, 'merge', '-q', 'other') } catch { /* It stops: both changed the same line. */ }
  await giveUp('merge')

  // Resolved and finished, it is one commit, and the user's own file is still not in it.
  await onCommit('Two in the cart', 'Cherry-pick onto main')
  await expect.poll(() => git(dir, 'diff', '--name-only', '--diff-filter=U')).toBe('src/cart.ts')
  await view(t, 'Changes')
  await page.getByRole('listbox', { name: 'Changes' }).getByRole('option', { name: 'src/cart.ts' }).click()
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect.poll(() => git(dir, 'diff', '--name-only', '--diff-filter=U')).toBe('')
  await page.getByRole('button', { name: 'Finish the cherry-pick' }).click()
  await expect.poll(() => last(dir, '%s')).toBe('Two in the cart')
  expect(git(dir, 'show', '--format=', '--name-only', 'HEAD')).toBe('src/cart.ts')
  expect(text(dir, 'notes.md')).toBe(mine)
  expect(fs.existsSync(path.join(dir, '.git/CHERRY_PICK_HEAD'))).toBe(false)
  expect(t.errors).toEqual([])
})

it('gives up a rebase and is back on the branch as it was', async () => {
  await using t = await launch({
    trusted: true, projects: { shop: FILES },
    prepare: (home) => {
      twoSides(home)
      const dir = path.join(home, 'shop')
      git(dir, 'checkout', '-q', 'notes.md')
      git(dir, 'switch', '-q', 'other')
      try { git(dir, 'rebase', 'main') } catch { /* It stops at the second commit. */ }
    }
  })
  const { page, home } = t
  const dir = path.join(home, 'shop')
  const head = git(dir, 'rev-parse', 'other')
  await view(t, 'Changes')
  await page.getByRole('listbox', { name: 'Changes' }).getByRole('option', { name: 'src/cart.ts' }).waitFor()
  await t.shot('risky-rebase')
  await more(t, 'Give up the rebase')
  await page.getByRole('dialog').getByRole('button', { name: 'Give up the rebase' }).click()
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  expect(git(dir, 'symbolic-ref', '--short', 'HEAD')).toBe('other')
  expect(git(dir, 'rev-parse', 'HEAD')).toBe(head)
  expect(text(dir, 'src/cart.ts')).toBe('export const cart = [2]\n')
  expect(t.errors).toEqual([])
})

it('lets a pull request wait for its checks or in the merge queue, and merges a stack', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, programs: { gh: GH }, prepare: (home) => (repository(path.join(home, 'shop'), { remote: true }), hub(home)) })
  const { page, home } = t
  const change = (number: number | null, more: Record<string, unknown>): void => {
    const now = readHub(home) as Record<string, unknown> & ReturnType<typeof readHub>
    if (number === null) Object.assign(now, more)
    else Object.assign(now.pulls.find((pull) => pull.number === number)!, more)
    fs.writeFileSync(path.join(home, 'github.json'), JSON.stringify(now))
  }
  const pull = (number: number): Record<string, unknown> => readHub(home).pulls.find((one) => one.number === number)!
  const merges = (): string[] => asked(home).filter((line) => line.startsWith('pr merge'))
  const merge = async (item: string): Promise<void> => {
    await page.getByRole('button', { name: /^Merge #/ }).click()
    await page.getByRole('menuitem', { name: item }).first().waitFor()
    await page.waitForTimeout(150)
    await page.getByRole('menuitem', { name: item }).first().click()
  }
  change(12, { standing: 'BLOCKED' })
  await view(t, 'Pull requests')
  const list = page.getByRole('listbox', { name: 'Pull requests' })
  await list.getByText('Count what is in the cart').click()

  await page.getByRole('button', { name: /^Merge #/ }).click()
  await page.getByRole('menuitem', { name: 'When the checks pass' }).first().waitFor()
  await t.shot('risky-auto-merge')
  // Escape closes the menu, not the pull request under it.
  await page.keyboard.press('Escape')
  await page.getByRole('menuitem').first().waitFor({ state: 'detached' })
  await merge('When the checks pass')
  await expect.poll(() => pull(12).auto).toBe(true)
  expect(pull(12).state).toBe('OPEN')
  await merge('Disable auto-merge')
  await expect.poll(() => pull(12).auto).toBe(false)
  expect(merges()).toEqual(['pr merge 12 --auto --squash', 'pr merge 12 --disable-auto'])

  // Where the base has a queue nothing is "merged": it is in the queue, and can leave it.
  change(null, { queue: true })
  await page.getByRole('button', { name: /^Merge #/ }).click()
  await page.getByRole('menuitem', { name: 'Put it into the merge queue' }).waitFor()
  await t.shot('risky-queue')
  await t.shotOther('risky-queue')
  await page.keyboard.press('Escape')
  await merge('Put it into the merge queue')
  await page.getByText('#12 is in the merge queue').waitFor()
  expect(pull(12)).toMatchObject({ queued: true, state: 'OPEN' })
  await merge('Take it out of the merge queue')
  await expect.poll(() => pull(12).queued).toBe(false)

  // A stack goes in at once, the lowest first.
  await list.getByText('Pay with a gift card').click()
  await page.getByRole('button', { name: 'Merge these 2' }).click()
  const sure = page.getByRole('dialog')
  await sure.getByText('#12 Count what is in the cart').waitFor()
  await t.shot('risky-stack')
  await page.keyboard.press('Escape')
  await sure.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Merge these 2' }).click()
  await sure.getByRole('button', { name: 'Merge these 2' }).click()
  await page.getByText('2 pull requests are in the merge queue').waitFor()
  expect([pull(12).queued, pull(13).queued]).toEqual([true, true])
  change(12, { queued: false })
  change(13, { queued: false })
  change(null, { queue: false })
  await page.getByRole('button', { name: 'Merge these 2' }).click()
  await sure.getByRole('button', { name: 'Merge these 2' }).click()
  await expect.poll(() => [pull(12).state, pull(13).state]).toEqual(['MERGED', 'MERGED'])
  expect(t.errors).toEqual([])
})
