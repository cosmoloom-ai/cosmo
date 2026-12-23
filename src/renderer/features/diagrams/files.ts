import type { DiagramRef } from '../../../shared/diagrams'
import { attempt, toast } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'

/** Deletes a diagram at once, and offers to bring it back. True when it is gone. */
export async function deleteDiagram(ref: DiagramRef, title: string): Promise<boolean> {
  const held = await attempt(() => api.diagrams.remove(ref))
  if (held === undefined) return false
  toast({ title: t('diagrams.deleted', { title }), actions: [{ label: t('diagrams.undo'), run: () => void attempt(() => api.diagrams.restore(ref, held)) }] })
  return true
}

export const duplicateDiagram = (ref: DiagramRef): Promise<string | undefined> => attempt(() => api.diagrams.duplicate(ref))
