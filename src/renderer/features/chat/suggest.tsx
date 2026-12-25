import { type KeyboardEvent, type ReactNode, useDeferredValue, useEffect, useRef, useState } from 'react'
import { filterSlash, mentionPath, replaceToken, type SlashItem, type Token, tokenAt } from '../../../core/session/composer_text'
import type { Recipient } from '../../../shared/launch'
import { FileIcon, FolderIcon } from '../../kit/file_icons/file_icon'
import { Icon } from '../../kit/icon'
import { Leaving } from '../../kit/leave'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './composer.module.css'

interface Suggestion {
  key: string
  icon: ReactNode
  name: string
  detail: string
  insert: string
}

const SLASH_ROWS = 40

const NOTHING = { list: null, of: null }

/** What fits the `/` or `@` word at the cursor: a list over the message box, which the arrows walk and Enter or Tab takes. */
export function useSuggestions(session: Recipient, text: string, cursor: number, write: (text: string, cursor: number) => void): { list: ReactNode; onKey: (event: KeyboardEvent) => boolean } {
  // A command is the first word; `$` calls Codex's skills.
  const slash = text.startsWith('/') ? tokenAt(text, cursor, '/') : null
  const mention = slash ? null : tokenAt(text, cursor, '@')
  const token: Token | null = slash?.start === 0 ? slash : mention
  const id = token && `${slash ? '/' : '@'}${token.start}`
  const query = useDeferredValue(token?.query ?? null)
  const [{ list: found, of }, setFound] = useState<{ list: readonly Suggestion[] | null; of: string | null }>(NOTHING)
  /** The word for which one was taken before its list came: the first of that one is meant, and nothing of the old list. */
  const [waitsFor, setWaitsFor] = useState<string | null>(null)
  const [at, setAt] = useState(0)
  const [closed, setClosed] = useState<string | null>(null)
  const commands = useRef<{ of: string; items: Promise<SlashItem[]> } | null>(null)
  const isSlash = Boolean(slash && token)

  useEffect(() => {
    if (query === null) return setFound(NOTHING)
    let current = true
    const show = (list: Suggestion[]): void => {
      if (!current) return
      setFound({ list, of: query })
      setAt(0)
    }
    if (isSlash) {
      if (commands.current?.of !== session.id) commands.current = { of: session.id, items: api.chat.slash(session) }
      void commands.current.items.then((items) => show(filterSlash(items, query, SLASH_ROWS).map(({ kind, name, description, hint, insert }) => ({ key: `${kind} ${name}`, icon: <Icon name={kind === 'skill' ? 'sparkles' : 'terminal'} />, name: [insert, hint].filter(Boolean).join(' '), detail: description, insert }))), () => show([]))
    } else {
      void api.chat.mentions(session, query).then((files) => show(files.map(({ path, dir }) => {
        const cut = path.replace(/\/$/, '').lastIndexOf('/') + 1
        return { key: path, icon: dir ? <FolderIcon path={path.replace(/\/$/, '')} /> : <FileIcon path={path} />, name: path.slice(cut), detail: path.slice(0, cut), insert: mentionPath(path) }
      })), () => show([]))
    }
    return () => {
      current = false
    }
    // The session's commands and files do not change while a word is typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, isSlash, session.id])
  useEffect(() => {
    if (!isSlash) commands.current = null
  }, [isSlash])

  const isOpen = token !== null && found !== null && found.length > 0 && closed !== id
  /** An `@` that finds nothing says so, instead of a list that is just not there; the keys stay with the text. */
  const isNone = token !== null && !isSlash && token.query !== '' && found?.length === 0 && closed !== id
  const take = (item: Suggestion): void => write(...replaceToken(text, token!, cursor, item.insert))
  const word = token?.query ?? null
  useEffect(() => {
    if (waitsFor === null) return
    if (waitsFor === word && of !== word) return
    setWaitsFor(null)
    if (waitsFor === word && isOpen) take(found[0]!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitsFor, word, of])
  const onKey = (event: KeyboardEvent): boolean => {
    if (event.nativeEvent.isComposing || !(isOpen || (isNone && event.key === 'Escape'))) return false
    const list = found!
    // A command that is written out and takes nothing more: Enter means to send it, not to write it again.
    if (event.key === 'Enter' && isSlash && of === word && list[at]!.insert === text.trim() && list[at]!.name === list[at]!.insert) return false
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step) setAt((at + step + list.length) % list.length)
    else if ((event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) || event.key === 'Tab') of === word ? take(list[at]!) : setWaitsFor(word)
    else if (event.key === 'Escape') setClosed(id)
    else return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  const list = isNone ? <Leaving as="p" className={styles.suggest} role="status" data-suggest>{t('chat.mention_none')}</Leaving> : isOpen && (
    <Leaving className={styles.suggest} role="listbox" data-suggest aria-label={t(isSlash ? 'chat.commands' : 'chat.files')}>
      {found.map((item, i) => (
        <button
          key={item.key} type="button" role="option" aria-selected={i === at} ref={i === at ? (row) => void row?.scrollIntoView({ block: 'nearest' }) : undefined}
          // The message box keeps the keyboard.
          onMouseDown={(event) => event.preventDefault()} onClick={() => take(item)}
        >
          {item.icon}<b>{item.name}</b><span className="cut">{item.detail}</span>
        </button>
      ))}
    </Leaving>
  )
  return { list, onKey }
}
