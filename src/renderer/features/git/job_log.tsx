import { useLayoutEffect, useRef } from 'react'
import type { ForgeKey } from '../../../shared/forge'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './git.module.css'
import { Waiting } from './forge_parts'
import { useRead } from './use_read'

/** The end of a job's log, where it says what went wrong. */
export function JobLog({ of }: { of: ForgeKey }) {
  const { value: log, error } = useRead(`${of.cwd}\0${of.id}`, () => api.forge.log(of))
  const box = useRef<HTMLPreElement>(null)
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }, [log])
  if (error) return <div className={styles.quiet}>{error}</div>
  if (log === null) return <Waiting />
  return <pre ref={box} className={styles.log} tabIndex={0}>{log.trim() || t('forge.empty_log')}</pre>
}
