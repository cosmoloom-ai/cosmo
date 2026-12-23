import { useRef, useState } from 'react'
import { flat } from '../../../shared/work'
import { Button } from '../../kit/button'
import { Field } from '../../kit/field'
import { Icon } from '../../kit/icon'
import { Menu } from '../../kit/menu'
import { AgentGlyph } from '../../kit/status'
import { Kbd } from '../../kit/text'
import { useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'
import { goTo, openOverlay } from '../../lib/nav'
import { useWork } from '../work/work'
import { openTerminal, showSession } from './actions'
import { POPPED } from './go'
import { NewMenu } from './new_menu'
import styles from './page.module.css'

const MOST_FILES = 8

/** Where terminals will be: a new one, the agents that run here, and "/" to find a session or a file. */
export function Landing({ root }: { root: string }) {
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const words = query.trim().toLocaleLowerCase()
  const sessions = flat((useWork() ?? []).filter((work) => work.root === root))
  const shown = words ? sessions.filter(({ title }) => title.toLocaleLowerCase().includes(words)) : sessions.filter(({ live: runs }) => runs)
  const files = useLive(live.fileSearch.names, words && POPPED === null ? { root, query: words, recent: [] } : null)?.files.slice(0, MOST_FILES) ?? []
  const open = (): void => {
    if (shown[0]) void showSession(root, shown[0].id)
    else if (files[0]) goTo({ place: 'code', file: files[0] }, root)
  }
  const newKeys = useKeys('tab.newTerminal')
  return (
    <div
      className={styles.landing} tabIndex={-1} ref={(box) => { if (box && !box.contains(document.activeElement)) box.focus() }}
      onKeyDown={(event) => {
        if (event.key !== '/' || event.target !== event.currentTarget) return
        event.preventDefault()
        field.current?.focus()
      }}
    >
      <div className={styles.welcome}>
        <h2>{t('term.empty_title')}</h2>
        <p>{t('term.empty_hint')}</p>
        <div className="row gap8">
          <Button kind="primary" icon="plus" onClick={() => void openTerminal(root)}>{t('term.new')}{newKeys && <Kbd>{newKeys}</Kbd>}</Button>
          <Menu trigger={<Button icon="chevron-down">{t('term.other')}</Button>}><NewMenu root={root} /></Menu>
          {POPPED === null && <Button kind="ghost" icon="bot" onClick={() => openOverlay('launcher', { session: true })}>{t('tabs.new_agent')}</Button>}
        </div>
      </div>
      <div className={styles.search}>
        <Field
          ref={field} icon="search" value={query} onChange={setQuery} placeholder={t('term.search')} aria-label={t('term.search')} end={!query && <Kbd>/</Kbd>} onEnter={open}
          onEscape={() => (query ? setQuery('') : field.current?.closest<HTMLElement>('[tabindex="-1"]')?.focus())}
        />
        <div className={styles.results}>
          {shown.map((work) => (
            <button key={work.id} type="button" onClick={() => void showSession(root, work.id)}>
              <AgentGlyph agent={work.agent} size={16} /><span className="cut">{work.title}</span><small className="cut">{work.branch}</small>
            </button>
          ))}
          {files.map((file) => (
            <button key={file} type="button" onClick={() => goTo({ place: 'code', file }, root)}>
              <Icon name="file" size={14} /><span className="cut">{file.slice(file.lastIndexOf('/') + 1)}</span><small className="cut">{file.slice(0, Math.max(file.lastIndexOf('/'), 0))}</small>
            </button>
          ))}
          {words && !shown.length && !files.length && <p className="dim">{t('term.find_none')}</p>}
        </div>
      </div>
    </div>
  )
}
