import './util/sandbox'
import { describe, expect, it } from 'vitest'
import { type Activity, screenAsks, titleActivity } from '../../src/core/term'
import { decide, isComposerLine, promptText, type Signals } from '../../src/core/term/activity'
import { quotePaths } from '../../src/core/term/quote'

it('a window title says what the agent does', () => {
  const titles: [string, Activity | null][] = [
    ['⠋ Claude Code', 'working'],
    ['✳ Claude Code', 'idle'],
    ['✋ Gemini', 'blocked'],
    ['Action Required', 'blocked'],
    ['~/src/cosmo', null],
    ['ready-made', null],
    ['src/done.rs', null],
    ['codex: thinking…', 'working'],
    ['◇ Ready (cosmo)', 'idle'],
    // The more urgent one wins, and a mark before a word.
    ['✋ ⠙ Gemini', 'blocked'],
    ['Done, waiting for you', 'blocked'],
    ['◐ done soon', 'working']
  ]
  for (const [title, says] of titles) expect(titleActivity(title), title).toBe(says)
})

describe('what the agent does', () => {
  const nothing: Signals = { program: null, screen: null, title: null, asks: false, known: false, quiet: null }
  const does = (signals: Partial<Signals>): Activity => decide({ ...nothing, ...signals })

  it('is its own word before its screen, its title, a question and its output', () => {
    expect(does({ program: 'idle', title: 'working' })).toBe('idle')
    expect(does({ screen: 'working', title: 'idle', asks: true })).toBe('working')
    expect(does({ asks: true, quiet: 9000 })).toBe('blocked')
    expect(does({ quiet: 200 })).toBe('working')
    expect(does({ quiet: 9000 })).toBe('idle')
  })

  it('is rest when Cosmo knows its screen and that shows no sign of work, whatever it draws', () => {
    expect(does({ known: true, quiet: 200 })).toBe('idle')
    expect(does({ known: true })).toBe('idle')
    expect(does({ known: true, title: 'working', quiet: 9000 })).toBe('working')
    expect(does({ known: true, screen: 'working', quiet: 9000 })).toBe('working')
  })
})

it('a question on the screen is told from a prompt', () => {
  expect(screenAsks(['Edit main.rs?', 'Do you want to make this edit?', ''])).toBe(true)
  expect(screenAsks([' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'])).toBe(true)
  expect(screenAsks(['› 1. Yes, allow', '  2. No, ask me'])).toBe(true)
  expect(screenAsks(['> 1. fix the bug', '  ? for shortcuts'])).toBe(false)
  // The footer of an agent that works.
  expect(screenAsks(['⠙ Thinking', '──────', '> ', '──────', '  esc to cancel'])).toBe(false)
  // Answered long ago.
  expect(screenAsks(['Do you want to go on? (y/n)', ...'abcdefgh'])).toBe(false)
})

it("Codex's composer is told from its menus", () => {
  for (const line of ['›', '› Ask Codex to do anything', '  › fix the bug']) expect(isComposerLine(line), line).toBe(true)
  for (const line of ['› 1. Yes, allow', '  › 2. No, ask me', '›› nested', '> fix the bug']) expect(isComposerLine(line), line).toBe(false)
})

it('a message that ends in a backslash is still sent', () => {
  expect(['acaba?\\', 'a\\b', 'plain'].map(promptText)).toEqual(['acaba?\\ ', 'a\\b', 'plain'])
})

describe('dropped files', () => {
  it('are quoted for the shell that gets them', () => {
    expect(quotePaths(['/work/a.png'], '/bin/zsh', false)).toBe('/work/a.png ')
    expect(quotePaths(["/work/O'Brien notes.txt", '/b'], '/bin/zsh', false)).toBe("'/work/O'\\''Brien notes.txt' /b ")
    expect(quotePaths(["/O'Brien"], 'pwsh', false)).toBe("'/O''Brien' ")
    expect(quotePaths(['/x\u2019y'], null, false)).toBe("'/x\u2019y' ")
    // On Windows each of the shells has quotes of its own, and Linux other names for the same files.
    const note = "C:\\Users\\me\\it's here.md"
    for (const shell of ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'powershell.exe', null]) expect(quotePaths([note], shell, true)).toBe("'C:\\Users\\me\\it''s here.md' ")
    expect(quotePaths([note], 'cmd.exe', true)).toBe(`"${note}" `)
    expect(quotePaths([note], 'C:\\Program Files\\Git\\bin\\bash.exe', true)).toBe("'C:\\Users\\me\\it'\\''s here.md' ")
    expect(quotePaths([note, '\\\\wsl.localhost\\Ubuntu\\home\\me\\a.md'], 'wsl.exe', true)).toBe("'/mnt/c/Users/me/it'\\''s here.md' /home/me/a.md ")
  })

  it('cannot break out of the quotes', () => {
    // PowerShell ends a text at typographic quotes too.
    expect(quotePaths(['C:\\x\u2019; calc; \u2018.png'], 'pwsh.exe', true)).toBe("'C:\\x\u2019\u2019; calc; \u2018\u2018.png' ")
    for (const quote of "'\u201a\u201b") expect(quotePaths([`a${quote}b`], 'pwsh.exe', true)).toBe(`'a${quote}${quote}b' `)
  })

  it('whose names would press Enter are not pasted', () => {
    expect(quotePaths(['a\nrm -rf /'], null, false)).toBeNull()
    expect(quotePaths(['fine', ''], null, false)).toBeNull()
    expect(quotePaths([], null, false)).toBeNull()
  })
})
