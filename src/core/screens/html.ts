/** Reading the pages agents write. */

import { decodeEntities } from '../util/entities'

/** The HTML document in a reply, without the words and fences around it. */
export function extractHtml(reply: string): string {
  // At the start of a line first: the text before may speak of a `<!DOCTYPE html>`.
  const start = /^[ \t]*(?:<!doctype|<html[\s>])/im.exec(reply)?.index ?? reply.search(/<!doctype|<html[\s>]/i)
  if (start < 0) throw new Error('no HTML document in the reply')
  const text = reply.slice(start).trimStart()
  const ends = [...text.matchAll(/<\/html\s*>/gi)].map((m) => m.index + m[0].length)
  const end = ends.find((at) => /^\s*(```|$)/.test(text.slice(at, at + 200))) ?? ends.at(-1)
  return end === undefined ? text.replace(/\n```[^]*$/, '') : text.slice(0, end)
}

/** The page's `<title>`, when it has a short one: designers put the screen's name there. */
export function htmlTitle(html: string): string | null {
  // An SVG in the body may have a title too.
  const head = html.slice(0, /<body[\s>]/i.exec(html)?.index)
  const title = decodeEntities(/<title[^>]*>([^]*?)<\/title/i.exec(head)?.[1] ?? '').replace(/\s+/g, ' ').trim()
  return title && [...title].length <= 80 ? title : null
}

/** The states a page can show, as its author named them in `<meta name="cosmo-states" content="empty, loading">`. `#state=empty` shows one. */
export function statesOf(html: string): string[] {
  const head = html.slice(0, /<body[\s>]/i.exec(html)?.index)
  const meta = [...head.matchAll(/<meta\s[^>]*>/gi)].map(([tag]) => tag).find((tag) => /\bname\s*=\s*["']?cosmo-states\b/i.test(tag))
  const names = decodeEntities(/\bcontent\s*=\s*(["'])(.*?)\1/i.exec(meta ?? '')?.[2] ?? '').split(',').map((name) => name.trim())
  return [...new Set(names)].filter((name) => /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,40}$/u.test(name) && name !== 'default').slice(0, 12)
}
