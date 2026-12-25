import type { ReactNode } from 'react'
import { folded } from '../../core/util/folded'
import styles from './text.module.css'

/** A text with the words in it that somebody looks for. `words`: as `wordsOf` gives them. */
export function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (words.length === 0) return text
  const plain = folded(text)
  const places = words.flatMap((word) => {
    const found: [number, number][] = []
    for (let at = plain.indexOf(word); at >= 0; at = plain.indexOf(word, at + word.length)) found.push([at, at + word.length])
    return found
  }).sort(([a], [b]) => a - b)
  const parts: ReactNode[] = []
  let done = 0
  for (const [from, to] of places) {
    // Words can lie over each other: `cart` and `art`.
    if (from < done) continue
    parts.push(text.slice(done, from), <mark key={from} className={styles.found}>{text.slice(from, to)}</mark>)
    done = to
  }
  return <>{parts}{text.slice(done)}</>
}
