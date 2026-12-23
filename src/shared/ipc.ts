/** What crosses between the main process and a window. Two shapes only: a call with an answer, and a live value that keeps coming. */

export interface CallError {
  message: string
  /** Set by errors a caller tells apart (`NotTrusted`…), with what they carry. */
  kind: string | null
  data: unknown
}
export type CallResult = { ok: unknown } | { error: CallError }

/** A live value starts with `set` (and may be set again); a stream follows with patches its reader applies. */
export type LiveUpdate<T, P = never> = { set: T } | { patch: P } | { error: CallError }

/**
 * Something a window can follow while it looks at it: opened for a key by the first reader, closed by the last.
 * Nothing is worked out while nobody looks.
 */
export interface Live<K, T, P = never> {
  open(key: K, send: (update: LiveUpdate<T, P>) => void): () => void
}

export interface Feature {
  // biome-ignore lint: the exact signatures are kept by inference, this is only the outer shape.
  call?: Record<string, (...args: any[]) => unknown>
  live?: Record<string, Live<any, any, any>>
}
export type Features = Record<string, Feature>

type Settled<T> = T extends Promise<infer U> ? U : T
/** The calls of a set of features as a window sees them: every answer is a promise. */
export type CallsOf<F> = {
  [Name in keyof F as F[Name] extends { call: object } ? Name : never]: F[Name] extends { call: infer C }
    ? { [Fn in keyof C]: C[Fn] extends (...args: infer A) => infer R ? (...args: A) => Promise<Settled<R>> : never }
    : never
}
/** The name of a live value with the types of its key, value and patches. */
export interface LiveRef<K, T, P = never> {
  readonly name: string
  readonly types?: [K, T, P]
}
export type LivesOf<F> = {
  [Name in keyof F as F[Name] extends { live: object } ? Name : never]: F[Name] extends { live: infer L }
    ? { [V in keyof L]: L[V] extends Live<infer K, infer T, infer P> ? LiveRef<K, T, P> : never }
    : never
}

/** IPC channel names. */
export const CHANNEL = { call: 'cosmo:call', open: 'cosmo:open', close: 'cosmo:close', update: 'cosmo:update', command: 'cosmo:command' } as const

/** Something the main process asks the window to do (a menu item, `cosmo` on the command line, a clicked notification). */
export interface WindowCommand {
  id: string
  payload: unknown
}
