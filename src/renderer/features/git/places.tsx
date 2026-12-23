import { create } from 'zustand'
import type { CountedPart, ForgePlaces, IssuePlace, Part, RepositoryPlace } from '../../../shared/forge'
import type { Checkout } from '../../../shared/review'
import { Select } from '../../kit/menu'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import styles from './git.module.css'

/** In a project of several repositories an item is named with its repository: `api/github:12`. */
export const itemOf = (repository: string, id: string): string => (repository ? `${repository}/${id}` : id)
function splitItem(item: string | null): { repository: string; id: string | null } {
  const cut = item?.lastIndexOf('/') ?? -1
  return { repository: cut < 0 ? '' : item!.slice(0, cut), id: item === null ? null : item.slice(cut + 1) }
}

/** The repository last looked at in each project. */
const useRepositories = create<Readonly<Record<string, string>>>(() => ({}))

export interface Here<Place> {
  place: Place
  places: readonly Place[]
  /** What is picked in it, by its id. */
  id: string | null
  /** Only repositories without this are left out. */
  has: boolean
}

function here(found: ForgePlaces, part: Part, item: string | null, last: string | undefined): Here<RepositoryPlace> {
  const { repository, id } = splitItem(item)
  const fit = found.repositories.filter(({ has }) => has.includes(part))
  const places = fit.length > 0 ? fit : found.repositories
  const wanted = item === null ? last : repository
  return { place: places.find((place) => place.repository === wanted) ?? places[0]!, places, id, has: fit.length > 0 }
}

/** The repository whose pull requests or runs are shown: the one of the picked item, else the one looked at last. Undefined until it is known. */
export function useRepositoryPlace(root: string, part: Part, item: string | null): Here<RepositoryPlace> | undefined {
  const found = useLive(live.forge.places, root)
  const last = useRepositories((all) => all[root])
  return found && here(found, part, item, last)
}

/** Whether any repository of the project has runs, or whatever `part` says; yes until it is known. */
export const useHas = (root: string, part: Part): boolean => useLive(live.forge.places, root)?.repositories.some(({ has }) => has.includes(part)) ?? true

/** How many pull requests and issues are open where the page would show them, as `12` or `50+`; none for what was not read yet. */
export function useCounts(root: string): Partial<Record<CountedPart, string>> {
  const counts = useLive(live.forge.counts, root)
  const pulls = useRepositoryPlace(root, 'pulls', null)?.place
  const issues = useIssuePlace(root, null)?.place
  const of = (part: CountedPart, cwd: string | undefined, source: string | undefined): string | undefined => {
    const count = counts?.find((one) => one.part === part && one.cwd === cwd && one.source === source)
    return count && `${count.n}${count.more ? '+' : ''}`
  }
  return { pulls: of('pulls', pulls?.cwd, pulls?.service), issues: issues?.kind === 'list' ? of('issues', issues.cwd, issues.source) : undefined }
}

/** Picks the repository, where there are several. */
export function RepositorySelect({ root, part, item, onChange }: { root: string; part: Part; item: string | null; onChange: () => void }) {
  const now = useRepositoryPlace(root, part, item)
  if (!now || now.places.length < 2) return null
  const pick = (repository: string): void => {
    useRepositories.setState({ [root]: repository })
    onChange()
  }
  return <Select name={t('review.repository')} className={styles.choice} value={now.place.repository} options={now.places.map(({ repository, name }) => ({ value: repository, label: repository, hint: name }))} onChange={pick} />
}

/** Where the issues on screen come from: the source of the picked one, else the one chosen for the project. */
export function useIssuePlace(root: string, item: string | null): { place: IssuePlace; id: string | null; repository: string; path: string } | undefined {
  const found = useLive(live.forge.places, root)
  if (!found) return undefined
  const { repository, id } = splitItem(item)
  const cwd = found.repositories.find((one) => one.repository === repository)?.cwd
  const chosen = found.issues.find((place) => place.id === found.issuesFrom)!
  const isHere = (place: IssuePlace): boolean => id !== null && place.source === id.slice(0, id.lastIndexOf(':')) && (!repository || place.cwd === cwd)
  const place = isHere(chosen) ? chosen : (found.issues.find((one) => one.kind === 'list' && isHere(one)) ?? chosen)
  const { repository: name = '', path = '' } = found.repositories.find((one) => one.cwd === place.cwd && place.service === one.service) ?? {}
  return { place, id, repository: name, path }
}

/** Picks where the issues come from: a repository, its boards, or a tracker. It stays with the project. */
export function IssueSourceSelect({ root, item, onChange }: { root: string; item: string | null; onChange: () => void }) {
  const found = useLive(live.forge.places, root)
  const now = useIssuePlace(root, item)
  if (!found || !now) return null
  const nameOf = ({ kind, name }: IssuePlace): string => (kind === 'board' ? t('int.projects') : name)
  const isOne = (name: string): boolean => found.issues.filter((one) => nameOf(one) === name).length === 1
  const choose = async (id: string): Promise<void> => {
    await attempt(() => api.forge.chooseIssues(root, id))
    onChange()
  }
  return (
    <Select
      name={t('forge.issues_from')} className={styles.choice} value={now.place.id} onChange={(id) => void choose(id)}
      options={found.issues.map((place) => {
        const { id, kind, hint, service, connected } = place
        const name = nameOf(place)
        const icon = kind === 'board' ? 'square-kanban' : service === 'linear' || service === 'jira' ? 'circle-dot' : 'folder-git-2'
        return { value: id, icon, label: isOne(name) ? name : `${name} · ${hint}`, hint: !connected ? t('int.not_signed_in') : isOne(name) && hint ? hint : undefined }
      })}
    />
  )
}

/** Shows a pull request of a checkout on the Git page. */
export async function showPull({ root, cwd }: Checkout, id: string): Promise<void> {
  const repository = (await attempt(() => api.forge.repositoryOf(root, cwd))) ?? ''
  goTo({ place: 'git', view: 'pulls', item: itemOf(repository, id) }, root)
}
