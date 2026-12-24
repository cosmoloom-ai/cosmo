import { designGuide, type Guide, GUIDES } from '../core/design_guide'
import type { Context, Words } from './context'

/** `cosmo guide`: how an agent makes what Cosmo shows in Diagrams & Screens. */
export async function guide(c: Context, { words }: Words): Promise<void> {
  const [what = '', kind = null] = words
  if (!GUIDES.includes(what as Guide)) throw new Error(`guide ${GUIDES.join('|')}`)
  c.text(await designGuide(c.store, what as Guide, kind))
}
