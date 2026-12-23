import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { VOICE_LANGUAGES, VOICE_MODELS, type VoiceModelId } from '../shared/voice'
import { configDir } from './config/dir'
import * as home from './home'
import { run, RunError } from './process'
import { programDir } from './program_dir'
import { download as fetchFile, type Progress, type WebFile } from './util/download'
import { hasEngine } from './voice/engine'
import type { SpeechJob } from './voice/main'

/** Speech to text on this computer, with whisper.cpp: its models, and the program (`voice/main.ts`) that works with them. */

/** One revision of the published models, so what is downloaded is always what was tried. */
const MODELS_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1'
const FILES: Record<VoiceModelId, [file: string, sha256: string]> = {
  base: ['ggml-base.bin', '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe'],
  small: ['ggml-small.bin', '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b'],
  turbo: ['ggml-large-v3-turbo-q5_0.bin', '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2']
}

/** Large files that can be loaded again: not among the settings, which people back up. */
export const modelsDir = (): string => (process.env.COSMO_CONFIG_DIR ? path.join(configDir(), 'voice') : path.join(dataDir(), 'cosmo', 'voice'))

function dataDir(): string {
  if (process.platform === 'win32') return home.localAppData() ?? path.join(home.dir(), 'AppData', 'Local')
  if (process.platform === 'darwin') return path.join(home.dir(), 'Library', 'Application Support')
  const xdg = home.isRedirected() ? undefined : process.env.XDG_DATA_HOME
  return xdg && path.isAbsolute(xdg) ? xdg : path.join(home.dir(), '.local', 'share')
}

const fileOf = (id: VoiceModelId): string => path.join(modelsDir(), FILES[id][0])
const sizeOf = (id: VoiceModelId): number => VOICE_MODELS.find((model) => model.id === id)!.size

/** A model is there when it is whole: it takes its name only after it was checked. */
export const isInstalled = (id: VoiceModelId): boolean => fs.statSync(fileOf(id), { throwIfNoEntry: false })?.size === sizeOf(id)

export function download(id: VoiceModelId, watch: Progress): Promise<void> {
  const [file, sha256] = FILES[id]
  return keep({ url: `${MODELS_URL}/${file}`, sha256, size: sizeOf(id) }, fileOf(id), watch)
}

/** Loads a file beside its place and moves it there when it is the right one; whatever goes wrong leaves nothing. */
export async function keep(file: WebFile, dest: string, watch: Progress): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const part = `${dest}.part`
  try {
    await fetchFile(file, part, watch)
    fs.renameSync(part, dest)
  } finally {
    fs.rmSync(part, { force: true })
  }
}

export const remove = (id: VoiceModelId): void => fs.rmSync(fileOf(id), { force: true })

export class VoiceError extends Error {
  constructor(readonly kind: 'no_engine' | 'no_model' | 'cancelled' | 'failed', message: string = kind) {
    super(message)
  }
}

/** More threads than this only heat the computer. */
const MOST_THREADS = 8
/** Two minutes of speech on a slow computer with the largest model. */
const LIMIT_MS = 5 * 60_000

/** The program that does the work, next to the app's own. */
const defaultScript = (): string => path.join(programDir(), 'speech.js')

/** The words in a recording: 16-bit samples, mono, `SAMPLE_RATE` a second. Empty when nobody speaks in it. It is written nowhere. */
export async function transcribe(samples: Uint8Array, { model, language, signal }: { model: VoiceModelId; language: string; signal?: AbortSignal }, script = defaultScript()): Promise<string> {
  if (!hasEngine()) throw new VoiceError('no_engine')
  if (!isInstalled(model)) throw new VoiceError('no_model')
  const job: SpeechJob = {
    model: fileOf(model),
    language: VOICE_LANGUAGES.some(([code]) => code === language) ? language : 'auto',
    threads: Math.min(Math.max(Math.floor(os.availableParallelism() / 2), 1), MOST_THREADS)
  }
  try {
    return clean(await run(process.execPath, [script, JSON.stringify(job)], { cwd: os.tmpdir(), env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: null }, input: samples, limit: LIMIT_MS, signal }))
  } catch (e) {
    if (e instanceof RunError) throw new VoiceError(e.kind === 'cancelled' ? 'cancelled' : 'failed', lastLine(e.message))
    throw e
  }
}

/** The module may say a lot before what went wrong. */
const lastLine = (text: string): string => text.trim().split('\n').at(-1)!

/** Without what the model writes for sounds that are no words (`[BLANK_AUDIO]`, `(music)`, `♪`), on one line. */
export const clean = (text: string): string => text.replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/gu, ' ').replace(/\s+/gu, ' ').trim()
