import type { Diagram } from '../../../../core/diagrams/model'
import { faults } from '../../../../core/diagrams/rules'
import { t } from '../../../lib/i18n'

/** Something the rules of a kind do not allow, in the user's language. */
export interface Problem {
  /** The box or line it is about; empty: the diagram. */
  id: string
  text: string
}

export const problemsOf = (d: Diagram): Problem[] => faults(d).map(({ code, id, name }) => ({ id, text: t(`diagrams.fault_${code}`, { name }) }))
