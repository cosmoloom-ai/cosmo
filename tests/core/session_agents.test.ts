import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { age, folder, write } from './util/session'
import { context, follow, items, readAll, replay, until } from './util/session_reader'
import { ProviderSettings } from '../../src/core/config'
import { Conversations } from '../../src/core/session/antigravity'
import { Chat } from '../../src/core/session/chat'
import { Sessions } from '../../src/core/session/copilot'
import { SessionFiles } from '../../src/core/session/droid'
import type { Json } from '../../src/core/session/json'
import { typedText, wireLog, WireLogs } from '../../src/core/session/kimi'
import { Conversation, OpenCodeReader, pickSession } from '../../src/core/session/opencode'
import { folderIn, Projects } from '../../src/core/session/qoder'
import { Chats } from '../../src/core/session/qwen'
import { ChatSource, readerWithSettings } from '../../src/core/session/source'
import { TranscriptReader } from '../../src/core/session/transcript'

const json = (v: unknown): Json => v as Json
const lines = (...records: object[]): string[] => records.map((r) => JSON.stringify(r))

describe('Antigravity', () => {
  const STEPS = [
    '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","created_at":"2026-12-03T10:01:09Z","content":"<USER_REQUEST>\\nprint 7\\n</USER_REQUEST>\\n<ADDITIONAL_METADATA>\\nThe current local time is: 2026-12-03T13:01:09+03:00.\\n</ADDITIONAL_METADATA>"}',
    '{"step_index":"1","source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","model":"m","thinking":"Run it.","tool_calls":[{"name":"run_command","args":{"CommandLine":"python -c \\"print(7)\\"","toolSummary":"Run python"}},{"name":"write_file","args":{"Path":"C:\\\\w\\\\seven.txt","Content":"7\\n","Overwrite":true}}]}',
    '{"step_index":2,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created At: 2026-12-03T13:01:12+03:00\\nCompleted At: 2026-12-03T13:01:13+03:00\\n7"}',
    '{"step_index":3,"source":"MODEL","type":"GENERIC","status":"ERROR","error":"permission check failed: user denied permission","content":"Created At: x\\nEncountered error"}',
    '{"step_index":4,"source":"SYSTEM","type":"SYSTEM_MESSAGE","status":"DONE","content":"notice"}',
    '{"step_index":5,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"It printed **7**."}'
  ]
  const agy = new Conversations('/nowhere')

  it('steps become chat', () => {
    const { chat, signals } = replay(agy.record, STEPS)
    expect(items(chat)).toMatchObject([
      { type: 'user_message', text: 'print 7' },
      { type: 'thinking', text: 'Run it.' },
      { type: 'tool_call', input: 'python -c "print(7)"', output: '7', status: 'ok' },
      { type: 'tool_call', status: 'error', output: expect.stringContaining('denied') },
      { type: 'diff', file: 'C:\\w\\seven.txt' },
      { type: 'agent_text', text: 'It printed **7**.' }
    ])
    expect(signals).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
  })

  it('a used up quota is a usage limit, an old one read back is not', () => {
    const failed = (created_at: string, error: string): string[] =>
      lines({ step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'ERROR', created_at, error })
    const kinds = (step: string[]): string[] => replay(agy.record, step).signals.map((s) => s.kind)
    expect(kinds(failed(new Date().toISOString(), 'RESOURCE_EXHAUSTED: You have exhausted your capacity on this model.'))).toEqual(['turn_ended', 'usage_limit'])
    expect(kinds(failed('2020-01-01T00:00:00Z', 'Quota exceeded'))).toEqual([])
  })

  it('takes canceled and odd steps', () => {
    const { ops } = replay(agy.record, ['{"step_index":9,"source":"MODEL","type":"GENERIC","status":"CANCELED"}', '{"source":"MODEL","type":"PLANNER_RESPONSE","content":"no index"}', 'not json'])
    expect(ops).toEqual([{ kind: 'tool_result', id: 'agy:9', output: 'Canceled', ok: false }])
    const one = (step: object): unknown => items(replay(agy.record, lines({ step_index: 1, source: 'USER', type: 'REQUEST', ...step })).chat)[0]
    expect(one({ content: 'plain prompt ' })).toEqual({ type: 'user_message', text: 'plain prompt' })
    const { ops: kept } = replay(agy.record, lines({ step_index: 2, source: 'MODEL', type: 'GENERIC', content: 'Created At: a\nbody\nCreated At: kept' }))
    expect(kept).toMatchObject([{ output: 'body\nCreated At: kept' }])
  })

  it('finds the conversation of the run by the history file, and follows it', async () => {
    const home = folder('agy')
    const cwd = folder()
    const log = (id: string): string => path.join(home, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
    for (const id of ['mine', 'other']) write(log(id), [STEPS[0]!])
    write(path.join(home, 'history.jsonl'), lines(
      { display: 'x', timestamp: 1, workspace: cwd, conversationId: 'mine' },
      { display: 'y', timestamp: 2, workspace: path.join(home, 'elsewhere'), conversationId: 'other' }
    ))
    const got = follow(new TranscriptReader(context(cwd), new Conversations(home)))
    await until(() => got.signals.length > 0)
    expect(got.signals).toContainEqual({ kind: 'session_id', value: 'mine' })
    expect(got.chat.entries()).toHaveLength(1)
    fs.appendFileSync(log('mine'), `${STEPS[5]}\n`)
    await until(() => got.chat.entries().length === 2)
    expect(items(got.chat)[1]).toEqual({ type: 'agent_text', text: 'It printed **7**.' })
  })
})

describe('Copilot', () => {
  it('events become chat, those of subagents do not', async () => {
    const root = folder('copilot')
    const cwd = folder()
    write(path.join(root, 's1/events.jsonl'), [
      ...lines({ type: 'session.start', id: 'e0', data: { sessionId: 's1', context: { cwd } } }),
      '{"type":"user.message","id":"e1","data":{"content":"list files"}}',
      '{"type":"user.message","id":"e2","data":{"content":"sub prompt","source":"agent-explore"}}',
      '{"type":"assistant.message","id":"e3","data":{"content":"Listing.","toolRequests":[{"toolCallId":"t1","name":"bash","arguments":"{\\"command\\":\\"ls\\"}"},{"toolCallId":"t2","name":"create","arguments":{"path":"a.txt","file_text":"hi\\n"}}]}}',
      '{"type":"tool.execution_complete","id":"e4","data":{"toolCallId":"t1","success":true,"result":{"content":"a.txt"}}}',
      '{"type":"assistant.message","id":"e5","agentId":"sub","data":{"content":"from a sub-agent"}}',
      '{"type":"tool.execution_complete","id":"e6","data":{"toolCallId":"t9","parentToolCallId":"t1","success":true}}'
    ])
    const got = await readAll(new TranscriptReader(context(cwd), new Sessions(root)))
    expect(got.signals).toContainEqual({ kind: 'session_id', value: 's1' })
    expect(items(got.chat)).toMatchObject([
      { type: 'user_message', text: 'list files' },
      { type: 'agent_text', text: 'Listing.' },
      { type: 'tool_call', input: 'ls', output: 'a.txt', status: 'ok' },
      { type: 'tool_call', input: 'a.txt', status: 'running' },
      { type: 'diff', file: 'a.txt' }
    ])
  })

  it('tells of failures', () => {
    const { ops } = replay(new Sessions('').record, [
      '{"type":"tool.execution_complete","id":"x","data":{"toolCallId":"t1","success":false,"error":{"message":"denied"}}}',
      '{"type":"session.error","id":"y","data":{"message":"rate limited"}}'
    ])
    expect(ops).toMatchObject([{ kind: 'tool_result', output: 'denied', ok: false }, { kind: 'upsert', key: 'cp:y:e', item: { type: 'error', text: 'rate limited' } }])
  })
})

describe('Qwen', () => {
  it('records become the chat of the run in their folder', async () => {
    const root = folder('qwen')
    const cwd = folder()
    write(path.join(root, 'p/chats/s1.jsonl'), lines(
      { uuid: 'u1', sessionId: 's1', type: 'user', cwd, message: { role: 'user', parts: [{ text: 'fix it' }] } },
      { uuid: 'a1', sessionId: 's1', type: 'assistant', cwd, message: { role: 'model', parts: [
        { text: 'Looking', thought: true }, { text: 'On it.' }, { functionCall: { id: 'c1', name: 'edit', args: { file_path: 'a.rs', old_string: 'x', new_string: 'y' } } }
      ] } },
      { uuid: 'r1', sessionId: 's1', type: 'tool_result', cwd, message: { role: 'user', parts: [{ functionResponse: { id: 'c1', name: 'edit', response: { output: 'ok' } } }] },
        toolCallResult: { callId: 'c1', status: 'success', resultDisplay: 'Edited a.rs' } }
    ))
    // A project used before: a new chat changes only the time of `chats`.
    age(30, path.join(root, 'p'))
    write(path.join(root, 'q/chats/s2.jsonl'), lines({ uuid: 'x', sessionId: 's2', type: 'user', cwd: path.join(root, 'else') }))
    const got = await readAll(new TranscriptReader(context(cwd), new Chats(root)))
    expect(got.signals).toContainEqual({ kind: 'session_id', value: 's1' })
    expect(items(got.chat)).toMatchObject([
      { type: 'user_message', text: 'fix it' },
      { type: 'thinking', text: 'Looking' },
      { type: 'agent_text', text: 'On it.' },
      { type: 'tool_call', status: 'ok', output: 'Edited a.rs' },
      { type: 'diff', file: 'a.rs' }
    ])
  })
})

describe('Kimi', () => {
  // Records as Kimi Code 2.7.2 writes them.
  const WIRE = [
    '{"type":"turn.prompt","agentId":"main","input":[{"type":"text","text":"Third with thinking"}],"origin":{"kind":"user"},"promptId":"msg_1","turnId":0,"trigger":"normal","time":1795740550363}',
    '{"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"Third with thinking"}],"toolCalls":[],"id":"msg_1","origin":{"kind":"user"}},"time":1795740550363}',
    '{"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>\\nAuto permission mode is active.</system-reminder>"}],"toolCalls":[],"origin":{"kind":"injection","variant":"permission_mode"}},"time":1795740550371}',
    '{"type":"context.append_loop_event","agentId":"main","event":{"type":"step.begin","uuid":"s1","turnId":"0","step":1},"time":1795740550380}',
    '{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"p1","turnId":"0","step":1,"block":0,"part":{"type":"think","think":"pondering secretly"}},"time":1795740550390}',
    '{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"p2","turnId":"0","step":1,"block":1,"part":{"type":"text","text":"ECHO[1]: Third with thinking"}},"time":1795740550390}',
    '{"type":"turn.ended","agentId":"main","turnId":0,"reason":"completed","durationMs":24,"time":1795740550392}'
  ]

  it('wire records become chat, the index names the folder', async () => {
    const home = folder('kimi')
    const cwd = folder()
    write(path.join(home, 'sessions/wd_work_0123456789ab/session_abc/agents/main/wire.jsonl'), WIRE)
    write(path.join(home, 'session_index.jsonl'), lines({ sessionId: 'session_abc', workDir: cwd }))
    const got = await readAll(new TranscriptReader(context(cwd), new WireLogs(home)))
    expect(got.signals.map((s) => s.kind)).toEqual(['session_id', 'source_path', 'turn_started', 'turn_ended'])
    expect(got.signals[0]).toEqual({ kind: 'session_id', value: 'session_abc' })
    expect(items(got.chat)).toEqual([
      { type: 'user_message', text: 'Third with thinking' },
      { type: 'thinking', text: 'pondering secretly' },
      { type: 'agent_text', text: 'ECHO[1]: Third with thinking' }
    ])
  })

  it('its state names the main agent', async () => {
    const home = folder('kimi')
    write(path.join(home, 'state.json'), '{"agents":{"sub1":{"type":"sub","parentAgentId":"a7"},"a7":{"type":"main"}}}')
    expect(await wireLog(home)).toBe(path.join(home, 'agents/a7/wire.jsonl'))
    expect(typedText(json([{ type: 'text', text: 'look' }, { type: 'image_url' }]))).toBe('look\n[image]')
  })
})

describe('Droid', () => {
  it('session records become chat', async () => {
    const home = folder('droid')
    const cwd = folder()
    write(path.join(home, 'sessions/work/s1.jsonl'), lines(
      { type: 'session_start', id: 's1', cwd, title: 'hi' },
      { type: 'message', id: 'n1', message: { role: 'user', content: [{ type: 'text', text: 'No active subscription found.' }], visibility: 'user_only' } },
      { type: 'message', id: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'show the folder' }] } },
      { type: 'message', id: 'a1', message: { role: 'assistant', content: [
        { type: 'thinking', thinking: 'I should run pwd' }, { type: 'text', text: 'Let me check.' }, { type: 'tool_use', id: 'c1', name: 'Execute', input: { command: 'pwd' } }
      ] } },
      { type: 'message', id: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: false, content: '/w\n\n[Process exited with code 0]' }] } }
    ))
    const got = await readAll(new TranscriptReader(context(cwd), new SessionFiles(home)))
    expect(got.signals).toContainEqual({ kind: 'session_id', value: 's1' })
    expect(items(got.chat)).toMatchObject([
      { type: 'user_message', text: 'show the folder' }, { type: 'thinking' }, { type: 'agent_text' }, { type: 'tool_call', input: 'pwd', status: 'ok' }
    ])
  })

  it('finds sessions of the older layout by their id', async () => {
    const home = folder('droid')
    const file = write(path.join(home, 'projects/p/s9.jsonl'), ['{}'])
    const droid = new SessionFiles(home)
    expect([await droid.byId('s9'), await droid.byId('nope')]).toEqual([file, null])
    expect(await droid.about(file)).toEqual({ session: 's9', folder: null })
  })
})

describe('Qoder', () => {
  it('writes records like Claude for the run in their folder', async () => {
    const root = folder('qoder')
    const cwd = folder()
    const file = write(path.join(root, 'C--work/s1.jsonl'), lines(
      { type: 'workspace-directories', directories: [cwd] },
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'hello' } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'Hi.' }] } }
    ))
    const got = await readAll(new TranscriptReader(context(cwd), new Projects(root)))
    expect(got.signals).toContainEqual({ kind: 'session_id', value: 's1' })
    expect(items(got.chat)).toEqual([{ type: 'user_message', text: 'hello' }, { type: 'agent_text', text: 'Hi.' }])
    expect(await new Projects(root).byId('s1')).toBe(file)
  })

  it('names the folder in a record or in a list', () => {
    expect(folderIn(json({ type: 'user', cwd: '/w' }))).toBe('/w')
    expect(folderIn(json({ type: 'workspace-directories', directories: ['/a', '/b'] }))).toBe('/a')
    expect(folderIn(json({ type: 'runtime-config' }))).toBeNull()
  })
})

describe('OpenCode', () => {
  // An export as OpenCode 2.4 writes one (shortened).
  const exported = (reply = 'Hi! How can I help?'): Json => json({
    info: { id: 'ses_1', title: 'Greeting' },
    messages: [
      { id: 'msg_u1', type: 'user', text: 'Hello there', files: [], agents: [] },
      { id: 'msg_a1', type: 'assistant', agent: 'build', content: [
        { type: 'reasoning', text: '**Greeting back**\n\nA short reply.' }, { type: 'text', text: reply }, { type: 'tool', name: 'read' }
      ] },
      { id: 'msg_i1', type: 'idle', outcome: 'succeeded' }
    ]
  })

  it('an export becomes the chat, and only changes are sent again', () => {
    const conversation = new Conversation()
    const first = conversation.update(exported())
    // Reasoning and a tool are not shown.
    expect(first.ops).toEqual([
      { kind: 'user_seen', key: 'k:msg_u1', text: 'Hello there' },
      { kind: 'upsert', key: 'k:msg_a1:1', item: { type: 'agent_text', text: 'Hi! How can I help?' } }
    ])
    expect(first.signals).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
    expect(conversation.update(exported())).toEqual({ ops: [], signals: [] })
    // A reply that grew is sent again under its key.
    expect(conversation.update(exported('Hi! How can I help you today?')).ops).toMatchObject([{ kind: 'upsert', key: 'k:msg_a1:1' }])
  })

  it('leaves out what was said before it began to read', () => {
    const at = (created: number, id: string, more: object): object => ({ id, time: { created }, ...more })
    const conversation = new Conversation(2000)
    const { ops, signals } = conversation.update(json({ messages: [
      at(1000, 'u1', { type: 'user', text: 'old' }), at(1100, 'a1', { type: 'assistant', content: [{ type: 'text', text: 'old answer' }] }), at(1200, 'i1', { type: 'idle' }),
      at(2100, 'u2', { type: 'user', text: 'new' }), at(2200, 'a2', { type: 'assistant', content: [{ type: 'text', text: 'new answer' }] }), at(2300, 'i2', { type: 'idle' })
    ] }))
    expect(ops).toMatchObject([{ text: 'new' }, { item: { text: 'new answer' } }])
    expect(signals).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
  })

  it('a reply of version 1 is completed', () => {
    const older = (text: string, finish?: string): Json => json({ messages: [
      { info: { id: 'u', role: 'user' }, parts: [{ type: 'text', text: 'hi' }] }, { info: { id: 'a', role: 'assistant', finish }, parts: [{ type: 'text', text }] }
    ] })
    const conversation = new Conversation()
    const chat = new Chat()
    const updates = [conversation.update(older('hel')), conversation.update(older('hello', 'stop'))]
    for (const { ops } of updates) chat.apply(ops)
    expect(items(chat)).toEqual([{ type: 'user_message', text: 'hi' }, { type: 'agent_text', text: 'hello' }])
    expect(updates.flatMap((u) => u.signals)).toEqual([{ kind: 'turn_started' }, { kind: 'turn_ended' }])
  })

  it('the session of a run is the newest in its folder since it started', () => {
    const list = [
      { id: 'ses_old', created: 1_000, directory: '/work/app' }, { id: 'ses_other_dir', created: 9_000, directory: '/work/other' },
      { id: 'ses_new', created: 8_000, directory: '/work/app/' }, { id: 'ses_taken', created: 9_500, directory: '/work/app' }
    ].map(json)
    expect(pickSession(list, '/work/app', 7_000, (id) => id === 'ses_taken')).toBe('ses_new')
    expect(pickSession(list, '/work/app', 20_000, () => false)).toBeNull()
  })

  describe.skipIf(process.platform === 'win32')('CLI', () => {
    /** A stand-in for the CLI that counts its calls, and the folder its data would be in. */
    function fake(cwd: string): { settings: ProviderSettings; calls: () => string[]; database: string; answer: (v: object) => void } {
      const dir = folder('opencode')
      const [log, answers, data] = [path.join(dir, 'calls'), path.join(dir, 'export.json'), path.join(dir, 'data')]
      const sessions = write(path.join(dir, 'sessions.json'), JSON.stringify([{ id: 'ses_1', created: Date.now(), directory: cwd }]))
      const program = write(path.join(dir, 'opencode'), [
        '#!/bin/sh', `[ "$1" = --version ] && echo 2.4.0 && exit`, `echo "$*" >> '${log}'`,
        `case "$*" in *list*) echo "a notice"; cat '${sessions}';; *export*) cat '${answers}';; esac`
      ])
      fs.chmodSync(program, 0o755)
      return {
        settings: { ...ProviderSettings.default('opencode'), command: program, env: new Map([['XDG_DATA_HOME', data]]) },
        calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []),
        database: write(path.join(data, 'opencode/opencode.db'), 'x'),
        answer: (v) => void write(answers, JSON.stringify(v))
      }
    }

    it('is asked only when its data changed', async () => {
      const cwd = folder()
      const cli = fake(cwd)
      cli.answer(exported())
      const got = follow(new OpenCodeReader(cli.settings, context(cwd)))
      await until(() => got.chat.entries().length === 2)
      expect(got.signals[0]).toEqual({ kind: 'session_id', value: 'ses_1' })
      expect(cli.calls()[0]).toContain('list')
      cli.answer(exported('Longer now.'))
      fs.appendFileSync(cli.database, 'y')
      await until(() => items(got.chat).some((item) => item.type === 'agent_text' && item.text === 'Longer now.'))
    })

    it('is asked once more when the run ends', async () => {
      const cwd = folder()
      const cli = fake(cwd)
      cli.answer(exported())
      const reader = new OpenCodeReader(cli.settings, context(cwd, { session: 'ses_1' }))
      const got = follow(reader)
      await until(() => got.chat.entries().length === 2)
      cli.answer(exported('The last words.'))
      await reader.finish()
      expect(items(got.chat)[1]).toEqual({ type: 'agent_text', text: 'The last words.' })
    })
  })
})

describe('sources', () => {
  it('tell which chats show what the agent says', () => {
    expect([ChatSource.of('claude_code'), ChatSource.of('codex'), ChatSource.of('opencode2'), ChatSource.of('aider')]).toEqual([
      'claude_transcript', 'codex_rollout', 'opencode_export', 'terminal'
    ])
    expect((['claude_transcript', 'ollama', 'gemini_session', 'terminal'] as const).map(ChatSource.isStructured)).toEqual([true, true, false, false])
    expect(readerWithSettings(ProviderSettings.default('aider'), context('/w'))).toBeNull()
  })
})
