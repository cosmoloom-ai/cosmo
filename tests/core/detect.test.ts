import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as detect from '../../src/core/detect'
import { isRule, parsePlace, ScreenLines } from '../../src/core/detect/places'
import { AgentKind } from '../../src/core/providers'

const screen = (text: string, title = ''): detect.Screen => ({ text, title, progress: '' })

function verdict(agentId: string, text: string | string[], title = ''): detect.State | null {
  const rules = detect.builtIn(detect.catalogueLabel(agentId) ?? agentId)!
  return rules.read(screen(Array.isArray(text) ? text.join('\n') : text, title))?.state ?? null
}

const cut = (text: string, place: string): string => parsePlace(place).cut(new ScreenLines(screen(text)))

describe('built-in rules', () => {
  it('compile, one set per agent, and the catalogue maps to them', () => {
    const all = detect.list()
    expect(all.map((a) => a.agent)).toEqual(all.map((a) => a.agent).toSorted())
    expect(all).toHaveLength(fs.readdirSync('resources/detect').length)
    for (const { agent, rules, warning } of all) {
      expect(rules.agent, 'filed under the right agent').toBe(agent)
      expect(rules.revision, agent).not.toBeNull()
      expect(warning).toBeNull()
    }
    expect(detect.forAgent('antigravity')?.agent).toBe('agy')
    expect(detect.forAgent('qwen_code')?.agent).toBe('qwen')
    expect(detect.forAgent('opencode2')?.agent).toBe('opencode')
    expect(detect.builtIn('claude-code')?.agent, 'other names').toBe('claude')
    expect(detect.forAgent('aider')).toBeNull()
  })

  it('know ids that are in the catalogue', () => {
    const mapped = AgentKind.all().filter((k) => detect.catalogueLabel(k) !== null)
    expect(mapped.length).toBeGreaterThan(20)
  })

  it('Antigravity: the footer, a permission list, and rest', () => {
    const line = '─'.repeat(40)
    expect(verdict('antigravity', ['> fix the failing test', '', '⠙ Reading src/term.ts', '', line, '> ', line, '  esc to cancel'])).toBe('working')
    const asking = ['  Run command', '  npm test', '', '  ❯ Allow once', '    Allow for this conversation', '    Deny', '', '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command', '  esc to cancel']
    expect(verdict('antigravity', asking)).toBe('blocked')
    expect(verdict('antigravity', ['  Done: the test passes now.', '', '──────────', '> ', '──────────', '  ? for shortcuts'])).toBeNull()
  })

  it('Claude Code: dialogs, title, turn, rest and the transcript viewer', () => {
    const bash = [' Bash command', '', '   rm -rf build', '   Remove the build folder', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)']
    expect(verdict('claude_code', bash)).toBe('blocked')
    expect(verdict('claude_code', [' Do you trust the files in this folder?', ' ❯ 1. Yes, proceed', '   2. No, exit', '', ' Enter to confirm · Esc to cancel'])).toBe('blocked')
    expect(verdict('claude_code', '', '⠂ Claude Code')).toBe('working')
    expect(verdict('claude_code', '', '◑ Claude Code')).toBe('working')
    expect(verdict('claude_code', '', '✳ Claude Code')).toBe('idle')
    expect(verdict('claude_code', ['> refactor', '', '✻ Thinking… (12s · ↓ 300 tokens)', '', '────────', '❯ ', '────────', '  ⏵⏵ accept edits on · esc to interrupt'])).toBe('working')
    expect(verdict('claude_code', ['● Done.', '', '────────', '❯ ', '────────', '  ? for shortcuts'])).toBe('idle')
    expect(detect.builtIn('claude')!.read(screen('…\n  Showing detailed transcript · ctrl+o to toggle'))).toMatchObject({ hold: true, rule: 'transcript-viewer' })
    expect(verdict('claude_code', 'FAKE AGENT r-1\ngot hello'), 'output of an unrelated program').toBeNull()
  })

  it('the other agents', () => {
    const cases: [agent: string, text: string, title: string, state: detect.State][] = [
      ['gemini', '⠼ Thinking about it (esc to cancel, 3s)', '', 'working'],
      ['gemini', '│ Apply this change?\n│ ● 1. Yes, allow once\n│   2. No', '', 'blocked'],
      ['codex', '', '⠹ codex', 'working'],
      ['codex', '', 'Action Required', 'blocked'],
      ['codex', '• Working (12s • esc to interrupt)\n\n› ', '', 'working'],
      ['hermes', '', '⏳ hermes', 'working'],
      ['hermes', '', '✓ hermes', 'idle'],
      ['maki', 'hi\n ⠋ [BUILD] model', '', 'working'],
      ['maki', 'hi\n [BUILD] model', '', 'idle'],
      ['pi', '\n⠋ Working\n', '', 'working'],
      ['opencode', '△ Permission required\n esc dismiss', '', 'blocked'],
      ['droid', 'Run it?\n> Yes, allow\n  No, cancel', '', 'blocked'],
    ]
    for (const [agent, text, title, state] of cases) expect(verdict(agent, text, title), `${agent}: ${text || title}`).toBe(state)
  })
})

const rule = (id: string, state: string, more: string): string => `[[rule]]\nid = "${id}"\nstate = "${state}"\n${more}\n`

describe('rule files', () => {
  it('rank, negation, places and hold', () => {
    const rules = detect.RuleSet.compile(
      [
        'agent = "test"',
        rule('low', 'idle', `rank = 1\nwhen = 'has "match"'`),
        rule('high', 'working', `rank = 10\nwhen = '''has "MATCH" and (~ /w[io]n/ or has "fallback") and not has "blocked"'''`),
        rule('bottom', 'blocked', `rank = 20\nin = "tail(1)"\nwhen = 'line /^exact line$/'`),
        rule('picker', 'hold', `rank = 30\nwhen = 'has "select model"'`),
        rule('tie', 'blocked', `rank = 1\nwhen = 'has "match"'`),
      ].join('\n')
    )
    const read = (text: string): unknown[] | null => {
      const v = rules.read(screen(text))
      return v && [v.rule, v.state]
    }
    expect(read('match win')).toEqual(['high', 'working'])
    expect(read('match win blocked'), 'a tie goes to the earlier rule').toEqual(['low', 'idle'])
    expect(read('exact line\nmatch')).toEqual(['low', 'idle'])
    expect(read('match\nexact line\n\n')).toEqual(['bottom', 'blocked'])
    expect(read('nothing')).toBeNull()
    expect(rules.read(screen('Select model'))).toMatchObject({ hold: true, state: 'unknown' })
  })

  it('that make no sense are refused with the reason', () => {
    const one = (when: string, extra = ''): string => `agent = "x"\n${extra}\n${rule('r', 'idle', `when = '${when}'`)}`
    expect(detect.RuleSet.compile(one('has "a"')).agent).toBe('x')
    const cases: [text: string, reason: string][] = [
      ['agent = "x"\n', 'at least one'],
      [one('has "a"').replace('agent = "x"', ''), '`agent` must name'],
      [one('nowhere has "a"'), 'unknown place'],
      [one('~ /(/'), 'unclosed group'],
      [one('not has "a"'), 'look for something'],
      [one('has "a" and'), 'expected `has'],
      [one('has "a'), 'unclosed text'],
      [one('~ /a'), 'unclosed pattern'],
      [one('has ""'), '`has` needs a text'],
      [one('(has "a"'), 'expected `)`'],
      [one('has "a" has "b"'), 'after a complete expression'],
      [one('has "a" & has "b"'), 'unexpected `&`'],
      [one(''), '`when` is empty'],
      [one('tail has "a"'), 'needs a line count'],
      [one('tail(0) has "a"'), 'must be 1 to'],
      [one('screen(2) has "a"'), 'takes no line count'],
      [one(`has "${'a'.repeat(600)}"`), 'longer than 512'],
      [one(`${'not '.repeat(20)} has "a"`), 'nested deeper'],
      [one(Array(300).fill('has "a"').join(' or ')), 'more than 256 parts'],
      [one('has "a"', 'surprise = 1'), 'unknown field `surprise`'],
      [one('has "a"', 'needs_engine = 99'), 'need engine 99'],
      [`agent = "x"\n${rule('r', 'hold', `shows = true\nwhen = 'has "a"'`)}`, 'can `show`'],
      [`agent = "x"\n${rule('r', 'asleep', `when = 'has "a"'`)}`, 'unknown state `asleep`'],
      [`${one('has "a"')}${rule('r', 'idle', `when = 'has "a"'`)}`, 'two rules are called r'],
    ]
    for (const [text, reason] of cases) expect(() => detect.RuleSet.compile(text), text.slice(0, 120)).toThrow(reason)
  })

  it('places cut the screen', () => {
    const box = 'reply\nabove\n────\n❯ typed\n────\nfooter'
    const cases: [text: string, place: string, cut: string][] = [
      [box, 'box', '❯ typed\n'],
      [box, 'above_box', 'reply\nabove\n'],
      [box, 'last_above_box', 'above'],
      [box, 'footer', 'footer'],
      ['a\nb\n\nc', 'tail(2)', 'b\n\nc'],
      ['a\nb\nc', 'rows(2)', 'b\nc'],
      ['\na\nb\nc', 'head(2)', '\na\nb\n'],
      ['x\n› typed\nafter', 'after_prompt', 'after'],
      ['x\n› typed\nafter', 'before_prompt', 'x\n'],
      ['no box here', 'box', ''],
      ['no box here', 'footer', 'no box here'],
      ['no box here', 'last_above_box', 'no box here'],
      ['', 'tail(3)', ''],
      ['a\n\n', 'tail(5)', 'a\n\n'],
    ]
    for (const [text, place, expected] of cases) expect(cut(text, place), `${place} of ${JSON.stringify(text)}`).toBe(expected)
    for (const line of ['  ──────  ', '─── label ', '─']) expect(isRule(line), line).toBe(true)
    for (const line of ['─ x', 'text', '']) expect(isRule(line), line).toBe(false)
  })

  it('in the local folder replace a built-in set, with a warning when they cannot', () => {
    const dir = detect.overrideDir()
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'maki.toml')
    fs.writeFileSync(file, `agent = "maki"\nrevision = "local-1"\n${rule('mine', 'blocked', `rank = 10\nwhen = 'has "halt and catch fire"'`)}`)
    fs.writeFileSync(path.join(dir, 'muse.toml'), `agent = "codex"\n${rule('x', 'idle', `when = 'has "x"'`)}`)
    fs.writeFileSync(path.join(dir, 'kiro.toml'), 'this is not toml [')
    const all = new Map(detect.reload().map((a) => [a.agent, a]))
    expect(all.get('maki')).toMatchObject({ origin: file, warning: null, rules: { revision: 'local-1' } })
    expect(all.get('muse')).toMatchObject({ origin: 'built-in', warning: expect.stringContaining('written for codex') })
    expect(all.get('kiro')?.warning).toContain('does not compile')
    expect(all.get('claude')).toMatchObject({ origin: 'built-in', warning: null })

    const input = screen('boot\nhalt and catch fire\n')
    const shipped = detect.builtIn('maki')!
    expect(detect.latest(shipped).read(input)?.state).toBe('blocked')
    const e = detect.explain('maki', input)
    expect(e).toMatchObject({ verdict: 'blocked', rules: { origin: file }, winner: { id: 'mine' }, checked: [{ seen: [{ place: 'screen', bytes: 25 }] }] })
    const text = detect.explainText(e, true)
    expect(text).toContain('winner: mine  rank 10 → blocked')
    expect(text).toContain('+ mine')

    fs.rmSync(file)
    detect.reload()
    expect(detect.active('maki')?.origin).toBe('built-in')
    expect(detect.latest(shipped)).toBe(shipped)
    fs.rmSync(dir, { recursive: true })
    detect.reload()
  })

  it('explain says so when nothing matched or there are no rules', () => {
    const e = detect.explain('claude', screen(''))
    expect(e).toMatchObject({ agent: 'claude', verdict: 'idle', winner: null, fallback: detect.NO_RULE_MATCHED, rules: { origin: 'built-in' } })
    expect(detect.explainText(e, false)).toContain('winner: none')
    expect(detect.explain('aider', screen(''))).toMatchObject({ verdict: 'unknown', warning: expect.stringContaining('no screen rules') })
  })
})
