import { added, hunks } from './diff'
import { filled, firstText, items, text } from './json'
import type { Json } from './json'
import { oneLine } from './types'
import type { DiffHunk, PlanStep, StepStatus } from './types'

/** Agents spell the same arguments in many ways. */
const FILE = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'AbsolutePath', 'notebook_path']
const COMMAND = ['command', 'CommandLine', 'cmd']
const SUBJECT = [...COMMAND, ...FILE, 'DirectoryPath', 'pattern', 'Pattern', 'query', 'Query', 'url', 'Url', 'description', 'prompt']
const OLD = ['old_string', 'oldString', 'old_str', 'TargetContent', 'Target']
const NEW = ['new_string', 'newString', 'new_str', 'ReplacementContent', 'Replacement']
const EDITS = ['edits', 'Edits', 'ReplacementChunks']
const CONTENT = ['content', 'Content', 'CodeContent', 'file_text', 'newContent']

/** A shell command; `bash -lc "<script>"` is its script. */
function commandOf(input: Json): string | null {
  const parts = items(input.command).filter((p) => typeof p === 'string') as unknown as string[]
  if (parts.length === 0) return firstText(input, COMMAND)
  return parts.length === 3 && /^-\w*c/.test(parts[1]!) ? parts[2]! : parts.join(' ')
}

/** What a tool call is about, on one line: its command, file, pattern, address… */
export function summarizeTool(name: string, input: Json | undefined): string {
  return oneLine(subjectOf(name, input), 240)
}

function subjectOf(name: string, input: Json | undefined): string {
  if (typeof input !== 'object' || input === null) return text(input)
  if (name === 'Grep' || name === 'Glob' || name === 'glob' || name === 'search_file_content') return firstText(input, ['pattern']) ?? JSON.stringify(input)
  if (name === 'Task' || name === 'Agent') return firstText(input, ['description', 'prompt']) ?? JSON.stringify(input)
  const subject = commandOf(input) ?? firstText(input, SUBJECT)
  if (subject !== null) return subject
  const [server, tool] = [firstText(input, ['ServerName', 'server']), firstText(input, ['ToolName', 'tool'])]
  return server && tool ? `${server}/${tool}` : JSON.stringify(input)
}

const PATH_ONLY = /^(Read|Write|Edit|MultiEdit|NotebookEdit)$/

/** What a permission question is about, in full: the user decides by it. */
export function permissionDetail(name: string, input: Json | undefined): string {
  if (typeof input !== 'object' || input === null) return text(input)
  const subject = commandOf(input) ?? (PATH_ONLY.test(name) ? firstText(input, FILE) : null) ?? JSON.stringify(input)
  const why = filled(input.description)
  return why && !subject.includes(why) ? `${why}\n${subject}` : subject
}

/** The steps of a plan tool: Claude's `TodoWrite` or Codex's `update_plan`; null for any other tool. */
export function planSteps(tool: string, input: Json | undefined): PlanStep[] | null {
  const [list, key] = tool === 'TodoWrite' ? [input?.todos, 'content'] : tool === 'update_plan' ? [input?.plan, 'step'] : [null, '']
  if (!Array.isArray(list)) return null
  return items(list).flatMap((step) => {
    const words = text(step?.[key]).trim()
    return words ? [{ text: words, status: stepStatus(text(step.status)) }] : []
  })
}

function stepStatus(status: string): StepStatus {
  if (/^in[-_]?progress$/i.test(status)) return 'in_progress'
  return status === 'completed' || status === 'done' ? 'completed' : 'pending'
}

/** The text of a tool's result: a string, a list of text blocks, or an object with an `output`. */
export function resultText(v: Json | undefined): string {
  if (v === undefined || v === null || typeof v === 'string') return text(v)
  if (Array.isArray(v)) return items(v).map((block) => text(block?.text) || text(block)).filter(Boolean).join('\n')
  return typeof v.output === 'string' ? v.output : JSON.stringify(v)
}

/**
 * The file change a tool call makes, read from its arguments: a replacement, a list of them, or the whole file for a tool
 * whose name says that it writes or creates one.
 */
export function toolDiff(name: string, input: Json | undefined): { file: string; hunks: DiffHunk[] } | null {
  const file = firstText(input, FILE)
  if (!input || file === null) return null
  const edits = EDITS.map((key) => input[key]).find(Array.isArray) as Json[] | undefined
  const found = replacement(input) ?? edits?.flatMap((edit) => replacement(edit) ?? []) ?? (/write|create/i.test(name) ? added(firstText(input, CONTENT) ?? '') : [])
  return found.length > 0 ? { file, hunks: found } : null
}

function replacement(v: Json): DiffHunk[] | null {
  const pick = (keys: string[]): string | undefined => keys.map((key) => v?.[key]).find((x) => typeof x === 'string') as string | undefined
  const [before, after] = [pick(OLD), pick(NEW)]
  return before !== undefined && after !== undefined ? hunks(before, after) : null
}

/** Arguments, which some agents write as JSON text. */
export function toolArgs(v: Json | undefined): Json | undefined {
  if (typeof v !== 'string') return v
  try {
    return JSON.parse(v) as Json
  } catch {
    return v
  }
}
