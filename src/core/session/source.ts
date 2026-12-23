import path from 'node:path'
import type { ProviderSettings } from '../config'
import type { AgentKind } from '../providers'
import { antigravityReader } from './antigravity'
import { ClaudeReader } from './claude'
import { codexReader } from './codex'
import { copilotReader } from './copilot'
import { droidReader } from './droid'
import { kimiReader } from './kimi'
import { ollamaReader } from './ollama_journal'
import { OpenCodeReader } from './opencode'
import { qoderReader } from './qoder'
import { qwenReader } from './qwen'
import type { ReaderContext, SourceReader } from './reader'

/**
 * Where a session's chat comes from. `gemini_session`: sessions of Gemini CLI, which Cosmo offers no more; `terminal`: no
 * record of the conversation, so the chat has only prompts, messages and status.
 */
export type ChatSource =
  | 'claude_transcript' | 'codex_rollout' | 'ollama' | 'gemini_session' | 'antigravity_transcript' | 'copilot_events' | 'qwen_chat' | 'kimi_wire'
  | 'droid_session' | 'qoder_transcript' | 'opencode_export' | 'terminal'

interface Recorded {
  source: ChatSource
  reader: (ctx: ReaderContext, settings: ProviderSettings) => SourceReader | null
  /** The variable that moves the agent's own folder. */
  home?: string
}

const OPENCODE: Recorded = { source: 'opencode_export', reader: (ctx, settings) => new OpenCodeReader(settings, ctx) }

/** The agents whose record of a conversation Cosmo reads. */
const RECORDED: Partial<Record<AgentKind, Recorded>> = {
  claude_code: { source: 'claude_transcript', reader: (ctx) => new ClaudeReader(ctx) },
  codex: { source: 'codex_rollout', reader: codexReader, home: 'CODEX_HOME' },
  ollama: { source: 'ollama', reader: ollamaReader },
  antigravity: { source: 'antigravity_transcript', reader: antigravityReader },
  copilot: { source: 'copilot_events', reader: copilotReader, home: 'COPILOT_HOME' },
  qwen_code: { source: 'qwen_chat', reader: qwenReader },
  kimi: { source: 'kimi_wire', reader: kimiReader, home: 'KIMI_CODE_HOME' },
  droid: { source: 'droid_session', reader: droidReader },
  qoder: { source: 'qoder_transcript', reader: qoderReader },
  opencode: OPENCODE,
  opencode2: OPENCODE
}

export const ChatSource = {
  of: (kind: AgentKind): ChatSource => RECORDED[kind]?.source ?? 'terminal',

  /** Whether the chat shows the agent's replies and tool calls. */
  isStructured: (source: ChatSource): boolean => source !== 'terminal' && source !== 'gemini_session'
}

/** The reader of a run's record, going on where an earlier process of the session left off; null when there is no record. */
export function readerWithSettings(settings: ProviderSettings, ctx: ReaderContext): SourceReader | null {
  const recorded = RECORDED[settings.kind]
  // The user's own variables for the agent may move its folder.
  const moved = recorded?.home && settings.env.get(recorded.home)
  return recorded?.reader(moved ? { ...ctx, home: path.resolve(ctx.cwd, moved) } : ctx, settings) ?? null
}
