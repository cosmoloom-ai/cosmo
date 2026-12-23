import type { Json } from '../session/json'
import { Adapter } from './adapter'

/** The id of a request: agents number theirs, or name them. */
export type RpcId = number | string

export interface RpcState {
  /** The number of the last request of Cosmo's. */
  calls: number
  /** What Cosmo asked and the agent has not answered. */
  open: { id: number; method: string }[]
}

export const rpcState = (): RpcState => ({ calls: 0, open: [] })

export interface RpcError {
  code: number
  message: string
  data: Json | undefined
}

/** An agent that talks JSON-RPC, a message a line: requests that are answered and notices that are not, from both sides. */
export abstract class RpcAdapter<State extends RpcState> extends Adapter<State> {
  /** What every message has besides. */
  protected abstract readonly envelope: object

  protected call(method: string, params: object): void {
    this.say({ ...this.envelope, id: this.state.calls + 1, method, params })
  }

  protected notify(method: string, params: object): void {
    this.say({ ...this.envelope, method, params })
  }

  protected respond(id: RpcId, result: object): void {
    this.say({ ...this.envelope, id, result })
  }

  /** Whether an answer to `method` is still to come. */
  protected awaits(method: string): boolean {
    return this.state.open.some((call) => call.method === method)
  }

  heard(message: Json): void {
    const { id, method, params } = message
    if (typeof method === 'string') {
      if (id === undefined) return this.notice(method, params ?? {})
      if (!this.asked(id as unknown as RpcId, method, params ?? {})) this.refuse(id as unknown as RpcId, method)
      return
    }
    const call = this.state.open.find((one) => one.id === (id as unknown))
    if (!call) return
    this.state.open = this.state.open.filter((one) => one !== call)
    if (message.error) this.failed(call.method, errorOf(message.error))
    else this.answered(call.method, message.result ?? {})
  }

  protected said({ id, method, params, result }: Json): void {
    if (typeof method !== 'string') {
      if (id !== undefined) this.responded(id as unknown as RpcId, result ?? {})
      return
    }
    if (typeof id === 'number') {
      this.state.calls = id
      this.state.open = [...this.state.open, { id, method }]
    }
    this.asking(method, params ?? {})
  }

  /** The agent asks something; false: that is nothing Cosmo knows. */
  protected abstract asked(id: RpcId, method: string, params: Json): boolean
  protected abstract notice(method: string, params: Json): void
  /** The agent answered a request of Cosmo's. */
  protected abstract answered(method: string, result: Json): void
  protected abstract failed(method: string, error: RpcError): void
  /** Cosmo asked `method`, or told it. */
  protected abstract asking(method: string, params: Json): void
  /** Cosmo answered a request of the agent's. */
  protected abstract responded(id: RpcId, result: Json): void

  private refuse(id: RpcId, method: string): void {
    this.say({ ...this.envelope, id, error: { code: -32601, message: `Cosmo does not know ${method}` } })
  }
}

function errorOf(error: Json): RpcError {
  const { code, message, data } = error as unknown as { code?: number; message?: string; data?: Json }
  return { code: code ?? 0, message: message ?? '', data }
}
