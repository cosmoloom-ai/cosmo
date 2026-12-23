import { createRequire } from 'node:module'

/** What is used of whisper.cpp's module for Node, which comes built for each system. */
export interface Engine {
  WhisperContext: {
    new (options: { filePath: string; useGpu: boolean }): Context | Promise<Context>
    toggleNativeLog(on: boolean, tell?: (level: string, text: string) => void): void
    releaseAllSync(): void
  }
}
interface Context {
  transcribeData(samples: Uint8Array, options: { language: string; maxThreads: number; suppressNst: boolean }): { promise: Promise<{ result: string }> }
  release(): Promise<void>
}

// Not named `require`: the bundler adds one of its own.
const load = createRequire(import.meta.url)
/** Tests put a stand-in in its place. */
const name = (): string => (process.env.COSMO_TEST && process.env.COSMO_TEST_SPEECH) || `@fugood/node-whisper-${process.platform}-${process.arch}`

export const loadEngine = (): Engine => load(name()) as Engine

/** Is there one for this system? It is not loaded for that. */
export function hasEngine(): boolean {
  try {
    load.resolve(name())
    return true
  } catch {
    return false
  }
}
