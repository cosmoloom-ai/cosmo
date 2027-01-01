import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { expect, it } from 'vitest'
import { git, repository, write } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { item, soon, until } from './menu_kit'

// Corners a person comes to seldom: what cannot go into the bin, a commit that is refused, a branch that cannot be taken, a port that is not there.

const start = (more: Parameters<typeof launch>[0] = {}, prepare: (dir: string) => void = () => {}): Promise<TestApp> => launch({
  trusted: true, projects: { shop: { 'a.ts': 'export const a = 1\n', 'b.ts': 'export const b = 1\n', 'docs/old.md': '# Old\n' } },
  prepare: (home) => {
    repository(path.join(home, 'shop'))
    prepare(path.join(home, 'shop'))
  },
  ...more
})

it('deletes for good what cannot go into the bin, after asking', async () => {
  await using t = await start()
  const { page } = t
  // Where the bin of this test would be stands a file.
  fs.mkdirSync(path.join(t.home, '.local/share'), { recursive: true })
  fs.writeFileSync(path.join(t.home, '.local/share/Trash'), '')
  await page.getByTestId('place-code').click()
  const tree = page.getByTestId('file-tree')
  const row = tree.getByText('b.ts', { exact: true })
  await row.click()
  const remove = async (): Promise<void> => {
    await row.click({ button: 'right' })
    await item(t, 'Delete').click()
    await page.getByRole('alertdialog', { name: 'Delete b.ts for good?' }).or(page.getByRole('dialog', { name: 'Delete b.ts for good?' })).waitFor()
  }
  const file = path.join(t.home, 'shop/b.ts')
  await remove()
  await t.shot('code-no-bin')
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.waitForTimeout(300)
  expect(fs.existsSync(file)).toBe(true)
  await remove()
  await page.getByRole('button', { name: 'Delete for good' }).click()
  await until(() => expect(fs.existsSync(file)).toBe(false))
  await row.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('commits with the keys, says why a commit is refused, and goes back to the list with Escape', async () => {
  await using t = await start({}, (dir) => {
    write(dir, { 'a.ts': 'export const a = 2\n' })
    write(dir, { '.git/hooks/pre-commit': '#!/bin/sh\n[ -f allow ] || { echo "The tests of the shop fail"; exit 1; }\n' })
    fs.chmodSync(path.join(dir, '.git/hooks/pre-commit'), 0o755)
  })
  const { page } = t
  const dir = path.join(t.home, 'shop')
  await page.getByTestId('place-git').click()
  const row = page.getByRole('option', { name: 'a.ts', exact: true })
  await row.click()
  const lines = page.getByRole('group', { name: 'a.ts' })
  await lines.waitFor()
  // Enter goes into the lines, Escape back to the list.
  await page.getByRole('listbox').first().focus()
  await page.keyboard.press('Enter')
  await soon(() => lines.evaluate((box) => box === document.activeElement)).toBe(true)
  await page.keyboard.press('Escape')
  await soon(() => page.evaluate(() => document.activeElement?.getAttribute('role'))).toBe('listbox')

  const box = page.getByRole('textbox', { name: 'Commit message' })
  await box.fill('Raise a')
  await box.press(`${MOD}+Enter`)
  await page.getByText('The tests of the shop fail').waitFor()
  await t.shot('git-commit-refused')
  expect(await box.inputValue()).toBe('Raise a')
  expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('1')
  fs.writeFileSync(path.join(dir, '.git/info/exclude'), '.cosmo/\nallow\n')
  fs.writeFileSync(path.join(dir, 'allow'), '')
  await box.press(`${MOD}+Enter`)
  await until(() => expect(git(dir, 'log', '-1', '--format=%s')).toBe('Raise a'))
  // Nothing is left to commit: the box goes with the last file.
  await box.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('says what git refuses in the history, and changes nothing', async () => {
  await using t = await start({}, (dir) => {
    write(dir, { 'a.ts': 'export const a = 2\n' })
    git(dir, 'commit', '-qam', 'Raise a')
    // Not committed: another commit cannot be taken over it.
    write(dir, { 'a.ts': 'export const a = 3 // mine\n' })
  })
  const { page } = t
  const dir = path.join(t.home, 'shop')
  await page.getByTestId('place-git').click()
  await page.getByRole('main').getByText('History', { exact: true }).first().click()
  const commit = page.getByRole('option', { name: /Raise a/ }).or(page.getByRole('row', { name: /Raise a/ })).first()
  await commit.waitFor()
  await commit.click({ button: 'right' })
  await item(t, 'Revert').click()
  await page.getByText('That did not work').waitFor()
  await t.shot('git-refused')
  expect(fs.readFileSync(path.join(dir, 'a.ts'), 'utf8')).toBe('export const a = 3 // mine\n')
  expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('2')
  expect(t.errors).toEqual([])
})

it('looks for a port by words, and reads the settings again on request', async () => {
  await using t = await start()
  const { page } = t
  // Enough of them for a search field.
  const servers = await Promise.all(Array.from({ length: 10 }, () => new Promise<net.Server>((done) => { const server = net.createServer().listen(0, '127.0.0.1', () => done(server)) })))
  try {
    await page.keyboard.press(`${MOD}+k`)
    await page.getByTestId('palette-search').fill('ports')
    await page.getByRole('option', { name: /^Ports/ }).first().click()
    const ports = page.getByTestId('ports')
    await ports.waitFor()
    const search = ports.getByRole('textbox')
    await search.waitFor()
    await search.fill('no such program')
    await ports.getByText('No port matches').waitFor()
    await t.shot('ports-none-fits')
    await search.press('Escape')
    await soon(() => search.inputValue()).toBe('')
    const { port } = servers[0]!.address() as net.AddressInfo
    await search.fill(String(port))
    await ports.getByText(String(port)).first().waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await ports.waitFor({ state: 'detached' })
  } finally {
    for (const server of servers) server.close()
  }
  await page.keyboard.press(`${MOD}+k`)
  await page.getByTestId('palette-search').fill('reload settings')
  await page.getByRole('option', { name: /Reload settings/ }).first().click()
  await page.getByText('Settings reloaded.').waitFor()
  expect(t.errors).toEqual([])
})
