import { TOKEN_LIMITS } from '../../../shared/teams'
import { Select } from '../../kit/menu'
import { compact } from '../../lib/format'
import { t } from '../../lib/i18n'

/** How many tokens an agent may use for a piece of work. `none`: what 0 is called. */
export function TokenLimit({ name, none, value, bare, onChange }: { name: string; none: string; value: number; bare?: boolean; onChange: (tokens: number) => void }) {
  const limits = [...new Set([...TOKEN_LIMITS, value])].filter((n) => n > 0).sort((a, b) => a - b)
  const options = [{ value: '0', label: none }, ...limits.map((n) => ({ value: String(n), label: t('team.tokens', { n: compact(n) }) }))]
  return <Select name={name} bare={bare} value={String(value)} options={options} onChange={(next) => onChange(Number(next))} />
}
