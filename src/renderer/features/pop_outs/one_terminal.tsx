import { useEffect, useRef } from 'react'
import type { PageProps } from '../../app/pages'
import { PageHead } from '../../app/page_head'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { leafOf } from '../terminals/leaves'
import { closePanes } from '../terminals/actions'
import { LeafIcon, PaneView } from '../terminals/pane'
import styles from './pop_outs.module.css'

/** One terminal in a window of its own. The window goes with it. */
export default function OneTerminal({ workspace: { root }, page }: PageProps<'terminals'>) {
  const id = page.shell!
  const list = useLive(live.terminals.list, root)
  const leaf = leafOf(id, list?.terminals ?? [], [])
  const isGone = list !== undefined && leaf.shell === null
  const wasThere = useRef(false)
  useEffect(() => {
    if (isGone && wasThere.current) void api.popOuts.close(root, page)
    wasThere.current ||= leaf.shell !== null
  }, [isGone, leaf.shell, root, page])
  if (!leaf.shell) return <PageHead title={isGone ? t('term.name') : undefined} />
  return (
    <div className={styles.fill} data-context="terminal" data-testid="terminals">
      <PageHead title={leaf.name}><LeafIcon leaf={leaf} />{leaf.detail && <span className="cut dim">{leaf.detail}</span>}</PageHead>
      <div className={styles.fill}>
        <PaneView root={root} leaf={leaf} focus={1} split={false} zoomed={false} veil={false} renaming={false} menu={null} onFocus={() => {}} onClose={() => void closePanes(root, [id])} onZoom={() => {}} onRename={() => {}} />
      </div>
    </div>
  )
}
