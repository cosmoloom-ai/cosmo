import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { claude } from './agents'
import { launch, MOD, type TestApp } from './harness'

/**
 * Stand-ins for Android's and Apple's tools: no emulator and no simulator of this computer is ever asked or started. What they know is
 * in `devices.json`; what was sent to the Android device is in `touches.log`.
 */
const WORLD = `
const zlib = require('zlib')
const file = path.join(process.env.COSMO_HOME_DIR, 'devices.json')
const read = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})
const change = (more) => fs.writeFileSync(file, JSON.stringify({ ...read(), ...more }))
const log = (line) => fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'touches.log'), line + '\\n')
/** A home screen: a sky, two rows of apps, and a mark for every touch. */
function png({ wide, touches = 0 }) {
  const [w, h] = wide ? [1170, 540] : [540, 1170]
  const rows = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const at = y * (w * 3 + 1) + 1 + x * 3
    const app = Math.floor(x / 135) + Math.floor(y / 135) * 7
    const inApp = x % 135 > 30 && x % 135 < 105 && y % 135 > 30 && y % 135 < 105 && y > h * 0.55
    const colour = inApp ? [[90, 160, 240], [240, 150, 90], [120, 200, 140], [200, 120, 220]][(app + touches) % 4] : [40 + 60 * y / h, 60 + 70 * y / h, 110 + 90 * y / h]
    rows[at] = colour[0]; rows[at + 1] = colour[1]; rows[at + 2] = colour[2]
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))])
}
`
const ADB = `${WORLD}
const line = args.join(' '), world = read()
if (line === 'devices -l') console.log(['List of devices attached', ...(world.pixel ? ['emulator-5554 device model:sdk_gphone64'] : []), 'R58M123 unauthorized usb:1-1'].join('\\n'))
else if (line.endsWith('emu avd name')) console.log('Pixel_9\\r\\nOK')
else if (line.endsWith('emu kill')) change({ pixel: false })
else if (line.includes('boot_completed')) console.log('1')
else if (line.includes('screencap')) { log('picture'); process.stdout.write(png(world)) }
else { log(line.replace('-s emulator-5554 shell ', '')); change({ touches: (world.touches ?? 0) + 1, ...(line.includes('user_rotation') && { wide: line.endsWith('user_rotation 1') }) }) }`
const EMULATOR = `${WORLD}
if (args[0] === '-list-avds') console.log('INFO    | Storing crashdata\\nPixel_9\\nBroken_One')
else if (args[1] === 'Broken_One') { console.error('ERROR   | Not enough disk space to run Broken_One'); process.exit(1) }
else { setTimeout(() => change({ pixel: true }), 800); const end = setInterval(() => read().pixel === false && process.exit(), 200); setTimeout(() => { clearInterval(end); process.exit() }, 40_000) }`
const XCRUN = `${WORLD}
const [, what, ...rest] = args, world = read()
if (what === 'list') console.log(JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [{ udid: 'SIM-1', name: 'iPhone 16 Pro', state: world.iphone ? 'Booted' : 'Shutdown', isAvailable: true }, { udid: 'SIM-2', name: 'iPad Air', state: 'Shutdown', isAvailable: true }] } }))
else if (what === 'boot') change({ iphone: true })
else if (what === 'shutdown') change({ iphone: false })
else if (what === 'io') fs.writeFileSync(rest[2], png({ touches: 1 }))`
const NO_XCODE = 'process.exit(72)'
/** Whoever forgets to give it would open Apple's own Simulator. */
const OPEN = `fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'opened.log'), args.join(' ') + '\\n')`
const TOOLS = { adb: ADB, emulator: EMULATOR, xcrun: XCRUN, open: OPEN }

const lines = (t: TestApp, file: string): string[] => (fs.existsSync(path.join(t.home, file)) ? fs.readFileSync(path.join(t.home, file), 'utf8').trim().split('\n') : [])
const touches = (t: TestApp): string[] => lines(t, 'touches.log').filter((line) => line !== 'picture')
const pictures = (t: TestApp): number => lines(t, 'touches.log').filter((line) => line === 'picture').length
const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { timeout: 8000, interval: 50 })
const MAC = process.platform === 'darwin'
/** From the menu bar; elsewhere than on macOS there is none, and the palette has it. */
async function open(t: TestApp): Promise<void> {
  if (MAC) {
    return t.app.evaluate(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => items.flatMap((item) => [item, ...(item.submenu?.items ?? [])]).find(({ label }) => /^(Emulators|Emülatörler)/.test(label))
      find(Menu.getApplicationMenu()!.items)!.click()
    })
  }
  await t.page.keyboard.press(`${MOD}+k`)
  const palette = t.page.getByRole('dialog').getByRole('combobox')
  await palette.fill(await t.page.evaluate(() => document.documentElement.lang) === 'tr' ? 'Emülatörler' : 'Emulators')
  await t.page.getByRole('option', { name: /^(Emulators|Emülatörler)/ }).first().click()
}

it('starts a device, shows its screen and passes on what the hands do', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { ...TOOLS, claude: claude("heard(async (text) => { say('Fine.'); await endTurn() })") } })
  const { page } = t
  await page.evaluate(async (root) => void (await window.cosmo.call('sessions.start', [root, { title: 'Login screen', prompt: 'Look at it.', placement: 'main' }])), path.join(t.home, 'shop'))
  await open(t)
  const dialog = page.getByTestId('emulator')
  await dialog.getByRole('button', { name: /Pixel 9/ }).click()
  await dialog.getByText('Not running').waitFor()
  await t.shot('emulator-off')
  expect(pictures(t)).toBe(0)
  await dialog.getByRole('button', { name: 'Start' }).click()
  await dialog.getByText('Starting…').first().waitFor()
  await t.shot('emulator-starting')
  const screen = dialog.getByRole('img', { name: 'Screen of Pixel 9' })
  await screen.waitFor({ timeout: 10_000 })
  await t.shot('emulator-android')
  await t.shotOther('emulator-android')

  const box = (await screen.boundingBox())!
  const at = (x: number, y: number): [number, number] => [box.x + box.width * x, box.y + box.height * y]
  await page.mouse.click(...at(0.5, 0.25))
  await until(() => expect(touches(t)).toContainEqual(expect.stringMatching(/^input tap (269|270|271) (29[1-4])$/)))
  await page.mouse.move(...at(0.5, 0.8))
  await page.mouse.down()
  await page.mouse.move(...at(0.5, 0.2), { steps: 5 })
  await page.mouse.up()
  await until(() => expect(touches(t).at(-1)).toMatch(/^input swipe 2\d\d 9\d\d 2\d\d 23\d \d+$/))
  await page.keyboard.type("it's me")
  await page.keyboard.press('Enter')
  await until(() => expect(touches(t).slice(-2)).toEqual([String.raw`input text 'it'\''s%sme'`, 'input keyevent 66']))
  // Letters the device's tools cannot type are named.
  await screen.dispatchEvent('keydown', { key: 'ü' })
  await page.getByText('Only English letters can be typed here, not “ü”').waitFor()

  await dialog.getByRole('button', { name: 'Home' }).click()
  await until(() => expect(touches(t).at(-1)).toBe('input keyevent 3'))
  await dialog.getByRole('button', { name: 'Rotate' }).click()
  await until(async () => expect(await screen.evaluate((one: HTMLCanvasElement) => one.width > one.height)).toBe(true))
  await t.shot('emulator-turned')
  // Turned, a tap goes by the turned screen.
  const turned = (await screen.boundingBox())!
  await page.mouse.click(turned.x + turned.width * 0.9, turned.y + turned.height * 0.5)
  await until(() => expect(touches(t).at(-1)).toMatch(/^input tap 105\d 2(69|70|71)$/))
  await dialog.getByRole('button', { name: 'Rotate' }).click()

  // Agents use it, and its picture goes into a message.
  await dialog.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitemcheckbox', { name: /Agents in this project use it/ }).or(page.getByRole('menuitem', { name: /Agents in this project use it/ })).or(page.getByRole('menuitemradio', { name: /Agents in this project use it/ })).click()
  await dialog.getByText('Agents use it').waitFor()
  await dialog.getByRole('button', { name: 'Into a message' }).click()
  await page.getByRole('menuitem', { name: 'Login screen' }).click()
  await dialog.waitFor({ state: 'detached' })
  await page.getByRole('textbox', { name: 'Message to Claude Code' }).waitFor()
  await until(async () => expect(await page.locator('main img').count()).toBeGreaterThan(0))
  await t.shot('emulator-message')

  // Nobody looks: no picture is taken any more.
  await page.waitForTimeout(400)
  const taken = pictures(t)
  await page.waitForTimeout(1500)
  expect(pictures(t)).toBe(taken)

  await open(t)
  await dialog.getByRole('button', { name: 'Stop' }).click()
  await dialog.getByText('Not running').waitFor({ timeout: 8000 })
  expect(t.errors).toEqual([])
})

it('passes on the wheel, pasted words and the keys of the device, and says what the other kind needs', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { ...TOOLS, xcrun: NO_XCODE } })
  const { page } = t
  await open(t)
  const dialog = page.getByTestId('emulator')
  await dialog.getByRole('button', { name: /Pixel 9/ }).click()
  await dialog.getByRole('button', { name: 'Start' }).click()
  const screen = dialog.getByRole('img', { name: 'Screen of Pixel 9' })
  await screen.waitFor({ timeout: 10_000 })
  const box = (await screen.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  // Down the page: the finger goes up.
  for (let n = 0; n < 3; n++) await page.mouse.wheel(0, 60)
  await until(() => expect(touches(t).at(-1)).toMatch(/^input swipe \d+ \d+ \d+ \d+ 150$/))
  const [, , , y1, , y2] = touches(t).at(-1)!.split(' ').map(Number)
  expect(y2).toBeLessThan(y1!)
  await screen.focus()
  await screen.evaluate((one) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'ada pass')
    one.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await until(() => expect(touches(t).at(-1)).toMatch(/^input text .*ada%spass/))
  await dialog.getByRole('button', { name: 'Back', exact: true }).click()
  await until(() => expect(touches(t).at(-1)).toBe('input keyevent 4'))
  await dialog.getByRole('button', { name: 'Recent apps' }).click()
  await until(() => expect(touches(t).at(-1)).toBe('input keyevent 187'))
  if (MAC) {
    await dialog.getByRole('button', { name: 'iPhone and iPad' }).click()
    await page.getByRole('button', { name: 'Get Xcode' }).waitFor()
    await page.keyboard.press('Escape')
  }
  await dialog.getByRole('button', { name: 'Stop' }).click()
  await dialog.getByText('Not running').waitFor({ timeout: 8000 })
  expect(t.errors).toEqual([])
})

it.runIf(MAC)('shows an iPhone, which can only be looked at, and says why one did not start', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: TOOLS })
  const { page } = t
  await open(t)
  const dialog = page.getByTestId('emulator')
  await dialog.getByRole('button', { name: /iPhone 16 Pro/ }).click()
  await dialog.getByRole('button', { name: 'Start' }).click()
  await dialog.getByRole('img', { name: 'Screen of iPhone 16 Pro' }).waitFor({ timeout: 10_000 })
  await dialog.getByText('You can only watch here').waitFor()
  await t.shot('emulator-iphone')
  await dialog.getByRole('button', { name: 'Open in Simulator' }).click()
  await until(() => expect(lines(t, 'opened.log')).toEqual(['-a Simulator --args -CurrentDeviceUDID SIM-1']))

  await dialog.getByRole('button', { name: /R58M123/ }).click()
  await dialog.getByText('allow USB debugging').waitFor()
  await dialog.getByRole('button', { name: /Broken One/ }).click()
  await dialog.getByRole('button', { name: 'Start' }).click()
  await page.getByText('Not enough disk space to run Broken_One').waitFor()
  await t.shot('emulator-failed')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  expect(t.errors).toEqual([])
})

it('says what to install when there are no tools', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { xcrun: NO_XCODE, open: OPEN } })
  const { page } = t
  await t.app.evaluate(({ shell }) => void (shell.openExternal = async (url) => void ((globalThis as { opened?: string }).opened = url)))
  await page.keyboard.press(`${MOD}+k`)
  await page.getByRole('combobox').fill('>Emulators')
  await page.keyboard.press('Enter')
  await page.getByText('Nothing to run apps on yet').waitFor()
  await t.shot('emulator-missing')
  await t.shotOther('emulator-missing')
  await page.getByRole('button', { name: 'Get Android Studio' }).click()
  await until(async () => expect(await t.app.evaluate(() => (globalThis as { opened?: string }).opened)).toBe('https://developer.android.com/studio'))
  expect(t.errors).toEqual([])
})
