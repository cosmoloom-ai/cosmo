import { useState } from 'react'
import type { InnerRepository } from '../../../shared/review'
import { Select } from '../../kit/menu'
import { t } from '../../lib/i18n'
import { live, useLive } from '../../lib/ipc'

/** The choice below the repositories. */
const ALL = ''

/**
 * The repository to show of a folder: itself, or where it is none (a task folder, a project of several) the one the user picks, at first
 * one with changes. Null until that is known; `select` picks another, or all of them at once where there is something for that.
 */
export function useRepository(root: string, folder: string, onAll?: () => void): { cwd: string; all: readonly InnerRepository[]; select: React.ReactNode } | null {
  const found = useLive(live.review.repositories, { root, cwd: folder })
  const [picked, setPicked] = useState<string | null>(null)
  // The first one with changes stays when it is committed and another one has some.
  const [first, setFirst] = useState<string | null>(null)
  if (!found) return null
  const has = (path: string | null): boolean => found.some((inner) => inner.path === path)
  if (found.length > 0 && !has(first)) setFirst((found.find(({ files }) => files) ?? found[0]!).path)
  const cwd = has(picked) ? picked! : has(first) ? first! : folder
  if (found.length === 0) return { cwd, all: found, select: null }
  const options = found.map(({ id, path, files }) => ({ value: path, label: id, hint: files ? t('changes.files', { n: files }) : undefined }))
  return {
    cwd, all: found,
    select: <Select bare name={t('review.repository')} value={cwd} options={onAll && found.length > 1 ? [...options, { value: ALL, label: t('review.all_repos'), hint: undefined }] : options} onChange={(path) => (path === ALL ? onAll!() : setPicked(path))} />
  }
}
