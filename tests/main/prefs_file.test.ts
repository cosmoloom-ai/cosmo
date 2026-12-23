import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PrefsFile } from '../../src/main/prefs_file'
import { DEFAULT_PREFS } from '../../src/shared/prefs'

let file: string
beforeEach(() => {
  file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-prefs-')), 'app.json')
})
afterEach(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }))
const open = (content: unknown): PrefsFile => {
  fs.writeFileSync(file, JSON.stringify(content))
  return new PrefsFile(file)
}

describe('app.json', () => {
  it('is a new installation when there is no file', () => {
    expect(new PrefsFile(file).get()).toEqual(DEFAULT_PREFS)
    expect(open({}).get().onboarding).toBe('done')
  })
  it('keeps what is valid and names what is not', () => {
    const prefs = open({ status_bar: 'yes', sidebar: { ws_names: { '/shop': 'Shop' } }, notices: { position: 'top-left', volume: 40, delay_ms: 'soon' }, updates: { mode: 'often' } })
    expect(prefs.get()).toMatchObject({ status_bar: true, sidebar: { ws_names: { '/shop': 'Shop' } }, notices: { position: 'top-left', volume: 40, delay_ms: 1000 }, updates: { mode: 'check' } })
    expect(prefs.warnings).toEqual(['app.json: status_bar', 'app.json: notices.delay_ms', 'app.json: updates.mode'])
  })
  it('saves a change to a part of a group and says so', () => {
    const prefs = open({ sidebar: { width: 300, pinned_runs: ['a'] } })
    const seen: number[] = []
    prefs.on('change', (next) => seen.push(next.sidebar.width))
    prefs.set({ sidebar: { width: 320 } })
    expect(seen).toEqual([320])
    expect(new PrefsFile(file).get().sidebar).toMatchObject({ width: 320, pinned_runs: ['a'] })
  })
  it('keeps what a newer Cosmo wrote, in groups too', () => {
    const prefs = open({ aura: 'high', notices: { volume: 40, haptics: true }, keep_awake: 'sometimes' })
    prefs.set({ notices: { volume: 50 } })
    expect(prefs.get().keep_awake).toBe('off')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ aura: 'high', keep_awake: 'sometimes', notices: { volume: 50, haptics: true } })
  })
  it('reads an older file whose choices are gone, without a complaint and without a loss', () => {
    const older = { folded: ['/shop'], width: 300, hidden: false, hide: ['cli', 'idle'], ws_names: { '/shop': 'Shop' }, pinned_runs: ['a'], agent_sort: 'priority', status_symbols: true, card_style: 'minimal' }
    const prefs = open({ sidebar: older, pet: true })
    expect(prefs.warnings).toEqual([])
    expect(prefs.get()).toMatchObject({ pet: true, sidebar: { folded: ['/shop'], width: 300, ws_names: { '/shop': 'Shop' }, pinned_runs: ['a'], status_symbols: true } })
    prefs.set({ sidebar: { width: 320 } })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ pet: true, sidebar: { ...older, width: 320 } })
  })
  it('has the pet and the animations on, whatever an older file says, until the user turns them off', () => {
    const prefs = open({ pet: false, animations: false, sound: false })
    expect(prefs.get()).toMatchObject({ pet: true, animations: true, sound: false })
    prefs.set({ sound: true })
    expect(new PrefsFile(file).get()).toMatchObject({ pet: true, animations: true, sound: true })
    prefs.set({ pet: false })
    expect(new PrefsFile(file).get()).toMatchObject({ pet: false, animations: true })
  })
  it('saves later what it could not save now', () => {
    const prefs = open({})
    // A folder where the file was: it can be neither read nor replaced.
    fs.rmSync(file)
    fs.mkdirSync(path.join(file, 'full'), { recursive: true })
    expect(() => prefs.set({ pet: true })).toThrow()
    expect(prefs.get().pet).toBe(true)
    fs.rmSync(file, { recursive: true })
    fs.writeFileSync(file, '{}')
    prefs.set({ sound: false })
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ pet: true, sound: false })
  })
  it('never writes over a damaged file', () => {
    fs.writeFileSync(file, '{ broken')
    const prefs = new PrefsFile(file)
    expect(prefs.get()).toEqual(DEFAULT_PREFS)
    expect(fs.readdirSync(path.dirname(file)).some((name) => name.startsWith('app.json.corrupt-'))).toBe(true)
  })
})
