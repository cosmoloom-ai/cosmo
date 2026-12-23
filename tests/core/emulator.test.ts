import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { attached, execute, parseAdbDevices, parseSimctl, parseSize } from '../../src/core/emulator'
import { lastWords, virtualDevices } from '../../src/core/emulator/start'
import { gesture, gesturePoints, keycode, rotation, toPixel, typing } from '../../src/core/emulator/input'
import { runAdb } from '../../src/core/emulator/tools'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-emulator-'))
const log = path.join(root, 'log')
afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

describe('what the tools print', () => {
  it('devices of adb', () => {
    const text =
      '* daemon started successfully\nList of devices attached\nemulator-5554          device product:sdk_gphone64 model:sdk_gphone64_x86_64 device:emu64x transport_id:1\nR58M123   unauthorized usb:1-1 transport_id:2\n\n'
    expect(parseAdbDevices(text)).toEqual([
      { id: 'emulator-5554', name: 'sdk gphone64 x86 64', platform: 'android', state: 'device', emulator: true },
      { id: 'R58M123', name: 'R58M123', platform: 'android', state: 'unauthorized', emulator: false }
    ])
    expect(parseAdbDevices('nothing')).toEqual([])
  })

  it('simulators of simctl', () => {
    const json = JSON.stringify({
      devices: {
        'com.apple.CoreSimulator.SimRuntime.iOS-17-0': [
          { udid: 'A', name: 'iPhone 15', state: 'Booted', isAvailable: true },
          { udid: 'B', name: 'Old', state: 'Shutdown', isAvailable: false }
        ],
        'com.apple.CoreSimulator.SimRuntime.watchOS-10-0': [{ udid: 'C', name: 'Watch', state: 'Shutdown', isAvailable: true }]
      }
    })
    expect(parseSimctl(json)).toEqual([{ id: 'A', name: 'iPhone 15', platform: 'ios', state: 'Booted', emulator: true, version: 'iOS 17.0' }])
  })

  it('why an emulator ended', () => {
    expect(lastWords('INFO    | Android emulator version 36\nERROR   | Not enough disk space to run AVD\nINFO    | bye\n')).toBe('Not enough disk space to run AVD')
    expect(lastWords('\nsomething else\n')).toBe('something else')
    expect(lastWords('')).toBe('')
  })

  it('the size of a screen', () => {
    expect(parseSize('Physical size: 1080x2400\n')).toEqual([1080, 2400])
    expect(parseSize('Physical size: 1080x2400\nOverride size: 720x1600\n')).toEqual([720, 1600])
    // Turned: touches go by how it is held now.
    expect(parseSize('Physical size: 1080x2400\n    init=1080x2400 420dpi cur=2400x1080 app=2400x1017')).toEqual([2400, 1080])
    expect(parseSize('nope')).toBeNull()
  })
})

describe('input', () => {
  it('positions are fractions of the screen', () => {
    expect([toPixel(0.5, 1080), toPixel(1, 1080), toPixel(0, 1080)]).toEqual([540, 1079, 0])
    for (const odd of [1.5, -0.1, Number.NaN]) expect(() => toPixel(odd, 100)).toThrow(/outside 0–1/)
  })

  it('keys and rotations have names', () => {
    expect([keycode('Home'), keycode('esc'), rotation('landscape_right')]).toEqual([3, 111, 3])
    expect(() => keycode('constructor')).toThrow(/unknown key/)
    expect(() => rotation('sideways')).toThrow(/portrait/)
  })

  it('text reaches the device as it was written', () => {
    expect(typing('hi there & $x')).toBe("input text 'hi%sthere%s&%s$x'")
    expect(typing("it's")).toBe(String.raw`input text 'it'\''s'`)
    expect(typing('100%safe')).toBe("input text '100%' && input text 'safe'")
    expect(typing('a\r\nb\tc')).toBe("input text 'a' && input keyevent 66 && input text 'b' && input keyevent 61 && input text 'c'")
    expect(() => typing('dünya')).toThrow(/`ü`/)
  })

  it('a gesture is one run of swipes', () => {
    const points = gesturePoints('[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.4},{"type":"end","x":0.5,"y":0.2}]')
    expect(gesture(points, 400, [100, 1000])).toBe('input swipe 50 800 50 400 200 && input swipe 50 400 50 200 200')
    for (const odd of ['[{"type":"begin","x":0,"y":0}]', '[{"type":"move","x":0,"y":0},{"type":"end","x":0,"y":0}]', '{}', 'x']) {
      expect(() => gesturePoints(odd), odd).toThrow()
    }
  })
})

describe.skipIf(process.platform === 'win32')('with a device', () => {
  beforeEach(() => {
    const tools = path.join(root, 'platform-tools')
    fs.mkdirSync(tools, { recursive: true })
    fs.writeFileSync(
      path.join(tools, 'adb'),
      `#!/bin/sh
echo "$*" >> '${log}'
case "$*" in
  "devices -l") printf 'List of devices attached\\nemulator-1 device model:Pixel_9\\nemulator-2 device model:Fold\\nR5 device model:Phone\\n' ;;
  *"wm size"*) echo 'Physical size: 1000x2000' ;;
  *screencap*) printf '\\211PNG rest' ;;
  *hang*) sleep 2 & echo kept; sleep 2 ;;
  *broken*) echo 'device offline' >&2; exit 1 ;;
esac\n`,
      { mode: 0o755 }
    )
    fs.mkdirSync(path.join(root, 'emulator'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'emulator/emulator'),
      `#!/bin/sh
echo "emulator $*" >> '${log}'
[ "$1" = -list-avds ] && printf 'INFO    | Storing crashdata in: /tmp\\nPixel_9\\nTablet\\n'\n`,
      { mode: 0o755 }
    )
    fs.writeFileSync(log, '')
    vi.stubEnv('ANDROID_HOME', root)
    // Without xcrun: not the simulators of this Mac.
    vi.stubEnv('PATH', '/bin')
  })
  const calls = (): string[] => fs.readFileSync(log, 'utf8').trim().split('\n').filter((line) => line !== 'devices -l' && line !== 'emulator -list-avds')
  const [one, two] = [path.join(root, 'one'), path.join(root, 'two')]

  it('each worktree has its own', async () => {
    await expect(execute('tap', { x: 0.5, y: 0.5, worktree: one })).rejects.toMatchObject({ code: 'ambiguous_device' })
    await execute('attach', { device: 'pixel 9', worktree: one })
    await execute('attach', { device: 'emulator-2', worktree: two })
    expect([attached(one)?.id, attached(two)?.id]).toEqual(['emulator-1', 'emulator-2'])
    expect(await execute('tap', { x: 0.5, y: '0.25', worktree: one })).toEqual({ x: 500, y: 500 })
    expect(calls()).toEqual(['-s emulator-1 shell wm size; dumpsys window displays | grep -m1 cur=', '-s emulator-1 shell input tap 500 500'])
    const listed = (await execute('list', { worktree: one })) as { devices: { id: string; attached: boolean }[] }
    expect(listed.devices.filter((d) => d.attached).map((d) => d.id)).toEqual(['emulator-1'])
    await execute('detach', { worktree: one })
    expect([attached(one), attached(two)?.id]).toEqual([null, 'emulator-2'])
  })

  it('shutting one down detaches it, not the one attached here', async () => {
    await execute('attach', { device: 'emulator-1', worktree: one })
    await execute('attach', { device: 'emulator-2', worktree: two })
    expect(await execute('kill', { device: 'emulator-2', worktree: one })).toEqual({ killed: 'emulator-2' })
    expect([attached(one)?.id, attached(two)]).toEqual(['emulator-1', null])
    await expect(execute('kill', { device: 'R5' })).rejects.toThrow(/real device/)
  })

  it('starts a virtual device by its name, and none that runs', async () => {
    expect(await virtualDevices()).toEqual(['Pixel_9', 'Tablet'])
    expect(await execute('start', { device: 'Tablet' })).toEqual({ started: 'Tablet' })
    await vi.waitFor(() => expect(calls()).toContain('emulator -avd Tablet'))
    expect(await execute('start', { device: 'emulator-1' })).toEqual({ started: 'emulator-1' })
    await expect(execute('start', { device: 'Nexus' })).rejects.toMatchObject({ code: 'device_not_found' })
  })

  it('its screen is saved whole', async () => {
    const { path: file } = (await execute('screenshot', { device: 'emulator-1' })) as { path: string }
    expect(fs.readFileSync(file).subarray(1, 4).toString()).toBe('PNG')
    expect(fs.readdirSync(path.dirname(file))).toEqual([path.basename(file)])
  })

  it('a stuck or failing adb answers in time and says why', async () => {
    await expect(runAdb('x', ['hang'], 200)).rejects.toMatchObject({ code: 'adb_failed', message: 'timed out after 0.2 s' })
    await expect(runAdb('x', ['broken'])).rejects.toMatchObject({ code: 'adb_failed', message: 'device offline' })
    await expect(execute('nope', {})).rejects.toMatchObject({ code: 'unknown_command' })
    await expect(execute('type', { device: 'emulator-1' })).rejects.toMatchObject({ code: 'invalid_argument' })
  })
})
