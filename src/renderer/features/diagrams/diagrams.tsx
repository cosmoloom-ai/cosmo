import { type ReactNode, useEffect } from 'react'
import type { DiagramJob } from '../../../shared/diagrams'
import { toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api, live, useLive } from '../../lib/ipc'
import { goTo } from '../../lib/nav'
import { Gallery } from './gallery/gallery'
import { OpenDiagram } from './open_diagram'

const NONE: readonly DiagramJob[] = []

/** What agents finished is told once, and is then a diagram like the others. */
function useFinished(root: string): readonly DiagramJob[] {
  const jobs = useLive(live.diagrams.jobs, root) ?? NONE
  useEffect(() => {
    const done = jobs.filter((job) => job.state === 'done')
    if (!done.length) return
    void api.diagrams.dropJobs(root, done.map(({ id }) => id))
    const made = done.filter(({ makes }) => makes)
    const [first] = made
    if (!first) return
    toast({
      id: `drawn ${first.id}`, title: made.length > 1 ? t('diagrams.batch_done', { n: made.length }) : t('diagrams.created'), tone: 'ok',
      actions: first.key ? [{ label: t('diagrams.show'), run: () => goTo({ place: 'plan', view: 'diagrams', item: first.key! }, root) }] : []
    })
  }, [jobs, root])
  return jobs
}

/** Plan › Diagrams: the gallery, or the diagram `item` on its canvas. `head`: the switch between the views of Plan. */
export function Diagrams({ root, item, head }: { root: string; item?: string; head: ReactNode }) {
  const jobs = useFinished(root)
  return item ? <OpenDiagram key={`${root} ${item}`} root={root} item={item} /> : <Gallery key={root} root={root} head={head} jobs={jobs} />
}
