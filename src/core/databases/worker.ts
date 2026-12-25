import { parentPort, workerData } from 'node:worker_threads'
import { reader } from './reader'

/** The program `databases.js`: a thread that answers one question. */

export interface Question {
  name: keyof typeof reader
  args: unknown[]
}

const { name, args } = workerData as Question
parentPort!.postMessage((reader[name] as (...args: unknown[]) => unknown)(...args))
