import { currentLocale, textsOf } from '../../../lib/i18n'
import type { Question, Reply, TaskName, Tasks } from './protocol'

interface Waiting {
  resolve: (answer: never) => void
  reject: (error: Error) => void
}

/** A worker with the questions it has not answered. */
class Engine {
  private worker: Worker | null = null
  private readonly waiting = new Map<number, Waiting>()
  private last = 0
  private language = ''

  ask<Name extends TaskName>(task: Name, ask: Tasks[Name]['ask']): Promise<Tasks[Name]['answer']> {
    const worker = (this.worker ??= this.start())
    if (this.language !== currentLocale()) {
      this.language = currentLocale()
      worker.postMessage({ id: 0, task: 'texts', ask: textsOf('dnode.', 'dpart.', 'diagrams.') } satisfies Question)
    }
    return new Promise((resolve, reject) => {
      const id = ++this.last
      this.waiting.set(id, { resolve, reject })
      worker.postMessage({ id, task, ask } satisfies Question)
    })
  }

  private start(): Worker {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const waiting = this.waiting.get(data.id)
      this.waiting.delete(data.id)
      if ('error' in data) waiting?.reject(new Error(data.error))
      else waiting?.resolve(data.answer as never)
    }
    worker.onerror = (event) => {
      // It is gone: whoever waits hears it, and the next question starts another.
      for (const { reject } of this.waiting.values()) reject(new Error(event.message))
      this.waiting.clear()
      this.worker = null
      this.language = ''
    }
    return worker
  }
}

/** The canvas's worker. */
export const engine = new Engine()
/** The small pictures have one of their own, so a gallery of large diagrams does not hold up the canvas. */
export const pictures = new Engine()
