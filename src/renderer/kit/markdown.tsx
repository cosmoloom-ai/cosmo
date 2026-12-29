import { lexer, type Token, type Tokens } from 'marked'
import { createContext, Fragment, memo, type MouseEvent, type ReactNode, use, useEffect, useMemo, useState } from 'react'
import emojiTable from '../../../resources/data/emoji_shortcodes.tsv?raw'
import { highlight, highlighted, languageNamed, type Line } from '../lib/highlight'
import { t } from '../lib/i18n'
import { endsInWindowsPath } from '../lib/paths'
import { IconButton } from './button'
import { cx } from './cx'
import { htmlElements, isHtml } from './html'
import styles from './markdown.module.css'

/** What a text's links and pictures lead to; a view gives its own. */
export interface MarkdownHost {
  /** Opens a link (a page, a file `src/a.ts:12`). */
  open: (href: string) => void
  /** Where a picture is read from; `null` shows its text instead. */
  image?: (src: string) => string | null
  /** Draws a fenced block of its own kind (`mermaid`); `null` leaves it as code. */
  block?: (language: string, code: string) => ReactNode | null
}
export const MarkdownHostContext = createContext<MarkdownHost>({ open: () => {} })

let emoji: Map<string, string> | null = null
const withEmoji = (text: string): string => {
  if (!text.includes(':')) return text
  emoji ??= new Map(emojiTable.split('\n').map((row) => row.split('\t') as [string, string]))
  return text.replace(/:([a-z0-9_+-]+):/g, (whole, name: string) => emoji!.get(name) ?? whole)
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" }
/** marked writes some characters as HTML entities; React needs them as they are. */
const plain = (text: string): string => withEmoji(text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity]!))

export function CodeBlock({ code, language }: { code: string; language: string }) {
  const [lines, setLines] = useState<readonly Line[] | undefined>(() => highlighted(code, language))
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let current = true
    void highlight(code, language ? languageNamed(language) : null, language).then((next) => current && setLines(next))
    return () => {
      current = false
    }
  }, [code, language])
  const copy = async (): Promise<void> => {
    await navigator.clipboard.writeText(code)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }
  return (
    <div className={styles.code}>
      <header>{language || 'text'}<IconButton icon={copied ? 'check' : 'copy'} size={22} iconSize={12} tip={t(copied ? 'chat.copied' : 'chat.copy')} onClick={copy} /></header>
      <pre><code>{lines ? lines.map((line, i) => <Fragment key={i}>{i > 0 && '\n'}{line.map((span, j) => (span.className ? <span key={j} className={span.className}>{span.text}</span> : span.text))}</Fragment>) : code}</code></pre>
    </div>
  )
}

/** HTML in Markdown: what only shows text and pictures is drawn, anything else falls away. */
function Html({ source }: { source: string }) {
  const host = use(MarkdownHostContext)
  return useMemo(() => htmlElements(source, host), [source, host])
}

const inline = (tokens: Token[] | undefined): ReactNode => tokens?.map((token, i) => (isPartOfPath(token, tokens, i) ? token.raw : <Inline key={i} token={token} />))
/** Markdown takes the `\` before a sign away: `C:\Users\ada\.claude` would be shown as another folder. */
const isPartOfPath = ({ type, raw }: Token, all: readonly Token[], at: number): boolean =>
  type === 'escape' && raw !== '\\\\' && endsInWindowsPath(all.slice(0, at).map((token) => token.raw).join(''))

function Inline({ token }: { token: Token }): ReactNode {
  const host = use(MarkdownHostContext)
  switch (token.type) {
    case 'text': case 'escape': {
      const { tokens, text } = token as Tokens.Text
      return tokens ? inline(tokens) : plain(text)
    }
    case 'strong': return <strong>{inline(token.tokens)}</strong>
    case 'em': return <em>{inline(token.tokens)}</em>
    case 'del': return <del>{inline(token.tokens)}</del>
    case 'codespan': return <code>{(token as Tokens.Codespan).text}</code>
    case 'br': return <br />
    case 'checkbox': return null
    case 'link': {
      const { href } = token as Tokens.Link
      const open = (event: MouseEvent): void => {
        // The right button is for its menu.
        if (event.button === 2) return
        event.preventDefault()
        host.open(href)
      }
      return <a href={href} data-tip={href} onClick={open} onAuxClick={open}>{inline(token.tokens)}</a>
    }
    case 'image': {
      const { href, text } = token as Tokens.Image
      const src = host.image?.(href)
      return src ? <img src={src} alt={text} loading="lazy" /> : text
    }
    // A tag on its own: its text comes as tokens of their own, so only the ones that stand alone show.
    case 'html': return /^<br\s*\/?>$/i.test(token.raw.trim()) ? <br /> : /^<img\s/i.test(token.raw) ? <Html source={token.raw} /> : isHtml(token.raw) ? null : token.raw
    default: return token.raw
  }
}

function List({ token }: { token: Tokens.List }) {
  const Tag = token.ordered ? 'ol' : 'ul'
  return (
    <Tag start={token.ordered && token.start !== '' ? token.start : undefined}>
      {token.items.map((item, i) => (
        <li key={i} className={item.task ? styles.task : undefined}>
          {item.task && <input type="checkbox" checked={Boolean(item.checked)} readOnly tabIndex={-1} />}
          {item.task ? <div><Blocks tokens={item.tokens} /></div> : <Blocks tokens={item.tokens} />}
        </li>
      ))}
    </Tag>
  )
}

function Table({ token }: { token: Tokens.Table }) {
  const align = (i: number) => ({ textAlign: token.align[i] ?? 'start' }) as const
  return (
    <div className={styles.table}>
      <table>
        <thead><tr>{token.header.map((cell, i) => <th key={i} style={align(i)}>{inline(cell.tokens)}</th>)}</tr></thead>
        <tbody>{token.rows.map((cells, row) => <tr key={row}>{cells.map((cell, i) => <td key={i} style={align(i)}>{inline(cell.tokens)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  )
}

/** One block. Its source says all there is to it, so a chat that grows draws only its last block again. */
const Block = memo(function Block({ token }: { token: Token }): ReactNode {
  const host = use(MarkdownHostContext)
  switch (token.type) {
    case 'heading': {
      const Tag = `h${Math.min((token as Tokens.Heading).depth, 4)}` as 'h1'
      return <Tag>{inline(token.tokens)}</Tag>
    }
    case 'paragraph': return /^\$\$[^]+\$\$\s*$/.test(token.raw) ? <CodeBlock code={token.raw.trim().slice(2, -2).trim()} language="math" /> : <p>{inline(token.tokens)}</p>
    case 'text': return <span>{inline((token as Tokens.Text).tokens) ?? plain(token.raw)}</span>
    case 'code': {
      const { text, lang } = token as Tokens.Code
      const language = lang?.split(/[\s,{]/)[0] ?? ''
      return host.block?.(language, text) ?? <CodeBlock code={text} language={language} />
    }
    case 'list': return <List token={token as Tokens.List} />
    case 'table': return <Table token={token as Tokens.Table} />
    case 'blockquote': return <Quote tokens={token.tokens ?? []} />
    case 'html': return isHtml(token.raw.trim()) ? <Html source={token.raw} /> : <p>{token.raw}</p>
    case 'hr': return <hr />
    // The list draws the check box itself.
    case 'space': case 'def': case 'checkbox': return null
    default: return <p>{token.raw}</p>
  }
}, (before, after) => before.token.raw === after.token.raw && before.token.type === after.token.type)

/** A quote, or one of GitHub's marked ones (`> [!NOTE]`). */
function Quote({ tokens }: { tokens: Token[] }) {
  const [first, ...rest] = tokens
  const kind = first?.type === 'paragraph' && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i.exec(first.raw)
  if (!kind) return <blockquote><Blocks tokens={tokens} /></blockquote>
  const name = kind[1]!.toLowerCase()
  const text = first.raw.slice(kind[0].length)
  return <div role="note" className={styles.callout} data-kind={name}><strong>{t(`md.${name}`)}</strong><Blocks tokens={text.trim() ? [...lexer(text, { gfm: true }), ...rest] : rest} /></div>
}

/** What stands between `<details>` and `</details>` is Markdown again: it folds. */
function folded(tokens: Token[], at: number): { end: number; inside: Token[]; title: string; open: boolean } | null {
  const start = tokens[at]!
  if (start.type !== 'html' || !/^\s*<details[\s>]/i.test(start.raw)) return null
  const [, open = '', title = ''] = /<details([^>]*)>\s*(?:<summary[^>]*>([^]*?)<\/summary>)?/i.exec(start.raw)!
  const rest = start.raw.replace(/^\s*<details[^>]*>\s*(?:<summary[^>]*>[^]*?<\/summary>)?/i, '')
  const made = (end: number, inside: Token[]) => ({ end, inside, title: title.replace(/<[^>]+>/g, '').trim(), open: /\bopen\b/i.test(open) })
  if (/<\/details>\s*$/i.test(rest)) return made(at, lexer(rest.replace(/<\/details>\s*$/i, ''), { gfm: true }))
  for (let end = at + 1, depth = 1; end < tokens.length; end++) {
    const { type, raw } = tokens[end]!
    if (type === 'html') depth += (raw.match(/<details[\s>]/gi)?.length ?? 0) - (raw.match(/<\/details>/gi)?.length ?? 0)
    if (depth <= 0) return made(end, [...(rest.trim() ? lexer(rest, { gfm: true }) : []), ...tokens.slice(at + 1, end)])
  }
  return null
}

function Blocks({ tokens }: { tokens: Token[] }): ReactNode {
  const drawn: ReactNode[] = []
  for (let i = 0; i < tokens.length; i++) {
    const fold = folded(tokens, i)
    if (fold) drawn.push(<details key={i} open={fold.open}><summary>{plain(fold.title) || t('md.details')}</summary><Blocks tokens={fold.inside} /></details>)
    else drawn.push(<Block key={i} token={tokens[i]!} />)
    if (fold) i = fold.end
  }
  return drawn
}

/** The same from tokens that were read elsewhere (a worker, for long texts). */
export const MarkdownTokens = memo(({ tokens, className }: { tokens: Token[]; className?: string }) => <div className={cx(styles.markdown, className)}><Blocks tokens={tokens} /></div>)

/** GitHub-flavoured Markdown, drawn as elements: nothing in the text can run or load on its own. */
export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const tokens = useMemo(() => lexer(text, { gfm: true }), [text])
  return <div className={cx(styles.markdown, className)}><Blocks tokens={tokens} /></div>
})
