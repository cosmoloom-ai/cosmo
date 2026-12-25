import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import type { CellRequest, DatabaseInfo, RowsRequest, TableRows } from '../shared/databases'
import { reader } from './databases/reader'
import type { Question } from './databases/worker'
import { programDir } from './program_dir'

const LONGEST_MS = 20_000

/** The databases in a folder, to look into. In a thread of its own: to search a large one takes its time, and nobody else is to wait for it. */
export const databases = {
  list: (dir: string): Promise<DatabaseInfo[]> => ask('list', dir),
  rows: (dir: string, name: string, request: RowsRequest): Promise<TableRows> => ask('rows', dir, name, request),
  cell: (dir: string, name: string, request: CellRequest): Promise<string | null> => ask('cell', dir, name, request)
}

async function ask<K extends keyof typeof reader>(name: K, ...args: Parameters<(typeof reader)[K]>): Promise<ReturnType<(typeof reader)[K]>> {
  const script = path.join(programDir(), 'databases.js')
  // Not built (a test): here.
  if (!fs.existsSync(script)) return (reader[name] as (...args: unknown[]) => ReturnType<(typeof reader)[K]>)(...args)
  return new Promise((done, failed) => {
    const thread = new Worker(script, { workerData: { name, args } satisfies Question })
    const timer = setTimeout(() => {
      failed(new Error('Reading the database takes too long.'))
      void thread.terminate()
    }, LONGEST_MS)
    thread.once('message', done)
    thread.once('error', failed)
    thread.once('exit', () => {
      clearTimeout(timer)
      failed(new Error('The database was not read.'))
    })
  })
}
