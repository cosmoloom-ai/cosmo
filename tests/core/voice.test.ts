import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { clean, isInstalled, keep, modelsDir, remove, transcribe } from '../../src/core/voice'
import { heardIn, SAMPLE_RATE, spaced, VOICE_MODELS } from '../../src/shared/voice'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosmo-voice-test-'))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

describe('downloading a model', () => {
  const data = Buffer.from('a model of a few words')
  const sha256 = createHash('sha256').update(data).digest('hex')
  const watch = (signal = new AbortController().signal) => ({ signal, progress: () => {} })
  let server: http.Server
  let url = ''
  let answer: (res: http.ServerResponse) => void = (res) => res.end(data)
  beforeAll(async () => {
    server = http.createServer((_req, res) => answer(res))
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.bin`
  })
  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })
  const dest = path.join(root, 'models', 'model.bin')
  const left = (): string[] => fs.readdirSync(path.dirname(dest))
  afterEach(() => fs.rmSync(dest, { force: true }))

  it('takes its name once it was checked', async () => {
    const parts: number[] = []
    await keep({ url, sha256, size: data.length }, dest, { signal: new AbortController().signal, progress: (part) => parts.push(part) })
    expect(fs.readFileSync(dest)).toEqual(data)
    expect(parts.at(-1)).toBe(1)
    expect(left()).toEqual(['model.bin'])
  })

  it('leaves nothing when it is another file, too short, not there or stopped', async () => {
    await expect(keep({ url, sha256: 'f'.repeat(64), size: data.length }, dest, watch())).rejects.toThrow(/checksum/)
    await expect(keep({ url, sha256, size: data.length + 1 }, dest, watch())).rejects.toThrow(/checksum/)
    answer = (res) => res.writeHead(404).end()
    await expect(keep({ url, sha256, size: data.length }, dest, watch())).rejects.toThrow(/HTTP 404/)
    answer = (res) => void res.write(data.subarray(0, 4))
    const stop = new AbortController()
    const going = keep({ url, sha256, size: data.length }, dest, { signal: stop.signal, progress: () => stop.abort() })
    await expect(going).rejects.toThrow(/abort/i)
    expect(left()).toEqual([])
  })
})

describe('turning speech into text', () => {
  const script = path.join(root, 'speech.cjs')
  /** Stands in for the program: `job` is what it is told, `samples` what it is given. */
  const stand = (body: string): void => fs.writeFileSync(script, `const job = JSON.parse(process.argv[2]); const chunks = []; process.stdin.on('data', (b) => chunks.push(b)).on('end', () => { const samples = Buffer.concat(chunks)\n${body}\n})`)
  const [{ size }] = VOICE_MODELS
  const samples = Uint8Array.from({ length: SAMPLE_RATE * 2 }, (_, i) => i)
  const engine = path.join(root, 'engine.cjs')
  beforeEach(() => {
    fs.writeFileSync(engine, '')
    vi.stubEnv('COSMO_TEST', '1')
    vi.stubEnv('COSMO_TEST_SPEECH', engine)
    fs.mkdirSync(modelsDir(), { recursive: true })
    // A file of the right size that takes no room.
    fs.closeSync(fs.openSync(path.join(modelsDir(), 'ggml-base.bin'), 'w'))
    fs.truncateSync(path.join(modelsDir(), 'ggml-base.bin'), size)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('hands the recording to the program without writing it anywhere', async () => {
    stand(`console.log('  Fix the login page. [BLANK_AUDIO]', job.language, job.model.endsWith('ggml-base.bin'), job.threads > 0, samples.length, samples[300])`)
    expect(await transcribe(samples, { model: 'base', language: 'tr' }, script)).toBe(`Fix the login page. tr true true ${samples.length} ${300 % 256}`)
  })

  it('never passes on a language it does not know', async () => {
    stand('console.log(job.language)')
    expect(await transcribe(samples, { model: 'base', language: '--help' }, script)).toBe('auto')
  })

  it('says why it could not', async () => {
    const from = (signal?: AbortSignal) => expect(transcribe(samples, { model: 'base', language: 'auto', signal }, script)).rejects
    stand('console.error("loading\\nthe model is damaged"); process.exit(3)')
    await from().toMatchObject({ kind: 'failed', message: 'the model is damaged' })
    stand('setInterval(() => {}, 1000)')
    await from(AbortSignal.timeout(100)).toMatchObject({ kind: 'cancelled' })
    remove('base')
    expect(isInstalled('base')).toBe(false)
    await from().toMatchObject({ kind: 'no_model' })
    vi.stubEnv('COSMO_TEST_SPEECH', path.join(root, 'none.cjs'))
    await from().toMatchObject({ kind: 'no_engine' })
  })

  it('leaves out what is no word', () => {
    expect(clean(' [Music]\n Hello (laughs) there ♪\n')).toBe('Hello there')
  })
})

describe('what was recorded', () => {
  const seconds = (n: number, level: number): Float32Array => new Float32Array(n * SAMPLE_RATE).fill(level)
  it('tells a touched key, a quiet room and a microphone that gives nothing apart', () => {
    expect(heardIn(seconds(0.1, 0.5))).toBe('nothing')
    expect(heardIn(seconds(0.3, 0))).toBe('nothing')
    expect(heardIn(seconds(0.6, 0))).toBe('dead')
    expect(heardIn(seconds(1, 0.00005))).toBe('nothing')
    expect(heardIn(seconds(1, 0.1))).toBe('speech')
  })
})

describe('the words in the text', () => {
  it('get the spaces they need', () => {
    expect(spaced('', 'hello', '')).toBe('hello')
    expect(spaced('Say', 'hello', 'now')).toBe(' hello ')
    expect(spaced('Say ', 'hello', '.')).toBe('hello')
    expect(spaced('(', 'hello', ')')).toBe('hello')
    expect(spaced('One.\n', 'two', '\nthree')).toBe('two')
  })
})
