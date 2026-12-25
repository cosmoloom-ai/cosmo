import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import '../util/session'
import { AcpAdapter, acpState } from '../../../src/core/link/acp'
import type { Adapter } from '../../../src/core/link/adapter'
import { ClaudeAdapter, claudeState } from '../../../src/core/link/claude'
import { CodexAdapter, codexState } from '../../../src/core/link/codex'
import { Chat } from '../../../src/core/session/chat'
import type { Json } from '../../../src/core/session/json'
import type { ChatItem, Signal } from '../../../src/core/session/types'

// Real conversations with the agents, recorded line by line, without what is personal in them. In each the user asked for the same: a new
// file (allowed), a command, a second message in the running turn where that is possible, and a long answer that was stopped.
// `claude_helpers`: Claude Code starts a helper of its own and a command that does not end, takes a message meanwhile, goes on by itself when
// the helper is done, and is stopped while a second one works.
// `codex_helpers`: Codex leaves a helper and a command, is told how each ended, and is stopped while the helper works once more. `opencode_helper` and
// `opencode_command`: OpenCode leaves one of them and goes on by itself.

interface Line {
  way: '<' | '>'
  line: Json
}

const recorded = (agent: string): Line[] => (
  fs.readFileSync(path.join(__dirname, 'recordings', `${agent}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Line)
)

interface Heard {
  chat: Chat
  signals: Signal[]
  /** What it was at, each time that changed. */
  at: string[]
  /** What the adapter said by itself: the recording holds what Cosmo said, so nothing. */
  said: string[]
}

/** What an adapter makes of a recording. `again`: before that line the app was restarted, and a new adapter goes on with the saved state. */
function hear(lines: readonly Line[], make: (state: object, put: (text: string) => void) => Adapter, state: object, again = -1): Heard {
  const got: Heard = { chat: new Chat(), signals: [], at: [], said: [] }
  const put = (text: string): void => void got.said.push(text)
  let adapter = make(state, put)
  lines.forEach(({ way, line }, i) => {
    if (i === again) {
      adapter = make(JSON.parse(JSON.stringify(adapter.state)) as object, put)
      adapter.missed()
    }
    if (way === '>') adapter.recall(line)
    else adapter.heard(line)
    got.chat.apply(adapter.out.takeOps())
    got.signals.push(...adapter.out.takeSignals())
    const now = [adapter.inTurn ? 'in a turn' : 'at rest', ...adapter.helpers.map((title) => `helper ${title}`), ...adapter.leftRunning.map(({ title }) => `left ${title}`)].join(', ')
    if (now !== got.at.at(-1)) got.at.push(now)
  })
  return got
}

const AGENTS = {
  claude: { make: (state: object, put: (text: string) => void) => new ClaudeAdapter({ ...claudeState(), ...state }, put), state: claudeState },
  claude_helpers: { make: (state: object, put: (text: string) => void) => new ClaudeAdapter({ ...claudeState(), ...state }, put), state: claudeState },
  codex: { make: (state: object, put: (text: string) => void) => new CodexAdapter({ ...codexState(), ...state }, put), state: codexState },
  agy: { make: (state: object, put: (text: string) => void) => new AcpAdapter({ ...acpState(), ...state }, put), state: acpState },
  codex_helpers: { make: (state: object, put: (text: string) => void) => new CodexAdapter({ ...codexState(), ...state }, put), state: codexState },
  opencode: { make: (state: object, put: (text: string) => void) => new AcpAdapter({ ...acpState(), ...state }, put), state: acpState },
  opencode_helper: { make: (state: object, put: (text: string) => void) => new AcpAdapter({ ...acpState(), ...state }, put), state: acpState },
  opencode_command: { make: (state: object, put: (text: string) => void) => new AcpAdapter({ ...acpState(), ...state }, put), state: acpState }
}
type Agent = keyof typeof AGENTS

const play = (agent: Agent, again?: number): Heard => hear(recorded(agent), AGENTS[agent].make, AGENTS[agent].state(), again)

/** The chat in short: a line for each entry. A gap in a text that never came whole (the turn was stopped) counts as nothing. */
const short = (item: ChatItem): string => {
  const cut = (text: string): string => {
    const line = text.replaceAll(/^… | … |…/g, '').replaceAll('\n', '|')
    return line.length > 60 ? `${line.slice(0, 60)}…` : line
  }
  switch (item.type) {
    case 'tool_call':
      return `tool ${item.name} ${cut(item.input)} → ${item.status}`
    case 'diff':
      return `diff ${item.file} ${item.hunks.flatMap((hunk) => hunk.lines).map((line) => `${line.kind} ${line.text}`).join('|')}`
    case 'user_message':
    case 'agent_text':
    case 'thinking':
    case 'status':
    case 'error':
      return `${item.type} ${cut(item.text)}`
    default:
      return item.type
  }
}
const shown = ({ chat }: Heard): string[] => chat.entries().map(({ item }) => short(item))
const kinds = ({ signals }: Heard): string[] => signals.map(({ kind }) => kind)

describe.each(Object.keys(AGENTS) as Agent[])('%s', (agent) => {
  it('becomes chat', () => {
    const heard = play(agent)
    expect(shown(heard)).toMatchSnapshot('chat')
    expect(kinds(heard)).toMatchSnapshot('signals')
    expect(heard.at).toMatchSnapshot('what it was at')
  })

  it('is the same when the app is restarted at any line', () => {
    const whole = play(agent)
    for (let i = 1; i < recorded(agent).length; i++) {
      const parts = play(agent, i)
      expect(shown(parts), `restarted at line ${i + 1}`).toEqual(shown(whole))
      expect(kinds(parts), `restarted at line ${i + 1}`).toEqual(kinds(whole))
    }
  })
})
