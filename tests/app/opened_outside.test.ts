import path from 'node:path'
import { expect, it } from 'vitest'
import { FILES, prepareShop } from './code_project'
import { launch, MOD } from './harness'
import { item, outside, soon } from './menu_kit'

// What Cosmo leaves to other programs of the computer: here it is only noted what it would have opened.

it('opens pictures, papers and its own folders with the programs of the computer', async () => {
  await using t = await launch({ trusted: true, projects: { shop: FILES }, prepare: prepareShop })
  const { page } = t
  const opened = await outside(t)
  const last = async (): Promise<string | undefined> => (await opened()).at(-1)
  await page.getByRole('navigation').getByRole('button', { name: /^Code/ }).first().click()
  await page.getByTestId('file-tree').waitFor()
  const open = async (name: string): Promise<void> => {
    await page.keyboard.press(`${MOD}+p`)
    await page.getByRole('dialog').getByRole('textbox').fill(name)
    await page.getByRole('option').first().waitFor()
    await page.keyboard.press('Enter')
    await page.getByTestId('code-tab').filter({ hasText: name }).waitFor()
  }
  const view = page.getByTestId('file-view')
  await open('the shop.png')
  await view.getByRole('button', { name: 'More' }).click()
  await item(t, 'Open with its app').click()
  await soon(last).toBe(`opened ${path.join(t.home, 'shop/docs/img/the shop.png')}`)

  await page.keyboard.press(`${MOD}+Comma`)
  const settings = page.getByRole('dialog')
  await settings.getByRole('button', { name: 'About', exact: true }).click()
  for (const [folder, how] of [['settings', 'opened'], ['worktrees', 'opened'], ['log', 'shown']] as const) {
    const before = (await opened()).length
    await settings.locator(`[data-setting="about.${folder}"]`).getByRole('button', { name: 'Show' }).click()
    await soon(async () => (await opened()).length).toBe(before + 1)
    expect(await last()).toMatch(new RegExp(`^${how} ${t.home.replaceAll('\\', '\\\\')}`))
  }
  await settings.getByRole('button', { name: /^(Shortcuts|Keyboard)/ }).click()
  await settings.getByRole('button', { name: 'Show file' }).click()
  // There is no file before the first shortcut is changed: its folder then.
  await soon(last).toMatch(/^opened /)
  expect(t.errors).toEqual([])
})
