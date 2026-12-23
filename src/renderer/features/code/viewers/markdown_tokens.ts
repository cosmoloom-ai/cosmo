import { lexer, type Token, type Tokens } from 'marked'
import { useEffect, useState } from 'react'
import type { MarkdownReply } from './markdown_worker'

/** Texts longer than this are read in a worker. */
const SHORT = 60_000
/** So many blocks are drawn at once, the next ones when the browser has time. */
const AT_ONCE = 120

/** The front matter of a text and what comes after it. */
export function split(text: string): { matter: string | null; body: string } {
  const [whole, , matter] = /^(---|\+\+\+)[ \t]*\n([^]*?)\n?\1[ \t]*(?:\n|$)/.exec(text) ?? []
  return whole === undefined ? { matter: null, body: text } : { matter: matter!, body: text.slice(whole.length) }
}

/** The blocks of a Markdown text; undefined until the first are read. */
export function useTokens(body: string): readonly Token[] | undefined {
  const [tokens, setTokens] = useState<readonly Token[] | undefined>(() => (body.length <= SHORT ? lexer(body, { gfm: true }) : undefined))
  useEffect(() => {
    if (body.length <= SHORT) return setTokens(lexer(body, { gfm: true }))
    const worker = new Worker(new URL('./markdown_worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<MarkdownReply>) => {
      setTokens(data.tokens)
      worker.terminate()
    }
    worker.postMessage({ id: 0, text: body })
    return () => worker.terminate()
  }, [body])
  return tokens
}

/** The first blocks at once and the others little by little, so a long text is there at once and never holds up the window. */
export function useGrowing(tokens: readonly Token[] | undefined): Token[] | undefined {
  const [count, setCount] = useState(AT_ONCE)
  const all = tokens?.length ?? 0
  useEffect(() => {
    if (count >= all) return
    const next = requestIdleCallback(() => setCount((n) => n + AT_ONCE), { timeout: 200 })
    return () => cancelIdleCallback(next)
  }, [count, all])
  return tokens?.slice(0, count)
}

export interface Heading {
  depth: number
  text: string
  /** Its address in the text (`#install`), as GitHub makes it. */
  slug: string
}

const plainOf = (tokens: Token[] | undefined, raw: string): string => tokens?.map((token) => ('tokens' in token && token.tokens ? plainOf(token.tokens, token.raw) : 'text' in token ? String(token.text) : token.raw)).join('') ?? raw

/** The headings of the text itself (not those in quotes and lists), in order. */
export function headingsOf(tokens: readonly Token[]): Heading[] {
  const seen = new Map<string, number>()
  return tokens.filter(({ type }) => type === 'heading').map((token) => {
    const text = plainOf((token as Tokens.Heading).tokens, token.raw).replace(/<[^>]+>/g, '').trim()
    const base = text.toLocaleLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
    const times = seen.get(base) ?? 0
    seen.set(base, times + 1)
    return { depth: (token as Tokens.Heading).depth, text, slug: times ? `${base}-${times}` : base }
  })
}
