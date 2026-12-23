import { str, type Fields } from './util/fields'
import { reason } from './util/paths'

/** A call to the app. */
export interface Request {
  id: string
  method: string
  params: unknown
  /** The folder the caller works in, so "this workspace" means the caller's. */
  workspace: string | null
}

/** Why a call failed: a short code (`not_found`, `invalid_params`, …) and a sentence for people. */
export interface ErrorBody {
  code: string
  message: string
}

/** The app's answer to one request. */
export interface Response {
  id: string
  result?: unknown
  error?: ErrorBody
}

/** Answers one request: returns (or resolves to) the result, throws a `MethodError`. `gone` aborts when the client left. */
export type Handler = (request: Request, gone: AbortSignal) => unknown

/** The error a method answers with. */
export class MethodError extends Error implements ErrorBody {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

/** `raw` as an object; anything else reads as an empty one. */
export const record = (raw: unknown): Fields => (typeof raw === 'object' && raw !== null ? (raw as Fields) : {})

export const Response = {
  ok: (id: string, result: unknown): Response => ({ id, result }),
  err: (id: string, code: string, message: string): Response => ({ id, error: { code, message } }),
  /** The answer that comes out of `work`. */
  async of(id: string, work: () => unknown): Promise<Response> {
    try {
      return Response.ok(id, (await work()) ?? null)
    } catch (error) {
      const code = error instanceof MethodError ? error.code : 'failed'
      return Response.err(id, code, reason(error))
    }
  },
  from(raw: unknown): Response {
    const { id, result, error } = record(raw)
    if (error === undefined || error === null) return { id: str(id, ''), result: result ?? null }
    return { id: str(id, ''), error: { code: str(record(error).code, ''), message: str(record(error).message, '') } }
  }
}
