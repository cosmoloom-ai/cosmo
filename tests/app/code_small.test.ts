import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { expect, it } from 'vitest'
import { FILES, prepareShop } from './code_project'
import { launch, MOD, type TestApp } from './harness'

const LOOK = { config: { locale: 'tr', theme: 'light' }, size: [1000, 680] as [number, number], trusted: true }

/** What runs over the edge of the window or is cut in a button, and keys shown in place of their texts. */
const wrong = (page: Page): Promise<string[]> => page.evaluate(() => {
  const found: string[] = []
  if (document.documentElement.scrollWidth > innerWidth) found.push('the page scrolls sideways')
  const canScroll = (node: HTMLElement | null): boolean => node !== null && ((node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX !== 'visible') || canScroll(node.parentElement))
  for (const node of document.querySelectorAll<HTMLElement>('main button, main h1, main h2, main p, main input, main [role="status"]')) {
    const { left, right, width } = node.getBoundingClientRect()
    const name = node.innerText || node.ariaLabel || node.tagName
    if (width && node.checkVisibility() && (right > innerWidth + 1 || left < 0) && !canScroll(node.parentElement)) found.push(`outside: ${name}`)
    if (node.tagName === 'BUTTON' && node.checkVisibility() && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflowX === 'hidden' && !node.querySelector('.cut')) found.push(`cut: ${name}`)
    if (/^(code|csv|nb|pdf|files|search|editor)\.[a-z_.]+$/.test(node.innerText?.trim() ?? '')) found.push(`no text: ${node.innerText}`)
  }
  // Things of a head that lie over each other.
  for (const head of document.querySelectorAll('main header')) {
    const parts = [...head.querySelectorAll<HTMLElement>('button, [data-testid="file-path"], [role="status"]')].filter((part) => part.checkVisibility() && part.getBoundingClientRect().width)
    for (const [i, one] of parts.entries()) {
      for (const other of parts.slice(i + 1)) {
        if (one.contains(other) || one.closest('[role="tablist"]') || other.closest('[role="tablist"]')) continue
        const [a, b] = [one.getBoundingClientRect(), other.getBoundingClientRect()]
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) found.push(`over each other: ${one.innerText || one.ariaLabel} / ${other.innerText || other.ariaLabel}`)
      }
    }
  }
  // The name of the open file and its tab can be read whole.
  const name = document.querySelector<HTMLElement>('[data-testid="file-path"] > :last-child')
  if (name && name.scrollWidth > name.clientWidth + 1) found.push(`cut: ${name.innerText}`)
  const [tab, tabs] = [document.querySelector('[role="tab"][aria-selected="true"]'), document.querySelector('[data-testid="code-tabs"]')]
  if (tab && tabs && tab.getBoundingClientRect().right > tabs.getBoundingClientRect().right + 1) found.push('the tab is cut')
  return found
})
const show = async ({ page }: TestApp, file: string): Promise<void> => {
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').waitFor()
  await page.keyboard.type(file)
  await expect.poll(() => page.getByTestId('quick-open-row').first().getAttribute('data-tip'), { timeout: 8000 }).toBe(file)
  await page.keyboard.press('Enter')
  await page.getByTestId('file-path').filter({ hasText: path.basename(file) }).waitFor()
}

it('fits the smallest window, in Turkish and in the light, whatever the file is (L1)', async () => {
  await using t = await launch({ ...LOOK, projects: { shop: FILES }, prepare(home) {
    prepareShop(home)
    const put = (name: string, content: string | Buffer): void => fs.writeFileSync(path.join(home, 'shop', name), content)
    put('broken.pdf', 'no pdf at all')
    put('broken.ipynb', '{ "cells": [')
    put('broken.png', 'no picture')
    put('program.bin', Buffer.from([0, 1, 2, 3, 0, 255]))
    put('latin.txt', Buffer.from('caf\xe9 au lait\n', 'latin1'))
    put('empty.csv', '')
    put('huge.log', '2026-12-23 12:00:00 something was done and written down\n'.repeat(110_000))
    put('conflict.ts', 'const a = 1\n<<<<<<< HEAD\nconst b = 2\n=======\nconst b = 3\n>>>>>>> other\n')
  } })
  const { page } = t
  const looks = async (name: string): Promise<void> => {
    await page.waitForTimeout(350)
    await t.shot(`small-${name}`)
    expect([name, await wrong(page)]).toEqual([name, []])
  }
  const files = {
    code: 'src/cart.ts', markdown: 'docs/checkout.md', mermaid: 'docs/flow.mmd', table: 'data/orders.csv', notebook: 'notes/orders.ipynb', pdf: 'docs/invoices.pdf', picture: 'docs/img/the shop.png',
    'broken-pdf': 'broken.pdf', 'broken-notebook': 'broken.ipynb', 'broken-picture': 'broken.png', binary: 'program.bin', latin: 'latin.txt', 'empty-table': 'empty.csv', huge: 'huge.log', conflict: 'conflict.ts'
  }
  for (const [name, file] of Object.entries(files)) {
    await show(t, file)
    await looks(name)
  }
  await show(t, 'src/cart.ts')
  await page.getByRole('radio', { name: 'Diff' }).click()
  await looks('diff')
  await page.getByRole('radio', { name: 'Dosya', exact: true }).click()
  await page.getByTestId('code-editor').locator('.cm-content').click()
  await page.keyboard.press(`${MOD}+a`)
  await page.keyboard.press('Alt+Enter')
  await looks('send')
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+f`)
  await page.keyboard.type('total')
  await looks('find')
  await page.keyboard.press('Escape')
  await page.keyboard.press(`${MOD}+Shift+f`)
  await page.keyboard.type('total')
  await page.getByTestId('search-match').first().waitFor()
  await looks('search')
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').waitFor()
  await looks('quick-open')
  expect(t.errors.filter((error) => !error.includes('broken.png'))).toEqual([])
})

it('says what can be done in a project without files (L12)', async () => {
  await using t = await launch({ ...LOOK, projects: { bos: {} } })
  const { page } = t
  await page.getByRole('navigation').getByRole('button', { name: 'Kod' }).first().click()
  await page.waitForTimeout(500)
  await t.shot('small-no-files')
  await page.keyboard.press(`${MOD}+p`)
  await page.getByTestId('quick-open').waitFor()
  await page.waitForTimeout(500)
  await t.shot('small-no-files-quick-open')
  expect(await wrong(page)).toEqual([])
  expect(t.errors).toEqual([])
})
