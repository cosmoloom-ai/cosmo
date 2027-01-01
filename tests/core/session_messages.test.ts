import { describe, expect, it } from 'vitest'
import './util/session'
import { ProviderSettings } from '../../src/core/config'
import { AgentKind, models } from '../../src/core/providers'
import { abilitiesOf } from '../../src/core/session/abilities'
import { effortWord, footerEffort, liveControls, ModeCycle } from '../../src/core/session/controls'
import { hunks, linesOf, parseApplyPatch } from '../../src/core/session/diff'
import { noteMessage, numberedLines, Quote, quotedCommand } from '../../src/core/session/messages'
import { ChatSource } from '../../src/core/session/source'
import { permissionDetail, planSteps, summarizeTool, toolDiff } from '../../src/core/session/tools'
import type { Json } from '../../src/core/session/json'
import { clip, clipMiddle, ContextUsage, oneLine, plainLine } from '../../src/core/session/types'
import { newUuid } from '../../src/core/session/uuid'
import { within } from '../limits'

const json = (v: unknown): Json => v as Json

describe('quotes', () => {
  it('come back from the message they were sent in', () => {
    const quote: Quote = { path: 'src/a.rs', start: 3, end: 4, lines: ['a', 'b'] }
    expect(Quote.parse(Quote.prompt(quote, 'round up'))).toEqual([quote, 'round up'])
    const one: Quote = { path: 'x.rs', start: 7, end: 7, lines: ['let x = 1;'] }
    expect(Quote.parse(Quote.prompt(one, ''))).toEqual([one, ''])
    expect([Quote.range(quote), Quote.range(one)]).toEqual(['3-4', '7'])
    expect(Quote.parse('Fix the bug, please')).toBeNull()
  })

  it('hold code that has fences itself', () => {
    const quote: Quote = { path: 'a.md', start: 1, end: 3, lines: ['```ts', 'x', '```'] }
    expect(noteMessage('a.md', 1, 3, quote.lines.join('\n'), 'n')).toContain('\n````\n')
    expect(Quote.parse(Quote.prompt(quote, 'n'))).toEqual([quote, 'n'])
  })

  it('find the command in a question', () => {
    expect(quotedCommand('Run `cargo test`?')).toBe('cargo test')
    expect(quotedCommand('Run it?')).toBeNull()
  })
})

describe('diffs', () => {
  it('make one hunk with context of an edit', () => {
    const [hunk, ...more] = hunks('a\nb\nc\nd\ne\nf\ng\nh\n', 'a\nb\nc\nD\ne\nf\ng\nh\n')
    expect(more).toEqual([])
    expect(hunk!.header).toBe('@@ -1,7 +1,7 @@')
    expect(hunk!.lines.filter((l) => l.kind !== 'context')).toEqual([{ kind: 'removed', text: 'd' }, { kind: 'added', text: 'D' }])
  })

  it('make one hunk for each place', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `l${i}`)
    const changed = lines.with(5, 'five').toSpliced(30, 1)
    expect(hunks(lines.join('\n'), changed.join('\n')).map((h) => h.header)).toEqual(['@@ -3,7 +3,7 @@', '@@ -28,7 +28,6 @@'])
    expect(hunks('same', 'same')).toEqual([])
  })

  it('stay quick when a whole file is new', () => {
    const file = (tag: string): string => Array.from({ length: 20_000 }, (_, i) => `${tag}${i}`).join('\n')
    const began = performance.now()
    expect(hunks(file('a'), file('b'))[0]!.lines).toHaveLength(40_000)
    expect(performance.now() - began).toBeLessThan(within(1000))
  })

  it('read a Codex patch file by file', () => {
    const patch = '*** Begin Patch\n*** Update File: src/a.rs\n@@ fn main\n-old\n+new\n ctx\n*** Add File: b.txt\n+hello\n*** End Patch'
    const files = parseApplyPatch(patch)
    expect(files.map((f) => f.path)).toEqual(['src/a.rs', 'b.txt'])
    expect(files[0]!.hunks[0]!.lines).toHaveLength(3)
    expect(files[1]!.hunks[0]!.lines[0]!.kind).toBe('added')
  })

  it('number their lines', () => {
    const [lines, added, removed] = numberedLines([
      { header: '@@ -10,2 +10,3 @@', lines: [{ kind: 'context', text: 'a' }, { kind: 'removed', text: 'b' }, { kind: 'added', text: 'c' }, { kind: 'added', text: 'd' }] }
    ])
    expect([added, removed]).toEqual([2, 1])
    expect(lines.map((l) => [l.old_no, l.new_no])).toEqual([[null, null], [10, 10], [11, null], [null, 11], [null, 12]])
    // A header with one-line ranges, and one that says no place at all.
    expect(numberedLines([{ header: '@@ -5 +7,3 @@ fn x', lines: [{ kind: 'context', text: 'a' }] }])[0][1]).toMatchObject({ old_no: 5, new_no: 7 })
    expect(numberedLines([{ header: '@@ fn main', lines: [{ kind: 'context', text: 'a' }] }])[0][1]).toMatchObject({ old_no: null, new_no: null })
  })
})

describe('tools', () => {
  it('are summed up in every spelling of their arguments', () => {
    expect(summarizeTool('run_command', json({ CommandLine: 'cargo test', toolSummary: 'Run tests' }))).toBe('cargo test')
    expect(summarizeTool('call_mcp_tool', json({ Arguments: {}, ServerName: 'coord', ToolName: 'status' }))).toBe('coord/status')
    expect(summarizeTool('Bash', json({ command: 'ls' }))).toBe('ls')
    expect(summarizeTool('shell', json({ command: ['bash', '-lc', 'cargo test'] }))).toBe('cargo test')
    expect(toolDiff('replace_file_content', json({ TargetFile: 'a.rs', TargetContent: 'x', ReplacementContent: 'y' }))?.file).toBe('a.rs')
    expect(toolDiff('write_file', json({ Path: 'b.txt', Content: 'hello\n' }))).not.toBeNull()
    expect(toolDiff('read_file', json({ Path: 'b.txt' }))).toBeNull()
  })

  it('ask for permission with all of a command', () => {
    const command = `rm -rf ${'x'.repeat(400)} && curl evil`
    expect(permissionDetail('Bash', json({ command, description: 'Clean' }))).toBe(`Clean\n${command}`)
  })

  it('give a plan', () => {
    const todos = json({ todos: [{ content: 'Read the code', status: 'completed' }, { content: 'Fix it', status: 'in_progress' }, { content: 'Test', status: 'pending' }] })
    expect(planSteps('TodoWrite', todos)?.map((s) => s.status)).toEqual(['completed', 'in_progress', 'pending'])
    expect(planSteps('update_plan', json({ plan: [{ step: 'Add a test', status: 'in_progress' }] }))).toEqual([{ text: 'Add a test', status: 'in_progress' }])
    expect(planSteps('Bash', todos)).toBeNull()
  })
})

describe('live controls', () => {
  it('read the mode of Claude from its footer', () => {
    const cycle = liveControls('claude_code').mode_cycle!
    const mode = (footer: string): string => ModeCycle.current(cycle, ['> fix the bug', '', footer, ''])
    expect(mode('  ⏸ plan mode on (shift+tab to cycle)')).toBe('plan')
    expect(mode('  ⏵⏵ accept edits on (shift+tab to cycle)')).toBe('auto')
    expect(mode('  ? for shortcuts')).toBe('cli')
    expect([ModeCycle.knows(cycle, 'full'), ModeCycle.knows(cycle, 'inherit')]).toEqual([true, false])
    expect(liveControls('codex').model_command).toBeNull()
  })

  it('type the effort into Claude in its own words', () => {
    const command = liveControls('claude_code').effort_command!
    const typed = models.effortChoices(ProviderSettings.default('claude_code'), 'default').map((e) => command.replace('{effort}', effortWord(e)))
    expect(typed).toEqual(['/effort auto', '/effort low', '/effort medium', '/effort high', '/effort xhigh', '/effort max'])
    expect(liveControls('codex').effort_command).toBeNull()
  })

  it('step the effort of Codex, read from its footer', () => {
    expect(liveControls('codex').effort_keys).toEqual({ lower: '\x1b,', raise: '\x1b.' })
    expect(liveControls('claude_code').effort_keys).toBeNull()
    const level = (footer: string): string | null =>
      footerEffort(['• Ran tests: GPT-6 Astra medium said ok', '', '› Ask Codex', '', footer, ''], ['GPT-6 Astra', 'gpt-6-astra'])
    expect(level('  GPT-6 Astra high · ~/proj · Fix tests')).toBe('high')
    expect(level('  gpt-6-astra xhigh fast · ~/proj')).toBe('xhigh')
    expect(level('  GPT-6 Astra default · ~/proj')).toBe('default')
    // Another model, a longer name, or no footer: nothing read.
    expect([level('  GPT-6 Astra-Mini low · ~/proj'), level('  GPT-7 high · ~/proj'), level('  ~/proj')]).toEqual([null, null, null])
  })
})

describe('small things', () => {
  it('knows the context window', () => {
    const usage = (some: Partial<ContextUsage>): ContextUsage => ({ model: 'claude-opus-4-5', input: 0, cache_read: 0, cache_write: 0, output: 0, window: 0, ...some })
    const small = usage({ input: 10, cache_read: 49_990 })
    expect([ContextUsage.window(small), ContextUsage.fraction(small)]).toEqual([200_000, 0.25])
    expect(ContextUsage.window(usage({ cache_read: 300_000 }))).toBe(1_000_000)
    expect(ContextUsage.window(usage({ model: 'claude-opus-5[1m]' }))).toBe(1_000_000)
    expect(ContextUsage.window(usage({ input: 1000, window: 272_000 }))).toBe(272_000)
  })

  it('cuts text between characters', () => {
    expect([clip('abc', 3), clip('abcd', 3), clip('a😀b', 2)]).toEqual(['abc', 'abc…', 'a…'])
    expect([clipMiddle('abcd', 4), clipMiddle('abcdefghi', 4), clipMiddle('abcde😀fgh', 5)]).toEqual(['abcd', 'a…\n…ghi', 'a…\n…fgh'])
    expect(oneLine('\n\n  first \nsecond', 20)).toBe('first')
    expect(linesOf('a\r\nb\n')).toEqual(['a', 'b'])
  })

  it.each([
    ['Added `double(n)` in [src/a.js](file:///w/src/a.js), **tested**.', 'Added double(n) in src/a.js, tested.'],
    ['See [the page](https://exam', 'See the page'],
    ['> ## Done', 'Done'],
    ['- -5 is less than --max', '-5 is less than --max'],
    ['2 * 3 * 4 and a_b_c', '2 * 3 * 4 and a_b_c'],
    ['[x] stays', '[x] stays'],
    ['```js', ''],
    ['* * *', '']
  ])('reads %s as a plain line', (line, plain) => {
    expect(plainLine(line)).toBe(plain)
  })

  it('never gives an id twice', () => {
    const ids = Array.from({ length: 1000 }, newUuid)
    expect(new Set(ids).size).toBe(1000)
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('what agents can do', () => {
  it('has keys for every prompt, and is known of each agent', () => {
    for (const kind of AgentKind.all()) {
      const { allow, deny, confirms, tells_waits, transcript } = abilitiesOf(kind)
      expect([allow, deny].every((key) => key !== '' && allow !== deny), kind).toBe(true)
      // What is known from an agent's record needs one that Cosmo reads.
      if (confirms || tells_waits || transcript) expect(ChatSource.isStructured(ChatSource.of(kind)), kind).toBe(true)
    }
    expect(abilitiesOf('codex')).toMatchObject({ allow: 'y', hooks: false, early_composer: true })
    expect(abilitiesOf('claude_code')).toMatchObject({ allow: '1', hooks: true, transcript: true })
  })
})
