import { useEffect, useMemo, useRef, useState } from 'react'
import { pictureUrl, typeOfPicture } from '../../../../shared/file_url'
import { CodeBlock, type MarkdownHost, MarkdownHostContext, MarkdownTokens } from '../../../kit/markdown'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { fileOf } from '../../chat/links'
import { type Doc, useDocInfo, useDocText } from '../doc'
import { folderOf } from '../kinds'
import styles from './markdown_view.module.css'
import { headingsOf, split, useGrowing, useTokens } from './markdown_tokens'
import { MermaidPicture } from './mermaid_picture'

/** A change shows this long after it was made. */
const WAIT_MS = 200
/** Contents are worth the room from so many headings on. */
const FEW = 3

/** A path in a Markdown file as one of the project: from the file's folder, or with `/` in front from the project's. */
export function resolveIn(file: string, link: string): string | null {
  let path: string
  try {
    path = decodeURIComponent(link.replace(/[?#].*$/, ''))
  } catch {
    return null
  }
  const parts = path.startsWith('/') ? [] : folderOf(file).split('/').filter(Boolean)
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  return parts.join('/')
}

/** A Markdown file as it reads. */
export function MarkdownView({ doc }: { doc: Doc }) {
  const text = useDocText(doc, WAIT_MS)
  const { path } = useDocInfo(doc)
  const { root } = doc
  const { matter, body } = useMemo(() => split(text), [text])
  const tokens = useTokens(body)
  const drawn = useGrowing(tokens)
  const headings = useMemo(() => headingsOf(tokens ?? []), [tokens])
  const [showsMatter, setShowsMatter] = useState(false)
  const [current, setCurrent] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLElement>(null)
  // A picture that changed is read again.
  const version = useLive(live.files.version, { root, path })

  /** The headings on the page, in the order of `headings`. */
  const elements = (): HTMLElement[] => [...(page.current?.querySelectorAll<HTMLElement>(':scope > div > :is(h1, h2, h3, h4)') ?? [])]
  const goToHeading = (at: number): void => elements()[at]?.scrollIntoView({ block: 'start' })
  const jump = useRef((_slug: string): void => {})
  useEffect(() => {
    jump.current = (slug) => goToHeading(headings.findIndex((heading) => heading.slug === slug.toLocaleLowerCase()))
  })

  const host = useMemo<MarkdownHost>(() => ({
    open(href) {
      if (href.startsWith('#')) return jump.current(decodeURIComponent(href.slice(1)))
      const target = fileOf(href)
      if (!target) return void attempt(() => api.app.openLink(href))
      const file = resolveIn(path, target.file)
      if (file) goTo({ place: 'code', file, ...(target.line && { line: target.line }) }, root)
    },
    image(source) {
      if (/^data:image\//i.test(source)) return source
      if (/^[a-z][\w+.-]*:/i.test(source) || source.startsWith('//')) return null
      const file = resolveIn(path, source)
      return file && typeOfPicture(file) ? pictureUrl(root, file, version) : null
    },
    block: (language, code) => (language === 'mermaid' ? <MermaidPicture text={code} inline /> : null)
  }), [root, path, version])

  const follow = (): void => {
    const { scrollTop, clientHeight, scrollHeight } = box.current!
    const { top, bottom } = box.current!.getBoundingClientRect()
    // At the end the last headings cannot come to the top any more.
    const line = scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 2 ? bottom : top + 40
    setCurrent(Math.max(0, elements().findLastIndex((heading) => heading.getBoundingClientRect().top <= line)))
  }
  const least = Math.min(...headings.map(({ depth }) => depth))
  return (
    <div className={styles.view} data-testid="markdown">
      <div ref={box} className={styles.scroll} tabIndex={0} onScroll={follow}>
        <article ref={page} className={styles.page}>
          {matter !== null && (
            <section className={styles.matter}>
              <button type="button" onClick={() => setShowsMatter(!showsMatter)} aria-expanded={showsMatter}>{t(showsMatter ? 'code.hide_front_matter' : 'code.show_front_matter')}</button>
              {showsMatter && <CodeBlock code={matter} language={text.startsWith('+++') ? 'toml' : 'yaml'} />}
            </section>
          )}
          {drawn && <MarkdownHostContext value={host}><MarkdownTokens tokens={drawn} className={styles.text} /></MarkdownHostContext>}
          {tokens?.length === 0 && <p className="dim">{t('code.empty_file')}</p>}
        </article>
      </div>
      {headings.length >= FEW && (
        <nav className={styles.contents} aria-label={t('md.contents')}>
          <h2>{t('md.contents')}</h2>
          {headings.map(({ text: title, depth }, i) => (
            <button key={i} type="button" className="cut" aria-current={i === current || undefined} style={{ paddingLeft: 10 + (depth - least) * 12 }} data-tip={title} data-tip-when="cut" onClick={() => goToHeading(i)}>{title}</button>
          ))}
        </nav>
      )}
    </div>
  )
}
