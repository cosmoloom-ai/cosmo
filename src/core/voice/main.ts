import { buffer } from 'node:stream/consumers'
import { reason } from '../util/paths'
import { loadEngine } from './engine'

/** What one run of this program does; `language` may be `auto`. */
export interface SpeechJob {
  model: string
  language: string
  threads: number
}

/**
 * Turns speech into text: the samples come on stdin, the words go to stdout. A program of its own, so that a model of several hundred
 * megabytes takes memory only while something is being worked out, stopping it is ending it, and a crash in it is not Cosmo's.
 */
async function main({ model, language, threads }: SpeechJob): Promise<string> {
  const samples = await buffer(process.stdin)
  const { WhisperContext } = loadEngine()
  // What is still loaded when the program ends makes some graphics drivers crash.
  process.once('exit', () => WhisperContext.releaseAllSync())
  WhisperContext.toggleNativeLog(true, () => {})
  const context = await new WhisperContext({ filePath: model, useGpu: true })
  return (await context.transcribeData(samples, { language, maxThreads: threads, suppressNst: true }).promise).result
}

main(JSON.parse(process.argv[2]!) as SpeechJob).then(
  (words) => process.stdout.write(words, () => process.exit(0)),
  (e: unknown) => process.stderr.write(reason(e), () => process.exit(1))
)
