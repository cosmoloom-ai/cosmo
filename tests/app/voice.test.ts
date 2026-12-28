import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { claude } from './agents'
import { launch, type TestApp } from './harness'
import { repository } from './repository'

/** The browser's own stand-in for a microphone: it beeps once a second. Nothing here reaches a real one. */
const FAKE_MICROPHONE = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
/** Stands in for whisper.cpp's module: writes what it was asked, then says what is in `said.txt` (`!` first: it fails; empty: it takes until it is stopped). */
const SPEECH = `
const fs = require('fs'), path = require('path')
const home = process.env.COSMO_HOME_DIR
exports.WhisperContext = class {
  static toggleNativeLog() {}
  static releaseAllSync() {}
  constructor({ filePath }) { this.model = path.basename(filePath) }
  transcribeData(samples, { language }) {
    fs.appendFileSync(path.join(home, 'speech.log'), JSON.stringify({ pid: process.pid, model: this.model, language, bytes: samples.length }) + '\\n')
    const said = fs.readFileSync(path.join(home, 'said.txt'), 'utf8')
    return { promise: new Promise((resolve, reject) => {
      if (said === '') setInterval(() => {}, 1000)
      else if (said[0] === '!') reject(new Error(said.slice(1)))
      else setTimeout(() => resolve({ result: ' ' + said }), 600)
    }) }
  }
}`
const engine = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-speech-')), 'engine.cjs')
beforeEach(() => {
  fs.writeFileSync(engine, SPEECH)
  process.env.COSMO_TEST_SPEECH = engine
})
afterAll(() => {
  delete process.env.COSMO_TEST_SPEECH
  fs.rmSync(path.dirname(engine), { recursive: true, force: true })
})

const say = (home: string, words: string): void => fs.writeFileSync(path.join(home, 'said.txt'), words)
/** Files as large as the models that take no room. */
function model(home: string, file = 'ggml-base.bin', size = 147_951_465): void {
  const dir = path.join(home, 'config/voice')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, file), '')
  fs.truncateSync(path.join(dir, file), size)
}
/** The system's questions and settings are answered by the test, never by this computer. */
const system = (t: TestApp, access: 'granted' | 'denied' | 'not-determined'): Promise<void> => t.app.evaluate(({ systemPreferences, shell }, access) => {
  const seen: string[] = ((globalThis as { seen?: string[] }).seen = [])
  systemPreferences.getMediaAccessStatus = () => access
  systemPreferences.askForMediaAccess = async () => seen.push('asked') > 0
  shell.openExternal = async (url) => void seen.push(url)
}, access)
const seen = (t: TestApp): Promise<string[]> => t.app.evaluate(() => (globalThis as unknown as { seen: string[] }).seen)
const recordings = (home: string): { pid: number; model: string; language: string; bytes: number }[] => (fs.existsSync(path.join(home, 'speech.log')) ? fs.readFileSync(path.join(home, 'speech.log'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])
const runs = (pid: number): boolean => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const ready = (more: object = {}) => ({
  trusted: true, projects: { shop: {} }, programs: { claude: claude('heard(() => {})') }, args: FAKE_MICROPHONE,
  prepare: (home: string) => { repository(path.join(home, 'shop')); model(home); say(home, 'fix the login page') }, ...more
})

it('writes what was said where the cursor is, by the key held down and by the key tapped', async () => {
  await using t = await launch(ready())
  const { page } = t
  await system(t, 'not-determined')
  await page.getByTestId('new-task').click()
  const brief = page.getByTestId('brief')
  await brief.fill('Please . Thanks')
  await brief.evaluate((box: HTMLTextAreaElement) => box.setSelectionRange(6, 6))

  // Held: it listens until the key is let go.
  await page.keyboard.down('Control')
  await page.keyboard.down('Shift')
  await page.keyboard.down('Space')
  const pill = page.getByRole('status', { name: 'Listening' })
  await pill.waitFor()
  await expect.poll(() => pill.locator('i').evaluateAll((bars) => bars.filter((bar) => Number(/[\d.]+/.exec((bar as HTMLElement).style.transform)?.[0] ?? 0) > 0.2).length), { timeout: 4000 }).toBeGreaterThan(2)
  await t.shot('voice-launcher')
  await page.keyboard.up('Space')
  await page.getByRole('status', { name: 'Turning speech into text…' }).waitFor()
  await t.shot('voice-launcher-writing')
  await expect.poll(() => brief.inputValue()).toBe('Please fix the login page . Thanks')
  await page.keyboard.up('Shift')
  await page.keyboard.up('Control')
  // Only macOS has a question for this.
  expect(await seen(t)).toEqual(process.platform === 'darwin' ? ['asked'] : [])
  const [first] = recordings(t.home)
  expect(first).toMatchObject({ model: 'ggml-base.bin', language: 'auto' })
  expect(first!.bytes).toBeGreaterThan(16_000)

  // As if typed: it can be undone.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  expect(await brief.inputValue()).toBe('Please . Thanks')

  // Tapped: it goes on until the next tap. Enter ends it and sends nothing.
  await brief.fill('')
  await page.keyboard.press('Control+Shift+Space')
  await pill.waitFor()
  await page.waitForTimeout(600)
  expect(await pill.isVisible()).toBe(true)
  await page.keyboard.press('Enter')
  await expect.poll(() => brief.inputValue()).toBe('fix the login page')
  expect(await page.getByTestId('launcher').isVisible()).toBe(true)

  // Escape writes nothing, and the window under it stays.
  await page.keyboard.press('Control+Shift+Space')
  await pill.waitFor()
  await page.waitForTimeout(400)
  await page.keyboard.press('Escape')
  await pill.waitFor({ state: 'detached' })
  expect(await page.getByTestId('launcher').isVisible()).toBe(true)
  expect(recordings(t.home)).toHaveLength(2)

  // Also while the words are being worked out: the program ends.
  say(t.home, '')
  await page.keyboard.press('Control+Shift+Space')
  await pill.waitFor()
  await page.waitForTimeout(600)
  await pill.getByRole('button', { name: 'Stop and insert the words' }).click()
  await expect.poll(() => recordings(t.home).length).toBe(3)
  await page.keyboard.press('Escape')
  await page.getByRole('status', { name: 'Turning speech into text…' }).waitFor({ state: 'detached' })
  await expect.poll(() => runs(recordings(t.home)[2]!.pid)).toBe(false)
  expect(await brief.inputValue()).toBe('fix the login page')
  expect(t.errors).toEqual([])
})

it('says what is missing, what went wrong and what the system does not allow', async () => {
  await using t = await launch(ready({ prepare: (home: string) => { repository(path.join(home, 'shop')); say(home, '!the model is damaged') } }))
  const { page } = t
  await system(t, 'denied')
  const press = (): Promise<void> => page.keyboard.press('Control+Shift+Space')
  await press()
  await page.getByText('Click into a text field first').waitFor()
  await page.getByTestId('new-task').click()
  await page.getByTestId('brief').click()
  await press()
  await page.getByText('Download a speech model to dictate.').waitFor()
  await t.shot('voice-no-model')
  model(t.home)
  // Linux keeps no list of who may.
  if (process.platform !== 'linux') {
    await press()
    await page.getByText('Cosmo may not use the microphone').waitFor()
    await t.shot('voice-denied')
    await page.waitForTimeout(600)
    await page.getByRole('button', { name: 'Open the settings' }).click()
    expect((await seen(t))[0]).toMatch(/Privacy_Microphone|privacy-microphone/)
    await system(t, 'granted')
  }
  await press()
  await page.getByRole('status', { name: 'Listening' }).waitFor()
  await page.waitForTimeout(600)
  await press()
  await page.getByText('Speech could not be turned into text').waitFor()
  await page.getByText('the model is damaged', { exact: true }).waitFor()
  await t.shot('voice-failed')
  // A system there is no such module for.
  await t.app.evaluate(() => void (process.env.COSMO_TEST_SPEECH = '/no/such/module'))
  await press()
  await page.getByText('Cosmo cannot turn speech into text on this system.').waitFor()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Set up dictation' }).click()
  await page.getByRole('dialog').getByText('Cosmo cannot turn speech into text on this system.').waitFor()
  await t.shot('voice-settings-no-engine')
  await t.shotOther('voice-settings-no-engine')
  expect(t.errors).toEqual([])
})

it('says it when no microphone is there, none may be used or one gives no sound, and keeps words whose box is gone', async () => {
  await using t = await launch(ready())
  const { page } = t
  await system(t, 'granted')
  const press = (): Promise<void> => page.keyboard.press('Control+Shift+Space')
  await page.getByTestId('new-task').click()
  await page.getByTestId('brief').click()
  /** The microphone as the system gives it: refused with this error, or there and without a sound. */
  const microphone = (error: string | null): Promise<void> => page.evaluate((error) => {
    const { mediaDevices } = navigator
    mediaDevices.getUserMedia = async () => {
      if (error) throw new DOMException('no luck', error)
      return new AudioContext().createMediaStreamDestination().stream
    }
  }, error)
  await microphone('NotFoundError')
  await press()
  await page.getByText('No microphone was found.').waitFor()
  await microphone('NotAllowedError')
  await press()
  await page.getByText('Cosmo may not use the microphone').waitFor()
  await microphone('NotReadableError')
  await press()
  await page.getByText('The microphone could not start').waitFor()
  await page.getByText('no luck').waitFor()
  await microphone(null)
  await press()
  await page.getByRole('status', { name: 'Listening' }).waitFor()
  await page.waitForTimeout(700)
  await press()
  await page.getByText('The microphone gave no sound.').waitFor()
  await t.shot('voice-silent')
  await page.evaluate(() => { delete (navigator.mediaDevices as Partial<MediaDevices>).getUserMedia })

  await press()
  await page.getByRole('status', { name: 'Listening' }).waitFor()
  await page.waitForTimeout(700)
  await press()
  await page.getByRole('status', { name: 'Turning speech into text…' }).waitFor()
  // The window it was said into closes before the words are there.
  await page.getByTestId('launcher').evaluate((launcher) => (launcher.closest('dialog') ?? launcher.querySelector('dialog'))!.requestClose())
  await page.getByText('You left the box you were dictating into. Your words:').waitFor()
  await page.getByText('fix the login page').waitFor()
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect.poll(() => t.copied()).toBe('fix the login page')
  expect(t.errors).toEqual([])
})

it('has its models, the microphone and a trial in the settings', async () => {
  await using t = await launch(ready({ prefs: { voice: { model: 'small', language: 'tr', microphone: 'gone' } } }))
  const { page } = t
  await system(t, 'granted')
  // The download comes from here: slowly, and never the right file.
  await t.app.evaluate(() => {
    globalThis.fetch = (async (_url: string, { signal }: { signal: AbortSignal }) => new Response(new ReadableStream({
      start(out) {
        const timer = setInterval(() => out.enqueue(new Uint8Array(6_000_000)), 60)
        signal.addEventListener('abort', () => { clearInterval(timer); out.error(new Error('aborted')) })
      }
    }))) as never
  })
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
  await page.getByRole('button', { name: 'Voice', exact: true }).click()
  await page.getByRole('button', { name: 'Use: Base' }).waitFor()
  await t.shot('voice-settings')
  await page.getByRole('button', { name: /^Small: Download/ }).click()
  await page.getByRole('progressbar', { name: 'Small' }).waitFor()
  await expect.poll(async () => Number(await page.getByRole('progressbar', { name: 'Small' }).getAttribute('value'))).toBeGreaterThan(0.05)
  await t.shot('voice-settings-download')
  await t.shotOther('voice-settings-download')
  await page.getByRole('button', { name: 'Cancel download' }).click()
  await page.getByRole('button', { name: /^Small: Download/ }).waitFor()
  await expect.poll(() => fs.readdirSync(path.join(t.home, 'config/voice'))).toEqual(['ggml-base.bin'])

  await page.getByRole('button', { name: 'Use: Base' }).click()
  await page.getByText('In use').waitFor()
  const box = page.getByRole('textbox', { name: 'Try it' })
  await box.click()
  await page.getByRole('button', { name: 'Dictate', exact: true }).click()
  await page.waitForTimeout(700)
  await t.shot('voice-settings-try')
  await page.getByRole('button', { name: 'Stop and insert the words' }).first().click()
  await expect.poll(() => box.inputValue(), { timeout: 4000 }).toBe('fix the login page')
  expect(recordings(t.home)[0]!.language).toBe('tr')

  // Its names are known now, and one can be chosen.
  await page.getByRole('button', { name: 'Remove: Base' }).click()
  await page.getByRole('button', { name: /^Base: Download/ }).waitFor()
  expect(fs.readdirSync(path.join(t.home, 'config/voice'))).toEqual([])
  expect(t.errors).toEqual([])
})

it('says so when the real module cannot read the model', async () => {
  delete process.env.COSMO_TEST_SPEECH
  await using t = await launch(ready())
  const { page } = t
  await system(t, 'granted')
  await page.getByTestId('new-task').click()
  await page.getByTestId('brief').click()
  await page.keyboard.press('Control+Shift+Space')
  await page.getByRole('status', { name: 'Listening' }).waitFor()
  await page.waitForTimeout(600)
  await page.keyboard.press('Control+Shift+Space')
  // The model is a file full of zeros: whisper.cpp was loaded and looked at it.
  await page.getByText('Speech could not be turned into text').waitFor({ timeout: 20_000 })
  await t.shot('voice-real-module')
  expect(t.errors).toEqual([])
})
