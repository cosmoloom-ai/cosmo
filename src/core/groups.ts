import path from 'node:path'

/**
 * Group addresses of `cosmo send`. A group reaches the live sessions of the sender's crew (every live session when the
 * sender has none), never the sender itself: `@all`; `@idle`, waiting for their next message; `@claude`, `@codex`…, by
 * agent; `@worktree:<id>`, by the branch, folder name or path they work in.
 */

/** A session as a group address sees it. */
export interface Member {
  id: string
  agent_id: string
  agent_label: string
  live: boolean
  idle: boolean
  cwd: string
  branch: string | null
  crew: string | null
}

export const isGroup = (to: string): boolean => to.startsWith('@') && to.length > 1

/** Whether group `to` reaches `member`, when `sender` of crew `crew` writes to it. */
export function matches(to: string, member: Member, sender: string | null, crew: string | null): boolean {
  if (!member.live || member.id === sender || (crew !== null && member.crew !== crew)) return false
  const target = to.replace(/^@+/, '').toLowerCase()
  if (target === 'all') return true
  if (target === 'idle') return member.idle
  const place = /^worktree:(.*)$/s.exec(target)?.[1]
  if (place !== undefined) return worksIn(member, place)
  // `@claude` is Claude Code (`claude_code`), `@qwen-code` Qwen Code.
  return [member.agent_id, member.agent_label, member.agent_id.split(/[_-]/)[0]!].some((name) => plain(name) === plain(target))
}

function worksIn({ branch, cwd }: Member, place: string): boolean {
  const same = (name: string): boolean => name.toLowerCase() === place
  return (branch !== null && same(branch)) || same(path.basename(cwd)) || comparablePath(cwd) === comparablePath(place)
}

const comparablePath = (p: string): string => p.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
const plain = (name: string): string => name.toLowerCase().replace(/[_\- ]/g, '')
