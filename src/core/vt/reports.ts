import fs from 'node:fs'
import type { Terminal } from '@xterm/headless'
import * as termSettings from '../term_settings'
import type { Emitter } from '../util/emitter'
import type { CommandMark, ProgramState, TerminalNotification, VtEvents } from './events'

/** The largest clipboard text a program may set. */
const CLIPBOARD_LIMIT = 1 << 20
/** The longest folder taken from a report (Linux' PATH_MAX and its encoding). */
const FOLDER_LIMIT = 4096
/** Notifications sent in parts that are kept at once. */
const PARTIAL_LIMIT = 16

const STATES: readonly string[] = ['idle', 'working', 'done', 'blocked', 'error'] satisfies ProgramState[]
const PHASES: Record<string, CommandMark['phase']> = { A: 'prompt', B: 'input', C: 'running', D: 'done' }

const isBase64 = (text: string): boolean => /^[A-Za-z0-9+/]*={0,2}$/.test(text)
const decode = (text: string): string => Buffer.from(text, 'base64').toString('utf8')

/** The folder a report names, as `file://host/path` (its characters encoded) or as a path; null when there is none here. */
function folderOf(report: string): string | null {
  const text = report.trim()
  try {
    const url = /^file:\/\/[^/]*(\/.*)$/s.exec(text)
    const folder = url ? decodeURIComponent(url[1]!).replace(process.platform === 'win32' ? /^\/(?=[a-z]:)/i : '', '') : text
    return folder && fs.statSync(folder).isDirectory() ? folder : null
  } catch {
    return null
  }
}

/** What programs tell the terminal about themselves with OSC sequences. */
export class Reports {
  status: ProgramState | null = null
  /** The last progress report (OSC 9;4), empty while there is none. */
  progress = ''
  /** The folder as the shell reported it. */
  private folder = ''
  private readonly partial = new Map<string, TerminalNotification>()

  constructor(
    terminal: Terminal,
    private readonly events: Emitter<VtEvents>
  ) {
    const on = (id: number, handle: (data: string) => void): void => {
      terminal.parser.registerOscHandler(id, (data) => {
        handle(data)
        return true
      })
    }
    on(7, (data) => this.setFolder(data))
    on(9, (data) => this.nine(data))
    on(52, (data) => this.clipboard(data))
    on(99, (data) => this.kittyNotification(data))
    on(133, (data) => this.mark(data))
    on(777, (data) => {
      const [what, title = '', ...body] = data.split(';')
      if (what === 'notify') this.notify({ title, body: body.join(';') })
    })
    on(7501, (data) => this.programStatus(data))
    terminal.parser.registerOscHandler(1337, (data) => {
      const folder = /^CurrentDir=(.*)$/s.exec(data)?.[1]
      if (folder !== undefined) this.setFolder(folder)
      return folder !== undefined
    })
    terminal.parser.registerEscHandler({ final: 'c' }, () => {
      this.setStatus(null)
      return false
    })
  }

  /** The folder the shell reported last, when it is one on this computer. */
  pwd(): string | null {
    return folderOf(this.folder)
  }

  /** The reports that bring a fresh terminal here. */
  restore(): string {
    return (
      (this.folder ? `\x1b]7;${this.folder}\x1b\\` : '') +
      (this.progress ? `\x1b]9;${this.progress}\x1b\\` : '') +
      (this.status ? `\x1b]7501;state=${this.status}\x1b\\` : '')
    )
  }

  private setFolder(raw: string): void {
    // Shells send it with every prompt.
    if (raw.length > FOLDER_LIMIT || raw === this.folder) return
    this.folder = raw
    const folder = this.pwd()
    if (folder !== null) this.events.emit('cwd', folder)
  }

  /** OSC 9: a notification, or one of ConEmu's numbered commands. */
  private nine(data: string): void {
    const [command, ...rest] = data.split(';')
    if (command === '9') return this.setFolder(rest.join(';').replace(/^"(.*)"$/, '$1'))
    if (command === '4') {
      // Without a state there is no progress to speak of; `4;0` says that it is over.
      const progress = rest[0] ? data : ''
      if (progress === this.progress) return
      this.progress = progress
      return this.events.emit('progress', progress)
    }
    if (!/^([1-9]|1[0-2])$/.test(command!)) this.notify({ title: '', body: data })
  }

  private notify(notification: TerminalNotification): void {
    if (notification.title || notification.body) this.events.emit('notification', notification)
  }

  /** OSC 99: `key=value` pairs, then a part of the title or the body; `d=0`: more parts follow. */
  private kittyNotification(data: string): void {
    const at = data.indexOf(';')
    const meta = new Map(data.slice(0, Math.max(at, 0)).split(':').map((pair) => [pair.slice(0, 1), pair.slice(2)]))
    const part = meta.get('p') || 'title'
    if (at < 0 || (part !== 'title' && part !== 'body')) return
    const id = meta.get('i') ?? ''
    const note = this.partial.get(id) ?? { title: '', body: '' }
    const text = data.slice(at + 1)
    note[part] += meta.get('e') === '1' ? decode(text) : text
    this.partial.delete(id)
    if (meta.get('d') !== '0') return this.notify(note)
    this.partial.set(id, note)
    if (this.partial.size > PARTIAL_LIMIT) this.partial.delete(this.partial.keys().next().value!)
  }

  private mark(data: string): void {
    const [letter, first = ''] = data.split(';')
    const phase = PHASES[letter!]
    if (phase) this.events.emit('command', { phase, exit_code: phase === 'done' && /^-?\d+$/.test(first) ? Number(first) : null })
  }

  /** Programs set the clipboard when the user allows that; they never read the user's (a query gets no answer). */
  private clipboard(data: string): void {
    const at = data.indexOf(';')
    const content = data.slice(at + 1)
    if (at < 0 || !termSettings.get().clipboard_write || content.length > CLIPBOARD_LIMIT * 1.4 || !isBase64(content)) return
    const targets = data.slice(0, at)
    const target = targets === '' || targets.includes('c') ? 'clipboard' : 'primary'
    if (target === 'primary' && (process.platform !== 'linux' || !/[ps]/.test(targets))) return
    const text = decode(content)
    if (Buffer.byteLength(text) <= CLIPBOARD_LIMIT) this.events.emit('clipboard', { target, text })
  }

  /** Only the root record speaks for the program: one with an id is about something it runs. */
  private programStatus(data: string): void {
    if (data === '?') {
      return this.events.emit('reply', `\x1b]7501;?:states=${STATES.join(',')}:kinds=permission,question,auth\x1b\\`)
    }
    const fields = new Map(data.split(':').map((pair) => pair.split('=', 2) as [string, string | undefined]))
    if (fields.get('id')) return
    const state = fields.get('state') ?? ''
    if (STATES.includes(state)) this.setStatus(state as ProgramState)
    else if (state === 'clear') this.setStatus(null)
  }

  private setStatus(status: ProgramState | null): void {
    if (status === this.status) return
    this.status = status
    this.events.emit('status', status)
  }
}
