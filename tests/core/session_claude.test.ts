import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, write } from './util/session'
import { context, follow, items, readAll, replay, until } from './util/session_reader'
import { Chat } from '../../src/core/session/chat'
import { ClaudeReader, encodeProject, hookSignal, permissionReply, record, settings, transcriptPathIn, trimPayload } from '../../src/core/session/claude'
import type { Json } from '../../src/core/session/json'

describe('transcript', () => {
  const LINES = [
    '{"type":"user","uuid":"u1","message":{"role":"user","content":"Read the Cosmo task brief at /b.md and follow it."}}',
    '{"type":"assistant","uuid":"a1","message":{"content":[{"type":"thinking","thinking":"Let me look."},{"type":"text","text":"I\'ll **edit** it."}]}}',
    '{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"src/a.rs","old_string":"x\\ny","new_string":"x\\nz"}}]}}',
    '{"type":"user","uuid":"u2","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}}',
    '{"type":"user","uuid":"u3","isMeta":true,"message":{"content":"Caveat"}}',
    '{"type":"assistant","uuid":"s1","isSidechain":true,"message":{"content":[{"type":"text","text":"subagent"}]}}',
    '{"type":"user","uuid":"u4","message":{"content":[{"type":"text","text":"<command-name>/clear</command-name>"}]}}'
  ]

  it('becomes chat, and reading it again changes nothing', () => {
    const chat = new Chat()
    chat.userMessage('Fix the bug')
    chat.expectEcho('Read the Cosmo task brief at /b.md and follow it.')
    const { ops } = replay(record, LINES, chat)
    expect(items(chat).map((item) => item.type)).toEqual(['user_message', 'thinking', 'agent_text', 'tool_call', 'diff'])
    expect(chat.entries().map((e) => e.key)).toEqual([null, 'c:a1:0:th', 'c:a1:1:t', 'tool:t1', 'diff:t1'])
    expect(items(chat)[3]).toMatchObject({ status: 'ok', output: 'ok', input: 'src/a.rs' })
    const { length } = chat.entries()
    const revision = chat.revision()
    chat.apply(ops)
    expect(chat.entries()).toHaveLength(length)
    expect(chat.revision()).toBe(revision)
  })

  it('has todos, the context in use and titles', () => {
    const { chat } = replay(record, [
      '{"type":"assistant","uuid":"a1","message":{"model":"claude-opus-4-5","usage":{"input_tokens":3,"cache_read_input_tokens":40000,"cache_creation_input_tokens":2000,"output_tokens":100},"content":[{"type":"tool_use","id":"t9","name":"TodoWrite","input":{"todos":[{"content":"Read","status":"completed"},{"content":"Fix","status":"in_progress"}]}}]}}',
      '{"type":"ai-title","aiTitle":"Fix the login flow","sessionId":"s"}',
      '{"type":"custom-title","customTitle":"Login","sessionId":"s"}',
      '{"type":"ai-title","aiTitle":"Later agent title","sessionId":"s"}'
    ])
    // The todo list is a plan, not a tool card.
    expect(items(chat)).toMatchObject([{ type: 'plan', steps: [{}, {}] }])
    expect(chat.usage()).toMatchObject({ input: 3, cache_read: 40_000, cache_write: 2000, output: 100 })
    // The user's name stays.
    expect(chat.agentTitle()).toEqual(['Login', true])
  })

  it('shows a prompt that starts with a tag of its own', () => {
    const { chat } = replay(record, [
      '{"type":"user","uuid":"u1","message":{"content":"<div> is not closed, fix it"}}',
      '{"type":"user","uuid":"u2","message":{"content":"[Request interrupted by user]"}}',
      '{"type":"user","uuid":"u3","message":{"content":"<system-reminder>x</system-reminder>"}}'
    ])
    expect(items(chat)).toEqual([{ type: 'user_message', text: '<div> is not closed, fix it' }, { type: 'status', text: 'Interrupted' }])
  })

  it('has what was typed in the middle of a turn, and not what other programs said', () => {
    const typed = (uuid: string, attachment: object): string => JSON.stringify({ type: 'attachment', uuid, attachment: { type: 'queued_command', ...attachment } })
    const { chat } = replay(record, [
      typed('q1', { prompt: 'use tabs' }),
      typed('q2', { prompt: [{ type: 'text', text: 'and' }, { type: 'text', text: 'semicolons' }], origin: { kind: 'human' } }),
      typed('q3', { prompt: 'A task ended', origin: { kind: 'task-notification' } }),
      typed('q4', { prompt: 'hidden', isMeta: true }),
      '{"type":"attachment","uuid":"q5","attachment":{"type":"todo_reminder","prompt":"no"}}'
    ])
    expect(items(chat)).toEqual([{ type: 'user_message', text: 'use tabs' }, { type: 'user_message', text: 'and\nsemicolons' }])
  })

  it('shows what the API answered instead of Claude as an error, once', () => {
    const line = '{"type":"assistant","uuid":"a1","isApiErrorMessage":true,"message":{"model":"<synthetic>","usage":{"input_tokens":0},"content":[{"type":"text","text":"Not logged in \\u00b7 Please run /login"}]}}'
    const { chat } = replay(record, [line])
    expect(items(chat)).toEqual([{ type: 'error', text: 'Not logged in · Please run /login' }])
    expect(chat.usage()).toBeNull()
    const stopped = (more: Record<string, string>) => hookSignal({ hook_event_name: 'StopFailure', ...more } as unknown as Json)
    const failed = stopped({ error: 'authentication_failed', last_assistant_message: 'Not logged in · Please run /login' })
    expect(failed).toEqual({ kind: 'turn_failed', value: 'Not logged in · Please run /login' })
    expect(stopped({ error: 'server_error' })).toEqual({ kind: 'turn_failed', value: 'server_error' })
  })

  it('tells of a turn that the user broke off, which no hook does', () => {
    const { signals } = replay(record, ['{"type":"user","uuid":"u2","message":{"content":"[Request interrupted by user for tool use]"}}'])
    expect(signals).toEqual([{ kind: 'interrupted' }])
  })

  it('is where Claude puts it', () => {
    expect(encodeProject('C:\\Users\\me\\my app')).toBe('C--Users-me-my-app')
    expect(encodeProject('/home/me/x.y/')).toBe('-home-me-x-y')
    expect(encodeProject('/w/\u00e7ay\u{1f600}')).toBe('-w--ay--')
  })
})

describe('hooks', () => {
  it('give the session and permission requests', () => {
    const event = JSON.parse(
      '{"hook_event_name":"PermissionRequest","session_id":"s","tool_name":"Bash","tool_input":{"command":"rm -rf build","description":"Clean"},"cosmo_request":"perm-1","cosmo_held":true}'
    ) as Json
    expect(hookSignal(event)).toEqual({ kind: 'permission_asked', request: 'perm-1', tool: 'Bash', detail: 'Clean\nrm -rf build', held: true })
    const made = settings('C:\\Program Files\\Cosmo\\cosmo.exe', 90, ['/w/.cosmo']) as {
      hooks: Record<string, { hooks: { command: string; timeout: number }[] }[]>
      permissions: { allow: string[] }
    }
    expect(made.hooks.PermissionRequest![0]!.hooks[0]!.timeout).toBe(120)
    expect(made.hooks.Stop![0]!.hooks[0]!.command).toBe('"C:/Program Files/Cosmo/cosmo.exe" hook claude')
    expect(made.permissions.allow).toEqual(['Bash(cosmo:*)', 'mcp__cosmo'])
    // Each hook starts a program: none for what nobody reads.
    expect(Object.keys(made.hooks).filter((event) => hookSignal({ hook_event_name: event, cosmo_request: 'p' } as unknown as Json) === null)).toEqual([])
    expect(permissionReply(true)).toContain('"allow"')
    expect(permissionReply(null)).toBe('{}')
  })

  it('leave out what is huge', () => {
    const trimmed = trimPayload({ tool_name: 'Write', tool_response: 'x'.repeat(1e6), tool_input: { content: 'y'.repeat(1e6) } })
    expect(JSON.stringify(trimmed).length).toBeLessThan(10_000)
    expect(trimPayload({ tool_input: { command: 'ls' } })).toEqual({ tool_input: { command: 'ls' } })
  })
})

describe('reader', () => {
  const line = (v: object): string => `${JSON.stringify(v)}\n`
  const says = (uuid: string, text: string): string => line({ type: 'assistant', uuid, message: { content: [{ type: 'text', text }] } })

  it('follows the hook log and the transcript as they grow', async () => {
    const cwd = folder()
    const home = folder('claude')
    const hooks = write(path.join(cwd, 'hooks.jsonl'), line({ hook_event_name: 'Stop' }))
    const transcript = transcriptPathIn(home, cwd, 's1')
    const reader = new ClaudeReader(context(cwd, { hooks, session: 's1', home }))
    const got = follow(reader)
    fs.appendFileSync(hooks, line({ hook_event_name: 'SessionStart', session_id: 's1', transcript_path: transcript }))
    await until(() => got.signals.length > 0)
    // What an earlier process logged is not told again.
    expect(got.signals).toEqual([{ kind: 'source_path', value: transcript }, { kind: 'ready' }])
    write(transcript, says('a1', 'one'))
    await until(() => got.chat.entries().length === 1)
    fs.appendFileSync(transcript, says('a2', 'two'))
    fs.appendFileSync(hooks, line({ hook_event_name: 'Stop' }))
    await until(() => got.signals.some((s) => s.kind === 'turn_ended'))
    // The turn is over only after all that was said in it.
    expect(items(got.chat)).toEqual([{ type: 'agent_text', text: 'one' }, { type: 'agent_text', text: 'two' }])
    expect(reader.position()).toEqual([transcript, fs.statSync(transcript).size])
  })

  it('goes over to another transcript when Claude does', async () => {
    const cwd = folder()
    const hooks = write(path.join(cwd, 'hooks.jsonl'), '')
    const [first, second] = [write(path.join(cwd, 'a.jsonl'), says('a', 'old')), write(path.join(cwd, 'b.jsonl'), says('b', 'new'))]
    const got = follow(new ClaudeReader(context(cwd, { hooks, session: 'a', source: first })))
    await until(() => got.chat.entries().length === 1)
    fs.appendFileSync(hooks, line({ hook_event_name: 'UserPromptSubmit', session_id: 'b', transcript_path: second }))
    await until(() => got.signals.some((s) => s.kind === 'turn_started'))
    expect(got.chat.entries()).toHaveLength(2)
    expect(got.signals).toEqual([{ kind: 'session_id', value: 'b' }, { kind: 'source_path', value: second }, { kind: 'turn_started' }])
  })

  it('tells of a usage limit while it holds, not of an old one', async () => {
    const cwd = folder()
    const limit = (at: string, words: string): string => line({ type: 'assistant', timestamp: at, message: { content: [{ type: 'text', text: words }] } })
    const resets = Math.floor(Date.now() / 1000) + 3600
    const source = write(path.join(cwd, 't.jsonl'), limit('2025-01-01T00:00:00Z', "You've hit your session limit · resets 3pm (UTC)"))
    fs.appendFileSync(source, limit(new Date().toISOString(), `Claude AI usage limit reached|${resets}`))
    const got = await readAll(new ClaudeReader(context(cwd, { source, session: 't' })))
    expect(got.signals).toEqual([{ kind: 'usage_limit', value: { window: null, resets_at: resets } }])
  })
})
