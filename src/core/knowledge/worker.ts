import { parentPort } from 'node:worker_threads'
import { reason } from '../util/paths'
import { type Requests, Service } from './service'

/** The program `knowledge.js`: a thread that reads the code of the open projects, so that neither the window nor the app's main thread waits for it. */

export interface Call {
  id: number
  name: keyof Requests
  args: unknown[]
}
export type Reply = { id: number; result: unknown } | { id: number; error: string }

const service = new Service()

parentPort?.on('message', ({ id, name, args }: Call) => {
  const ask = service[name] as (...args: unknown[]) => Promise<unknown>
  ask.apply(service, args).then(
    (result) => parentPort!.postMessage({ id, result } satisfies Reply),
    (e: unknown) => parentPort!.postMessage({ id, error: reason(e) } satisfies Reply)
  )
})
