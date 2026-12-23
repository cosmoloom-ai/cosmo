import type { WebContents } from 'electron'
import { logWarn } from '../../core/store'
import { reason } from '../../core/util/paths'

/** No command is waited for longer: a page can be stuck in a script. */
const LIMIT_MS = 10_000

/** The tools of the browser engine for one page. They are attached when first needed, and again after they were taken away. */
export class Cdp {
  private readonly on = new Map<string, Set<(params: never) => void>>()
  private enabled = new Set<string>()

  constructor(private readonly contents: WebContents) {
    contents.debugger.on('message', (_, method: string, params: unknown) => {
      for (const listener of this.on.get(method) ?? []) (listener as (params: unknown) => void)(params)
    })
    contents.debugger.on('detach', () => (this.enabled = new Set()))
  }

  get attached(): boolean {
    return !this.contents.isDestroyed() && this.contents.debugger.isAttached()
  }

  async send<T = unknown>(method: string, params: object = {}, limit = LIMIT_MS): Promise<T> {
    if (this.contents.isDestroyed()) throw new Error('the page is closed')
    if (!this.contents.debugger.isAttached()) this.contents.debugger.attach('1.3')
    let timer: NodeJS.Timeout
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('the page does not answer')), limit)))
    try {
      return (await Promise.race([this.contents.debugger.sendCommand(method, params), late])) as T
    } finally {
      clearTimeout(timer!)
    }
  }

  /** For what is nice to have: a page that closes meanwhile is no error. */
  try(method: string, params: object = {}): void {
    void this.send(method, params).catch((e: unknown) => this.contents.isDestroyed() || logWarn(`browser: ${method}: ${reason(e)}`))
  }

  /** Turns a part of the tools on, once. */
  async use(...domains: string[]): Promise<void> {
    for (const domain of domains) {
      if (this.enabled.has(domain) && this.attached) continue
      await this.send(`${domain}.enable`)
      this.enabled.add(domain)
    }
  }

  listen<T>(event: string, listener: (params: T) => void): () => void {
    const all = this.on.get(event) ?? new Set()
    this.on.set(event, all.add(listener))
    return () => void all.delete(listener)
  }

  /** Calls a function in the page with an element as `this`. What it returns has to be data. */
  async call<T>(node: number, fn: (this: Element, ...args: never[]) => T, ...args: unknown[]): Promise<Awaited<T>> {
    const { object } = await this.send<{ object: { objectId: string } }>('DOM.resolveNode', { backendNodeId: node })
    const { result, exceptionDetails } = await this.send<Evaluated>('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true
    })
    this.try('Runtime.releaseObject', { objectId: object.objectId })
    if (exceptionDetails) throw new Error(problemOf(exceptionDetails))
    return result.value as Awaited<T>
  }

  /** The element an expression in the page gives; null: none. */
  async node(expression: string): Promise<number | null> {
    const { result, exceptionDetails } = await this.send<{ result: { objectId?: string } } & Pick<Evaluated, 'exceptionDetails'>>('Runtime.evaluate', { expression })
    if (exceptionDetails) throw new Error(problemOf(exceptionDetails))
    if (!result.objectId) return null
    const { node } = await this.send<{ node: { backendNodeId: number } }>('DOM.describeNode', { objectId: result.objectId })
    this.try('Runtime.releaseObject', { objectId: result.objectId })
    return node.backendNodeId
  }

  /** The value of an expression in the page. */
  async evaluate<T>(expression: string, { limit = LIMIT_MS, gesture = false }: { limit?: number; gesture?: boolean } = {}): Promise<T> {
    const { result, exceptionDetails } = await this.send<Evaluated>('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: gesture, replMode: true }, limit)
    if (exceptionDetails) throw new Error(problemOf(exceptionDetails))
    // What is not data (a function, an element) has at least a description.
    return (result.value === undefined && result.description !== undefined ? result.description : result.value) as T
  }
}

interface Evaluated {
  result: { value?: unknown; description?: string }
  exceptionDetails?: Problem
}
interface Problem {
  text: string
  exception?: { description?: string; value?: unknown }
}
const problemOf = ({ text, exception }: Problem): string => (exception?.description ?? (exception?.value === undefined ? text : String(exception.value))).split('\n    at ')[0]!
