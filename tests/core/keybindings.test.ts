import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { chordToFile, parseChord } from '../../src/shared/chord'
import * as keybindings from '../../src/core/keybindings'
import { useTemp } from './util/temp'

const temp = useTemp()
const known = (action: string): boolean => action.startsWith('app.')
const platform = ['darwin', 'win32'].includes(process.platform) ? process.platform : 'linux'
const read = (doc: unknown): keybindings.Overrides => keybindings.parseDocument(JSON.stringify(doc), known)
const chords = ({ chords }: keybindings.Overrides): Record<string, string[]> => Object.fromEntries(Object.entries(chords).map(([action, list]) => [action, list.map(chordToFile)]))
const write = (text: string): string => temp.write(keybindings.path(), text)
const onDisk = (): unknown => JSON.parse(temp.read(keybindings.path()))
const setTo = (action: string, ...keys: string[]): void => keybindings.set(action, keys.map(parseChord))

describe('reading', () => {
  it('takes one chord, several or none, the platform over the rest', () => {
    const found = read({
      keybindings: { 'app.palette': ['Mod+P', 'mod+p'], 'app.theme': null, 'app.settings': false, 'app.a': 'Ctrl+Alt+A', 'app.b': [] },
      platforms: { [platform]: { 'app.palette': 'Ctrl+Alt+P' }, amiga: { 'app.a': 'F1' } }
    })
    expect(chords(found)).toEqual({ 'app.palette': ['Ctrl+Alt+P'], 'app.theme': [], 'app.settings': [], 'app.a': ['Ctrl+Alt+A'], 'app.b': [] })
    expect(found.diagnostics).toEqual([])
    expect(chords(read({ keybindings: { 'app.palette': ['Mod+P', 'mod+p'] } }))).toEqual({ 'app.palette': ['Mod+P'] })
  })

  it('tells what is wrong and leaves only that out', () => {
    const found = read({
      keybindings: { 'app.bogus': 'Ctrl+Nope', 'app.half': ['Ctrl+Nope', 'F5'], 'app.number': 5, 'nope.x': 'Mod+X', 'app.ok': 'F6' },
      platforms: [], commands: { key: 'F7' }
    })
    expect(chords(found)).toEqual({ 'app.half': ['F5'], 'app.ok': ['F6'] })
    expect(found.diagnostics.map((d) => `${d.severity}: ${d.message}`)).toEqual([
      'error: `app.bogus`: unknown key `Nope`; shortcut ignored', 'error: `app.half`: unknown key `Nope`; shortcut ignored',
      'error: `app.number`: use a shortcut, a list of shortcuts or null', 'warning: unknown action `nope.x` in `keybindings`',
      'error: `platforms` must be an object', 'error: `commands` must be a list'
    ])
  })

  it('takes the commands of the user', () => {
    const { commands, diagnostics } = read({
      commands: [
        { key: 'Ctrl+Alt+T', command: ' npm test ', type: 'shell' }, { key: 'Ctrl+Alt+L', command: 'npm run lint', description: 'Lint' },
        { key: 'Ctrl+Alt+Y', command: ' ' }, { command: 'ls' }, 'x'
      ]
    })
    expect(commands.map(({ chord, ...rest }) => ({ key: chordToFile(chord), ...rest }))).toEqual([
      { key: 'Ctrl+Alt+T', command: 'npm test', description: 'npm test', in_terminal: false, plugin_action: false },
      { key: 'Ctrl+Alt+L', command: 'npm run lint', description: 'Lint', in_terminal: true, plugin_action: false }
    ])
    expect(diagnostics.map((d) => d.message)).toEqual(['commands[2] has no command', 'commands[3]: empty shortcut', 'commands[4] has no command'])
  })

  it('binds actions of plugins, by their name or as commands', () => {
    const { commands, diagnostics } = read({
      keybindings: { 'plugin:example.layout.apply': 'Ctrl+Alt+X', 'plugin:': 'Ctrl+Alt+Q' },
      platforms: { [platform]: { 'plugin:example.layout.apply': ['Ctrl+Alt+L', 'F9'] } },
      commands: [
        { key: 'Ctrl+Alt+K', command: 'example.layout.board', type: 'plugin_action', description: 'Board' }, { key: 'Ctrl+Alt+J', command: 'plugin:example.layout.apply' }
      ]
    })
    expect(commands.map((c) => [c.command, chordToFile(c.chord), c.description])).toEqual([
      ['example.layout.apply', 'Ctrl+Alt+L', 'example.layout.apply'], ['example.layout.apply', 'F9', 'example.layout.apply'], ['example.layout.board', 'Ctrl+Alt+K', 'Board'],
      ['example.layout.apply', 'Ctrl+Alt+J', 'example.layout.apply']
    ])
    expect(commands.every((c) => c.plugin_action && !c.in_terminal)).toBe(true)
    expect(diagnostics.map((d) => d.message)).toEqual(['unknown action `plugin:` in `keybindings`'])
  })

  it('means the defaults without a file, and with one that is damaged, which stays where it is', () => {
    const none = { chords: {}, commands: [], diagnostics: [] }
    expect(keybindings.load(known)).toEqual(none)
    write(' \n')
    expect(keybindings.load(known)).toEqual(none)
    write('\uFEFF{"keybindings": {"app.theme": "F5"}}')
    expect(chords(keybindings.load(known))).toEqual({ 'app.theme': ['F5'] })
    write('{ nope')
    expect(keybindings.load(known).diagnostics[0]!.message).toMatch(/^keybindings\.json is not valid JSON \(.*\); the default shortcuts are used$/)
    write('[]')
    expect(keybindings.load(known).diagnostics[0]!.message).toBe('keybindings.json must hold a JSON object; the default shortcuts are used')
    expect(fs.readdirSync(temp.at('config'))).toEqual(['keybindings.json'])
  })
})

describe('changing', () => {
  it('binds, unbinds and gives the default back, and leaves the rest of the file', () => {
    write(JSON.stringify({ mine: 1, commands: [], platforms: { [platform]: { 'app.palette': 'F1', 'app.theme': 'F2' } } }))
    setTo('app.palette', 'Mod+P', 'F3')
    setTo('app.theme')
    expect(onDisk()).toEqual({
      mine: 1, commands: [], platforms: { [platform]: {} }, keybindings: { 'app.palette': ['Mod+P', 'F3'], 'app.theme': null }, version: 1
    })
    keybindings.set('app.palette', null)
    expect(chords(keybindings.load(known))).toEqual({ 'app.theme': [] })
    expect(temp.read(keybindings.path())).toMatch(/^\{\n {2}"mine".*\}\n$/s)
  })

  it('never writes over a file it cannot read', () => {
    write('{ broken')
    expect(() => setTo('app.palette', 'F1')).toThrow(/^keybindings\.json is not valid JSON .*; fix it first$/)
    write('{"keybindings": []}')
    expect(() => setTo('app.palette', 'F1')).toThrow('`keybindings` must be an object; fix it first')
    expect(temp.read(keybindings.path())).toBe('{"keybindings": []}')
  })

  it.runIf(process.platform !== 'win32')('keeps a link into the dotfiles of the user', () => {
    const real = temp.write(temp.at('dotfiles', 'keys.json'), '{}')
    fs.mkdirSync(temp.at('config'))
    fs.symlinkSync(real, keybindings.path())
    setTo('app.palette', 'F1')
    expect(fs.lstatSync(keybindings.path()).isSymbolicLink()).toBe(true)
    expect(temp.read(real)).toContain('"F1"')
  })

  it('resets the shortcuts, keeping a copy and the commands of the user', () => {
    expect(keybindings.resetAll()).toBeNull()
    const text = JSON.stringify({ keybindings: { 'app.theme': 'F2' }, platforms: {}, commands: [{ key: 'F4', command: 'ls' }] })
    write(text)
    const backup = keybindings.resetAll()!
    expect(temp.read(backup)).toBe(text)
    expect(onDisk()).toEqual({ commands: [{ key: 'F4', command: 'ls' }], version: 1 })
    write('{ broken')
    expect(temp.read(keybindings.resetAll()!)).toBe('{ broken')
    expect(onDisk()).toEqual({ version: 1 })
  })
})

describe('the commands of the user', () => {
  const command = (key: string, line: string, more: Partial<keybindings.CustomCommand> = {}): keybindings.CustomCommand => ({ chord: parseChord(key), command: line, description: '', in_terminal: true, plugin_action: false, ...more })

  it('are added, changed in place and removed; the rest of the file stays', () => {
    write(JSON.stringify({ note: 'mine', keybindings: { 'app.palette': 'Mod+P' }, commands: [{ key: 'F7', command: 'make', type: 'pane', color: 'red' }, { key: 'F8', command: 'top' }] }))
    keybindings.setCommand(command('F7', 'make'), command('F9', 'make all', { description: 'Build', in_terminal: false }))
    keybindings.setCommand(null, command('Mod+Shift+L', 'npm run lint'))
    expect(onDisk()).toEqual({
      version: 1, note: 'mine', keybindings: { 'app.palette': 'Mod+P' },
      commands: [{ key: 'F9', command: 'make all', description: 'Build', type: 'shell' }, { key: 'F8', command: 'top' }, { key: 'Mod+Shift+L', command: 'npm run lint', type: 'pane' }]
    })
    const { commands, diagnostics } = keybindings.load(known)
    expect(diagnostics).toEqual([])
    keybindings.setCommand(commands[1]!, null)
    expect(keybindings.load(known).commands.map((found) => found.command)).toEqual(['make all', 'npm run lint'])
  })

  it('of a plugin leave the place they were written in', () => {
    write(JSON.stringify({ keybindings: { 'plugin:board.open': ['F7', 'F8'] }, commands: [] }))
    const [first] = keybindings.load(known).commands
    expect(first).toMatchObject({ command: 'board.open', plugin_action: true })
    keybindings.setCommand(first!, { ...first!, chord: parseChord('F9') })
    expect(onDisk()).toEqual({ version: 1, keybindings: { 'plugin:board.open': ['F8'] }, commands: [{ key: 'F9', command: 'board.open', type: 'plugin_action' }] })
  })

  it('are not written over a list that cannot be read', () => {
    write('{"commands": {"key": "F7"}}')
    expect(() => keybindings.setCommand(null, command('F9', 'make'))).toThrow('must be a list')
    expect(onDisk()).toEqual({ commands: { key: 'F7' } })
  })
})
