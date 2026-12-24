import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { FILES, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'
import { soon } from './menu_kit'

// What a person can answer when a file cannot simply be saved, and how its lines end.

const FILE = 'src/price.ts'
const PRICE = FILES[FILE]!
const at = ({ home }: TestApp, file = FILE): string => path.join(home, 'shop', file)
const disk = (t: TestApp): string => fs.readFileSync(at(t), 'utf8')
const text = ({ page }: TestApp): Promise<string> => page.getByTestId('code-editor').locator('.cm-content').innerText()
const banner = ({ page }: TestApp) => page.getByTestId('disk-banner')

async function open(): Promise<TestApp> {
  const t = await launch({ trusted: true, projects: { shop: FILES }, prepare: prepareShop })
  await t.page.getByRole('navigation').getByRole('button', { name: /^Code/ }).first().click()
  await t.page.getByTestId('file-tree').waitFor()
  await t.page.keyboard.press(`${MOD}+p`)
  await t.page.getByRole('dialog').getByRole('textbox').fill('price.ts')
  await t.page.getByRole('option').first().waitFor()
  await t.page.keyboard.press('Enter')
  await t.page.getByTestId('code-editor').waitFor()
  return t
}
/** Writes at the end of the file. */
async function add({ page }: TestApp, words: string): Promise<void> {
  await page.getByTestId('code-editor').locator('.cm-content').focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
  await page.keyboard.type(words)
}
/** Another program and the person write the same line. */
async function clash(t: TestApp, mine: string, theirs: string): Promise<void> {
  await add(t, mine)
  fs.writeFileSync(at(t), theirs)
  await banner(t).getByText(/changed on disk/i).waitFor()
}

it('takes what is on the disk, writes over it, or leaves both as they are', async () => {
  await using t = await open()
  const { page } = t
  await add(t, '// one')
  await soon(() => disk(t)).toBe(`${PRICE}// one`)

  await clash(t, ' mine', `${PRICE}// theirs`)
  await banner(t).getByRole('button', { name: 'Reload' }).click()
  await banner(t).waitFor({ state: 'detached' })
  await soon(() => text(t)).toMatch(/\/\/ theirs$/)
  expect(disk(t)).toBe(`${PRICE}// theirs`)

  await clash(t, ' and mine', `${PRICE}// others`)
  await t.shot('code-disk-changed')
  await banner(t).getByRole('button', { name: 'Overwrite' }).click()
  await banner(t).waitFor({ state: 'detached' })
  await soon(() => disk(t)).toBe(`${PRICE}// theirs and mine`)

  // Put away: nothing is written, and the line below still says so.
  await clash(t, '!', `${PRICE}// again`)
  await banner(t).getByRole('button', { name: 'Keep my edits' }).click()
  await banner(t).waitFor({ state: 'detached' })
  await page.getByText('Autosave paused').waitFor()
  expect(disk(t)).toBe(`${PRICE}// again`)
  expect(await text(t)).toMatch(/\/\/ theirs and mine!$/)
  // New news of the disk is told again.
  fs.writeFileSync(at(t), `${PRICE}// once more`)
  await banner(t).waitFor()
  expect(t.errors).toEqual([])
})

it('saves a file again that was deleted, and one that could not be written', async () => {
  await using t = await open()
  await add(t, '// one')
  await soon(() => disk(t)).toBe(`${PRICE}// one`)

  await add(t, ' two')
  fs.rmSync(at(t))
  await banner(t).getByText('This file was deleted on disk').waitFor()
  await t.shot('code-disk-gone')
  expect(fs.existsSync(at(t))).toBe(false)
  await banner(t).getByRole('button', { name: 'Save it again' }).click()
  await soon(() => fs.existsSync(at(t)) && disk(t)).toBe(`${PRICE}// one two`)
  await banner(t).waitFor({ state: 'detached' })

  if (process.platform === 'win32') return
  fs.chmodSync(path.dirname(at(t)), 0o555)
  fs.chmodSync(at(t), 0o444)
  try {
    await add(t, ' three')
    await banner(t).getByText(/Could not save/).waitFor()
    await t.shot('code-disk-failed')
    expect(disk(t)).toBe(`${PRICE}// one two`)
    await banner(t).getByRole('button', { name: 'Try again' }).click()
    await t.page.waitForTimeout(300)
    await banner(t).getByText(/Could not save/).waitFor()
  } finally {
    fs.chmodSync(path.dirname(at(t)), 0o755)
    fs.chmodSync(at(t), 0o644)
  }
  await banner(t).getByRole('button', { name: 'Try again' }).click()
  await soon(() => disk(t)).toBe(`${PRICE}// one two three`)
  await banner(t).waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('changes how the lines of a file end, and keeps it so', async () => {
  await using t = await open()
  const { page } = t
  const lines = PRICE.replaceAll('\n', '\r\n')
  await page.locator('footer').getByRole('button', { name: 'LF', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /^CRLF/ }).click()
  await soon(() => disk(t)).toBe(lines)
  await add(t, '// one')
  await soon(() => disk(t)).toBe(`${lines}// one`)
  await page.locator('footer').getByRole('button', { name: 'CRLF', exact: true }).click()
  await page.getByRole('menuitemradio', { name: /^LF/ }).click()
  await soon(() => disk(t)).toBe(`${PRICE}// one`)
  expect(t.errors).toEqual([])
})
