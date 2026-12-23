import { describe, expect, it } from 'vitest'
import { read } from '../util/sandbox'
import { builtInKeys, parseKeys, verify } from '../../../src/core/update/signature'
import { newKey, publicLine, signature } from './fixtures'

const [ours, next, other] = [newKey(), newKey(), newKey()]
const text = '{"schema":3}\n'
const manifest = Buffer.from(text)

describe('the update keys', () => {
  it('are one per line, with notes and comments', () => {
    const file = `\uFEFF# Cosmo's keys\n\n${publicLine(ours.publicKey)} since 2026\r\n  ${publicLine(next.publicKey).toUpperCase()}\n`
    expect(parseKeys(file).map(publicLine)).toEqual([publicLine(ours.publicKey), publicLine(next.publicKey)])
    expect(parseKeys('# none yet\n')).toEqual([])
  })

  it.each(['abc', 'z'.repeat(64), '0'.repeat(64), publicLine(ours.publicKey).slice(2)])('refuse the line %s instead of skipping it', (line) => {
    expect(() => parseKeys(`# keys\n${line}\n`)).toThrow('line 2: not an Ed25519 public key')
  })

  it('built into the app can be read', () => {
    const words = read('resources/update-key.pub').split('\n').filter((line) => line && !line.startsWith('#'))
    expect(builtInKeys()).toHaveLength(words.length)
  })
})

describe('a signature', () => {
  it('by any of the keys will do, also while a key is being replaced', () => {
    const both = `# two keys\n${signature(other.privateKey, text)}${signature(ours.privateKey, text)}`
    expect(() => verify([ours.publicKey], manifest, both)).not.toThrow()
    expect(() => verify([next.publicKey, ours.publicKey], manifest, signature(ours.privateKey, text))).not.toThrow()
  })

  it.each([
    ['of another key', signature(other.privateKey, text), 'not signed'],
    ['of another manifest', signature(ours.privateKey, `${text} `), 'not signed'],
    ['that is empty', '', 'holds no signature'],
    ['that is a web page', '<html>\nnot here\n</html>', 'holds no signature'],
    ['that is cut short', signature(ours.privateKey, text).slice(0, 100), 'holds no signature']
  ])('%s is refused', (_, line, why) => {
    expect(() => verify([ours.publicKey], manifest, line)).toThrow(why)
  })
})
