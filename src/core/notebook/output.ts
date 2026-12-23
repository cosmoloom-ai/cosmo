import { decodeEntities } from '../util/entities'
import { isObject, joined, type Json, type JsonObject, lines, sortedKeys } from './document'

/** What the cells of a notebook put out: how it is shown, and how what a kernel sends becomes part of the file. Runs without Node. */

export type Shown =
  | { kind: 'text'; text: string; error: boolean }
  | { kind: 'markdown'; text: string }
  /** A picture as a `data:` address. */
  | { kind: 'image'; src: string }

const IMAGES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** The best form of an output that Cosmo shows; null when it has none. */
export function shown(output: JsonObject): Shown | null {
  const { output_type: type, data } = output
  if (type === 'stream') return { kind: 'text', text: withoutCodes(joined(output.text)), error: output.name === 'stderr' }
  if (type === 'error') {
    const trace = Array.isArray(output.traceback) ? output.traceback.filter((l) => typeof l === 'string').join('\n') : ''
    return { kind: 'text', text: withoutCodes(trace || `${joined(output.ename)}: ${joined(output.evalue)}`), error: true }
  }
  if (!isObject(data)) return null
  const image = IMAGES.find((mime) => mime in data)
  if (image) return { kind: 'image', src: `data:${image};base64,${joined(data[image]).replace(/\s/g, '')}` }
  if ('image/svg+xml' in data) return { kind: 'image', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(joined(data['image/svg+xml']))}` }
  if ('text/markdown' in data) return { kind: 'markdown', text: joined(data['text/markdown']) }
  if ('text/plain' in data) return { kind: 'text', text: withoutCodes(joined(data['text/plain'])), error: false }
  if ('text/html' in data) return { kind: 'text', text: textOfHtml(joined(data['text/html'])), error: false }
  if ('application/json' in data) return { kind: 'text', text: JSON.stringify(data['application/json'], null, 2), error: false }
  return null
}

/** Text without the codes that colour it in a terminal. */
export const withoutCodes = (text: string): string => text.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[^[\]])/g, '')

/** HTML as its text: no page of a notebook runs in Cosmo's window. */
export function textOfHtml(html: string): string {
  const text = html
    .replace(/<(style|script)\b[\s\S]*?(<\/\1\s*>|$)/gi, '')
    .replace(/<t[dh]\b[^>]*>/gi, '\t')
    .replace(/<\/?(?:br|p|div|tr|li|h[1-6]|table)\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z!][^>]*>/gi, '')
  return decodeEntities(text).replaceAll('\u00a0', ' ').split('\n').map((line) => line.trimEnd()).filter((line) => line.trim()).join('\n')
}

/** What a kernel sends while a cell runs. */
export type MessageKind = 'stream' | 'display_data' | 'execute_result' | 'update_display_data' | 'clear_output' | 'error'

/** The outputs of a cell with a message of the kernel added as the format writes it. Text of the same stream goes on where it ended. */
export function withMessage(outputs: readonly JsonObject[], kind: MessageKind, content: JsonObject): readonly JsonObject[] {
  switch (kind) {
    case 'stream': {
      const name = content.name === 'stderr' ? 'stderr' : 'stdout'
      const last = outputs.at(-1)
      const goesOn = last?.output_type === 'stream' && last.name === name
      const text = returned((goesOn ? joined(last.text) : '') + joined(content.text))
      const output = { name, output_type: 'stream', text: lines(text) }
      return goesOn ? outputs.with(-1, output) : [...outputs, output]
    }
    case 'display_data':
    case 'execute_result': {
      const count: JsonObject = kind === 'execute_result' ? { execution_count: content.execution_count ?? null } : {}
      const id = displayId(content)
      const transient: JsonObject = id === null ? {} : { transient: { display_id: id } }
      return [...outputs, { data: bundle(content.data), ...count, metadata: content.metadata ?? {}, output_type: kind, ...transient }]
    }
    case 'update_display_data': {
      const id = displayId(content)
      return outputs.map((output) => (id !== null && displayId(output) === id ? { ...output, data: bundle(content.data), metadata: content.metadata ?? {} } : output))
    }
    case 'error':
      return [...outputs, { ename: content.ename ?? '', evalue: content.evalue ?? '', output_type: 'error', traceback: content.traceback ?? [] }]
    case 'clear_output':
      return []
  }
}

const displayId = ({ transient }: JsonObject): Json => (isObject(transient) ? (transient.display_id ?? null) : null)

/** The outputs as they are saved: which display they were is only known to the kernel that made them. */
export const forFile = (outputs: readonly JsonObject[]): readonly JsonObject[] => outputs.map(({ transient: _, ...output }) => output)

/** A progress bar writes its line again after a carriage return: only the last one is kept. */
const returned = (text: string): string => (text.includes('\r') ? text.replaceAll('\r\n', '\n').replace(/[^\n]*\r(?!$)/gm, '') : text)

/** The forms of an output as a file holds them: texts as lists of lines. */
function bundle(data: Json | undefined): JsonObject {
  if (!isObject(data)) return {}
  const isText = (mime: string): boolean => mime.startsWith('text/') || mime === 'image/svg+xml'
  return sortedKeys(Object.fromEntries(Object.entries(data).map(([mime, value]) => [mime, isText(mime) && typeof value === 'string' ? lines(value) : value])))
}
