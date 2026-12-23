import fsp from 'node:fs/promises'
import path from 'node:path'
import { mapLimit } from '../util/async'
import type { AgentKind } from '../providers'
import { configDir } from './claude'
import { rollouts, sessionsDir } from './codex'

/** The agents whose old conversations Cosmo lists, searches and counts. */
export type HistoryAgent = 'claude' | 'codex'

export const HistoryAgent = {
  kind: (agent: HistoryAgent): AgentKind => (agent === 'claude' ? 'claude_code' : 'codex'),

  id: (agent: HistoryAgent): string => agent,

  parse(name: string): HistoryAgent | null {
    const id = name.toLowerCase()
    return id === 'codex' ? 'codex' : /^claude(?:[_-]code)?$/.test(id) ? 'claude' : null
  }
}

/** Where the agents keep their conversations. */
export interface Roots {
  claude_projects: string
  codex_sessions: string
}

export const Roots = {
  user: (): Roots => ({ claude_projects: path.join(configDir(), 'projects'), codex_sessions: sessionsDir() })
}

/** A conversation's file. */
export interface SessionFile {
  path: string
  agent: HistoryAgent
  inode: number
  size: number
  /** Unix milliseconds. */
  modified: number
}

/** Every conversation written at `since` (Unix seconds) or later, the last written first. */
export async function sessionFiles(roots: Roots, since: number): Promise<SessionFile[]> {
  const codex: string[] = []
  for await (const file of rollouts(roots.codex_sessions)) codex.push(file)
  const files = await Promise.all([written(await claudeTranscripts(roots.claude_projects), 'claude', since), written(codex, 'codex', since)])
  return files.flat().sort((a, b) => b.modified - a.modified)
}

/** `projects/<project>/<session>.jsonl`. A folder's own time says nothing: it does not move when a file in it grows. */
async function claudeTranscripts(projects: string): Promise<string[]> {
  const folders = await entries(projects)
  return (await mapLimit(folders, 16, (folder) => transcriptsIn(path.join(projects, folder)))).flat()
}

async function transcriptsIn(dir: string): Promise<string[]> {
  return (await entries(dir)).filter((name) => name.endsWith('.jsonl')).map((name) => path.join(dir, name))
}

const entries = (dir: string): Promise<string[]> => fsp.readdir(dir).catch(() => [])

/** The transcripts of a Claude session's subagents (their requests are billed like any other). */
export async function subagentFiles(session: SessionFile, since: number): Promise<SessionFile[]> {
  return written(await transcriptsIn(subagentsDir(session.path)), 'claude', since)
}

export const subagentsDir = (transcript: string): string => path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')

/** The files among `paths` written at `since` or later. */
export async function written(paths: string[], agent: HistoryAgent, since: number): Promise<SessionFile[]> {
  const files = await mapLimit(paths, 32, async (file): Promise<SessionFile[]> => {
    const stat = await fsp.stat(file).catch(() => null)
    return stat?.isFile() && stat.mtimeMs >= since * 1000 ? [{ path: file, agent, inode: stat.ino, size: stat.size, modified: stat.mtimeMs }] : []
  })
  return files.flat()
}
