import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { call } from './git_tools'
import { launch, MOD, type TestApp } from './harness'
import { soon } from './menu_kit'

// What comes from outside one page: a project that another Cosmo has open, files chosen for a message, a program in a terminal that has something to say.

const AGENT = claude(`heard(async (text) => { say('You said: ' + text); await endTurn() })`)
/** What the dialog of the system would give back. */
const chooses = (t: TestApp, ...files: string[]): Promise<void> => t.app.evaluate(({ dialog }, files) => {
  Object.assign(dialog, { showOpenDialog: async () => ({ canceled: files.length === 0, filePaths: files }) })
}, files)

it.skipIf(process.platform === 'win32')('leaves a project alone that another Cosmo has open, and says so', async () => {
  await using first = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } } })
  await first.page.getByTestId('project').waitFor()
  await using second = await launch({ trusted: true, projects: { other: { 'b.txt': 'b\n' } } })
  const { page } = second
  await page.getByTestId('project').waitFor()
  await chooses(second, path.join(first.home, 'shop'))
  await page.getByTestId('project').click()
  await page.getByRole('menuitem', { name: 'Open a folder…' }).click()
  await page.getByText(/shop is open in another Cosmo \(process \d+\); it stays there\./).waitFor()
  await second.shot('project-locked')
  await soon(() => page.getByTestId('project').innerText()).toContain('other')
  // The first one goes; now it can be opened.
  await first.quit()
  await page.getByTestId('project').click()
  await page.getByRole('menuitem', { name: 'Open a folder…' }).click()
  await soon(() => page.getByTestId('project').innerText()).toContain('shop')
  expect(second.errors).toEqual([])
})

it('gives chosen files to a message, by their short names where they are the project’s', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'docs/plan.md': '# Plan\n' } }, programs: { claude: AGENT } })
  const { page } = t
  const outside = path.join(t.home, 'notes from me.txt')
  fs.writeFileSync(outside, 'Sell tea\n')
  await call(t, 'sessions.start', path.join(t.home, 'shop'), { title: 'Tidy up', prompt: 'Say hello.', placement: 'main' })
  await page.getByRole('navigation', { name: 'Tasks' }).getByRole('button', { name: /Tidy up/ }).click()
  const chat = page.getByRole('log', { name: 'Tidy up' })
  await chat.getByText('You said: Say hello.').waitFor({ timeout: 20_000 })
  await chooses(t, path.join(t.home, 'shop/docs/plan.md'), outside)
  await page.getByRole('button', { name: 'Attach files' }).click()
  await page.getByText('plan.md').first().waitFor()
  await t.shot('chat-files')
  const box = page.getByRole('textbox', { name: 'Message to Claude Code' })
  await box.fill('Read both')
  await box.press('Enter')
  // What the agent got: both files, the one of the project by its place in it.
  await soon(() => chat.innerText()).toMatch(/You said: [^]*docs\/plan\.md/)
  await soon(() => chat.innerText()).toMatch(/You said: [^]*notes from me\.txt/)
  // Nothing chosen changes nothing.
  await chooses(t)
  await page.getByRole('button', { name: 'Attach files' }).click()
  await page.waitForTimeout(300)
  expect(await box.inputValue()).toBe('')
  expect(t.errors).toEqual([])
})

it('hears a program in a terminal nobody looks at, and lets it copy only while that is allowed', async () => {
  await using t = await launch({ trusted: true, unixShell: true, projects: { shop: { 'a.txt': 'a\n' } } })
  const { page } = t
  await page.getByTestId('place-terminals').click()
  await page.getByTestId('terminals').getByRole('button', { name: 'New terminal' }).first().click()
  await page.waitForSelector('[data-testid=terminal][data-ready]')
  const copies = (text: string): string => `printf '\\e]52;c;${Buffer.from(text).toString('base64')}\\a'\n`
  await page.keyboard.type(copies('from the program'))
  await soon(() => t.copied()).toBe('from the program')
  await call(t, 'terminalSettings.set', { clipboard_write: false })
  await page.keyboard.type(copies('not wanted'))
  await page.keyboard.type(`sleep 1.5; printf '\\e]777;notify;Tests;All 40 passed\\a'\n`)
  await page.getByTestId('place-git').click()
  await page.getByText('All 40 passed').first().waitFor({ timeout: 10_000 })
  await t.shot('terminal-notice')
  expect(await t.copied()).toBe('from the program')
  await page.keyboard.press(`${MOD}+k`)
  await page.keyboard.press('Escape')
  expect(t.errors).toEqual([])
})

it('takes the look of Ghostty and Warp over, and says when there is none', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } } })
  const { page, home } = t
  const saved = (): { theme: string; font_family: string; font_size: number; cursor_style: string; imported_themes: { name: string; bg: string; palette: string[] }[] } =>
    JSON.parse(fs.readFileSync(path.join(home, 'config/terminal.json'), 'utf8'))
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-terminal').click()
  const bring = async (from: string): Promise<void> => {
    await page.locator('[data-setting="tset.import"]').getByRole('button', { name: 'Import from' }).click()
    await page.getByRole('menuitem', { name: from, exact: true }).click()
  }
  await bring('Ghostty')
  await page.getByText('No Ghostty config was found.').waitFor()
  await bring('Warp')
  await page.getByText('No Warp themes were found.').waitFor()

  const put = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true })
    fs.writeFileSync(path.join(home, file), text)
  }
  const ghostty = process.platform === 'win32' ? 'AppData/Local/ghostty' : '.config/ghostty'
  put(`${ghostty}/config`, '# mine\ntheme = light:Day,dark:Deep Sea\nfont-family = "Menlo"\nfont-size = 15\ncursor-style = bar\npalette = 2=#33cc99\n')
  put(`${ghostty}/themes/Deep Sea`, 'background = #001122\nforeground = #ddeeff\npalette = 1=#ff0044\npalette = 2=#00ff00\n')
  const colors = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].map((name, i) => `    ${name}: "#${String(i + 1).repeat(6)}"`).join('\n')
  for (const name of ['forest_night', 'desert']) put(`.warp/themes/mine/${name}.yaml`, `background: "#101820"\nforeground: "#f0f0f0"\naccent: "#00c2ff"\nterminal_colors:\n  normal:\n${colors}\n  bright:\n${colors}\n`)
  await bring('Ghostty')
  await page.getByText(/Deep Sea/).first().waitFor()
  await soon(() => saved().theme).toBe('Ghostty (Deep Sea)')
  expect(saved()).toMatchObject({ font_family: 'Menlo', font_size: 15, cursor_style: 'bar' })
  expect(saved().imported_themes[0]).toMatchObject({ bg: '#001122', palette: expect.arrayContaining(['#ff0044', '#33cc99']) })
  await bring('Warp')
  await page.getByText('2 themes imported').waitFor()
  expect(saved().imported_themes.map(({ name }) => name).sort()).toEqual(['Ghostty (Deep Sea)', 'desert', 'forest night'])
  expect(saved().theme).toBe('Ghostty (Deep Sea)')
  await t.shot('settings-imported-looks')
  expect(t.errors).toEqual([])
})

it('says beside the form why a server or a port forward could not be added', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } } })
  const { page } = t
  await page.getByTestId('project').waitFor()
  await page.keyboard.press(`${MOD}+Comma`)
  await page.getByTestId('settings-mcp').click()
  await page.getByRole('button', { name: 'Add a server…' }).click()
  const box = page.getByTestId('mcp-paste')
  await box.fill('{ "mcpServers": { "broken": ')
  await page.getByRole('button', { name: 'Add', exact: true }).first().click()
  await page.getByRole('alert').first().waitFor()
  await t.shot('mcp-refused')
  expect(await box.inputValue()).toContain('broken')
  await box.fill('https://mcp.example.com/mcp')
  expect(await page.getByRole('main').getByRole('alert').count()).toBe(0)
  await page.getByRole('button', { name: 'Add', exact: true }).first().click()
  await page.getByText('1 server added').waitFor()
  expect(t.errors).toEqual([])
})
