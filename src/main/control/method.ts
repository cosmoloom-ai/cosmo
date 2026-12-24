import type { Request } from '../../core/control'
import { invalid } from '../../core/pane_api/errors'
import { optNum, optStr } from '../../core/util/fields'
import type { App } from '../app'
import type { Book } from './book'
import type { Events } from './events'
import type { Records } from './records'
import type { Rooms } from './rooms'

/** What the methods work with. */
export interface Desk {
  app: App
  book: Book
  rooms: Rooms
  records: Records
  events: Events
}

/** The parameters of a call. */
export class Params {
  constructor(private readonly given: Readonly<Record<string, unknown>>) {}

  get(name: string): unknown {
    return this.given[name]
  }

  /** The text of a parameter; null when it is not given, or empty. */
  text(name: string): string | null {
    return optStr(this.given[name])?.trim() ? (this.given[name] as string) : null
  }

  need(name: string): string {
    const text = this.text(name)
    if (text === null) throw invalid(`\`${name}\` is required`)
    return text
  }

  number(name: string): number | null {
    return optNum(this.given[name])
  }

  /** A list of texts; empty when it is not given. */
  texts(name: string): string[] {
    const given = this.given[name]
    return Array.isArray(given) ? given.filter((one): one is string => typeof one === 'string' && one.trim() !== '') : []
  }

  /** A count of lines: whole, 0 or more. */
  count(...names: string[]): number | null {
    const n = names.map((name) => this.number(name)).find((value) => value !== null) ?? null
    return n === null ? null : Math.max(0, Math.floor(n))
  }

  is(name: string): boolean {
    return this.given[name] === true
  }

  /** The parameters as they came, for what reads them itself. */
  get raw(): Readonly<Record<string, unknown>> {
    return this.given
  }
}

export type Method = (params: Params, request: Request, gone: AbortSignal) => unknown
export type Methods = Record<string, Method>
