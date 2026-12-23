import type { IconName } from './icons'

interface Logo {
  /** `mark`: one colour, drawn in the text's; `colour`: its own colours; `picture`: a square picture. */
  kind: 'mark' | 'colour' | 'picture'
  file: string
  color?: string
}
const mark = (file: string, color?: string): Logo => ({ kind: 'mark', file: `${file}.svg`, color })
const colour = (file: string): Logo => ({ kind: 'colour', file: `${file}.svg` })
const picture = (file: string): Logo => ({ kind: 'picture', file: `${file}.png` })

/** Logos by agent id. They belong to their owners (THIRD_PARTY_NOTICES.md). */
export const AGENT_LOGOS: Record<string, Logo> = {
  claude_code: mark('claude', '#d97757'), claude_agent_teams: mark('claude', '#d97757'), codex: mark('codex'), antigravity: colour('antigravity'), copilot: mark('copilot'), cursor: mark('cursor'),
  opencode: mark('opencode'), opencode2: mark('opencode'), grok: mark('grok'), kimi: mark('kimi'), qwen_code: colour('qwen'), kiro: colour('kiro'), goose: mark('goose'), amp: colour('amp'),
  kilocode: mark('kilocode'), cline: mark('cline'), devin: colour('devin'), mistral_vibe: colour('mistral'), qoder: mark('qoder'), qoder_cn: mark('qoder'), zcode: mark('zai'),
  codebuddy: colour('codebuddy'), command_code: mark('commandcode'), pi: mark('pi'), minimax_code: colour('minimax'), muse: colour('meta'), hermes: mark('hermes'), rovo_dev: mark('atlassian'),
  openclaw: colour('openclaw'), trae: colour('trae'), mimo_code: mark('mimo'), ollama: mark('ollama'), aider: picture('aider'), continue: picture('continue'), droid: picture('factory'),
  crush: picture('charm'), auggie: picture('augment'), codebuff: picture('codebuff'), freebuff: picture('codebuff'), prime_agent: picture('primeintellect'), ante: picture('antigma'), autohand: picture('autohand')
}

const files = import.meta.glob<string>('../../../resources/assets/agents/*', { eager: true, query: '?url', import: 'default' })
export const logoUrl = (file: string): string => files[`../../../resources/assets/agents/${file}`] ?? ''

/** A crew's badge is an icon and a colour from these, by number (the numbers are saved: add at the end only). */
export const CREW_ICONS: readonly IconName[] = ['users', 'rocket', 'zap', 'compass', 'flame', 'leaf', 'atom', 'anchor', 'gem', 'mountain', 'telescope', 'puzzle']
export const CREW_COLORS = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899'] as const
