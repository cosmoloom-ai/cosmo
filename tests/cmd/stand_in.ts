import { afterEach, beforeEach } from 'vitest'
import { MethodError, Server } from '../../src/core/control'
import type { Place } from './run'

type Answer = unknown | ((params: Record<string, any>) => unknown)

export interface App {
  /** What each method answers; without one it is `{}`. */
  answers: Record<string, Answer>
  /** The calls so far. */
  calls: [method: string, params: unknown][]
  server: Server
}

export const refuse = (code: string, message: string) => (): never => {
  throw new MethodError(code, message)
}

/** A running app with the workspace open, for the commands that talk to one. */
export function useApp(place: Place): App {
  const app = { answers: {}, calls: [] } as unknown as App
  beforeEach(async () => {
    app.answers = {}
    app.calls = []
    app.server = await Server.start(({ method, params }) => {
      app.calls.push([method, params])
      const answer = app.answers[method] ?? {}
      return typeof answer === 'function' ? answer(params as Record<string, unknown>) : answer
    })
    app.server.announce([place.root], place.root)
  })
  afterEach(() => app.server.close())
  return app
}
