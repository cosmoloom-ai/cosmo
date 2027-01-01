import type { Locator } from 'playwright'
import { expect, vi } from 'vitest'
import type { TestApp } from './harness'

// What the tests of the menus share: a person's way to an entry, and what Cosmo would have opened outside of itself.

export const soon = <T>(ask: () => T | Promise<T>) => expect.poll(ask, { timeout: 8000 })
export const until = (check: () => unknown): Promise<unknown> => vi.waitFor(check, { timeout: 8000, interval: 50 })
/** An entry of the open menu; its shortcut stands in its text. */
export const item = ({ page }: TestApp, name: string | RegExp) => page.locator('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]').filter({ hasText: name }).first()
/** Presses what shows only while the pointer is over `row`. A row can still be on its way, or what is above it grow: then the pointer has to follow. */
export const pressOver = (row: Locator, button: Locator): Promise<unknown> => until(async () => {
  await row.hover()
  await button.click({ timeout: 1000 })
})
/** Chooses in a list that opens from a button. */
export async function choose(t: TestApp, name: string, value: string | RegExp): Promise<void> {
  await t.page.getByRole('button', { name, exact: true }).click()
  await item(t, value).click()
}
/** The clipboard of the computer belongs to whoever runs the tests: the page is told to copy and paste as the keys would. */
export const copy = async ({ page }: TestApp): Promise<void> => void (await page.evaluate(() => document.execCommand('copy')))
export async function paste(t: TestApp): Promise<void> {
  await t.page.evaluate((text) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', text)
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }, await t.copied())
}
/** What Cosmo would have opened outside of itself, instead of opening it. */
export async function outside({ app }: TestApp): Promise<() => Promise<string[]>> {
  await app.evaluate(({ shell }) => {
    const done: string[] = []
    Object.assign(globalThis, { done })
    shell.showItemInFolder = (file) => void done.push(`shown ${file}`)
    shell.openPath = async (file) => (done.push(`opened ${file}`), '')
    shell.openExternal = async (url) => void done.push(`link ${url}`)
  })
  return () => app.evaluate(() => (globalThis as never as { done: string[] }).done)
}
/** As a person does: a message ignores clicks right after it came. */
export async function inToast({ page }: TestApp, name: string): Promise<void> {
  const button = page.getByRole('button', { name, exact: true }).last()
  await button.waitFor()
  await page.waitForTimeout(600)
  await button.click()
}
export const undo = (t: TestApp): Promise<void> => inToast(t, 'Undo')
