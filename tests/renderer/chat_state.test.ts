import { expect, it } from 'vitest'
import { Chat } from '../../src/core/session'
import { patched } from '../../src/renderer/features/chat/chat_state'

/** The window's copy follows the chat through every kind of change. */
it('has the same entries as the chat, whatever changed', () => {
  const chat = new Chat()
  let [shown, revision] = [patched([], chat.changesSince(0)), chat.revision()]
  const follow = (): void => {
    shown = patched(shown, chat.changesSince(revision))
    revision = chat.revision()
    expect(shown.map(({ seq, item }) => [seq, item])).toEqual(chat.entries().map(({ seq, item }) => [seq, item]))
  }
  chat.userMessage('Go')
  chat.apply([{ kind: 'upsert', key: 'a', item: { type: 'agent_text', text: 'One' } }, { kind: 'upsert', key: 'tool:1', item: { type: 'tool_call', id: '1', name: 'Bash', input: 'ls', output: null, status: 'running' } }])
  follow()
  const first = shown[0]
  chat.apply([{ kind: 'tool_result', id: '1', output: 'x', ok: true }, { kind: 'upsert', key: 'a', item: { type: 'agent_text', text: 'One more' } }])
  follow()
  expect(shown[0]).toBe(first)
  // A long chat loses its oldest entries.
  for (let i = 0; i < 5600; i++) chat.push({ type: 'status', text: String(i) })
  follow()
  expect(shown.length).toBeLessThan(5600)
})
