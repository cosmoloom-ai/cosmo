import { createElement, type ReactNode } from 'react'
import type { MarkdownHost } from './markdown'

/** Tags that only shape text. Everything else keeps its text and loses its tag; what could run, load or ask loses both. */
const SHAPES = new Set(['p', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'sub', 'sup', 'code', 'pre', 'kbd', 'br', 'hr', 'blockquote', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'details', 'summary', 'dl', 'dt', 'dd', 'small', 'mark', 'center'])
const DROPPED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'title', 'noscript', 'template', 'audio', 'video'])
const EMPTY = new Set(['br', 'hr'])
const ROWS = new Set(['table', 'thead', 'tbody', 'tr'])

/** Whether it is written as HTML; `<Button>` and `<id>` in a sentence are words. */
export const isHtml = (source: string): boolean => {
  const [, tag] = /<\/?([a-z][a-z0-9]*)\b/i.exec(source) ?? []
  return source.startsWith('<!--') || (tag !== undefined && tag === tag.toLowerCase() && (SHAPES.has(tag) || DROPPED.has(tag) || tag === 'img' || tag === 'a' || tag === 'picture' || tag === 'source'))
}

const sizeIn = (element: Element, name: string): number | undefined => {
  const value = Number.parseInt(element.getAttribute(name) ?? '', 10)
  return value > 0 ? value : undefined
}

function draw(node: Node, key: number, host: MarkdownHost): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent
  if (!(node instanceof Element)) return null
  const tag = node.localName
  if (DROPPED.has(tag)) return null
  // React takes no text between the parts of a table.
  const inside = ROWS.has(tag) ? [...node.children] : [...node.childNodes]
  const children = EMPTY.has(tag) ? undefined : inside.map((child, i) => draw(child, i, host))
  if (tag === 'img') {
    const [source, alt] = [node.getAttribute('src') ?? '', node.getAttribute('alt') ?? '']
    const src = host.image?.(source)
    return src ? <img key={key} src={src} alt={alt} loading="lazy" width={sizeIn(node, 'width')} height={sizeIn(node, 'height')} /> : alt
  }
  if (tag === 'a') {
    const href = node.getAttribute('href')
    return href ? <a key={key} href={href} data-tip={href} onClick={(event) => { event.preventDefault(); host.open(href) }}>{children}</a> : <span key={key}>{children}</span>
  }
  if (!SHAPES.has(tag)) return <span key={key}>{children}</span>
  const align = tag === 'center' ? 'center' : node.getAttribute('align')
  return createElement(tag === 'center' ? 'div' : tag, { key, ...(align && { 'data-align': align }), ...(tag === 'details' && node.hasAttribute('open') && { open: true }) }, children)
}

/** HTML as elements of ours. The browser only parses it here; nothing in it is put into the page. */
export const htmlElements = (source: string, host: MarkdownHost): ReactNode => [...new DOMParser().parseFromString(source, 'text/html').body.childNodes].map((node, i) => draw(node, i, host))
