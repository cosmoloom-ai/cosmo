import { inEnglish, t } from '../../lib/i18n'
import { type Section, SECTIONS } from './sections'

/** A page or one of its rows. */
export interface Hit {
  section: string
  row: string | null
  label: string
}

/** Words a setting is also found by. */
const ALSO: Record<string, string> = { 'settings.language': 'language langue idioma sprache dil' }

const titleOf = (section: Section): string => t(`settings.${section.id}`)
const words = (text: string): string[] => text.toLocaleLowerCase().split(/\s+/).filter(Boolean)

/** The pages and rows with every word of the query, in the language on screen or in English; pages are listed before their rows. */
export function findSettings(query: string): Hit[] {
  const wanted = words(query)
  if (!wanted.length) return []
  return SECTIONS.flatMap((section): Hit[] => {
    const title = titleOf(section)
    const about = words(`${title} ${inEnglish(`settings.${section.id}`)}`).join(' ')
    const inTitle = wanted.map((word) => about.includes(word))
    const page = inTitle.every(Boolean) ? [{ section: section.id, row: null, label: title }] : []
    const rows = section.rows.filter((key) => {
      const text = `${t(key)} ${inEnglish(key)} ${ALSO[key] ?? ''}`.toLocaleLowerCase()
      const inRow = wanted.map((word) => text.includes(word))
      // "terminal font": one word of the page, one of the row. A row is not listed only because its page is.
      return inRow.some(Boolean) && inRow.every((found, i) => found || inTitle[i])
    })
    return [...page, ...rows.map((row) => ({ section: section.id, row, label: t(row) }))]
  })
}
