import { type CSSProperties, useEffect, useState } from 'react'
import type { TerminalSettings } from '../../../core/term_settings'
import type { NamedTheme } from '../../../core/term_themes'
import type { Imported } from '../../../main/features/terminal_settings'
import { Button, IconButton } from '../../kit/button'
import { Icon } from '../../kit/icon'
import { Menu, MenuItem, Select } from '../../kit/menu'
import { Setting } from '../../kit/setting'
import { attempt, toast } from '../../kit/toasts'
import { monospaceFonts } from '../../lib/fonts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import styles from './terminal.module.css'

type Change = (change: Partial<TerminalSettings>) => void

/** A few lines as a terminal would draw them now. */
export function Preview({ settings: { font_family, font_size, zoom, line_height, theme, imported_themes }, themes }: { settings: TerminalSettings; themes: readonly NamedTheme[] }) {
  const named = [...imported_themes, ...themes].find(({ name }) => name === theme)
  const colors = named && { '--term-bg': named.bg, '--t-fg': named.fg, '--t-green': named.palette[2], '--t-blue': named.palette[4], '--t-red': named.palette[1], '--t-dim': named.palette[8] }
  return (
    <pre className={styles.preview} aria-hidden style={{ ...colors, fontFamily: font_family ? `${JSON.stringify(font_family)}, var(--mono)` : undefined, fontSize: Math.min(32, font_size * zoom), lineHeight: line_height * 1.3 } as CSSProperties}>
      <span className={styles.blue}>~/shop</span> <span className={styles.dim}>main</span> $ npm test{'\n'}
      <span className={styles.green}>✓</span> cart <span className={styles.dim}>12 ms</span>{'\n'}
      <span className={styles.red}>✗</span> checkout <span className={styles.dim}>31 ms</span>
    </pre>
  )
}

const Swatch = ({ theme }: { theme: NamedTheme }) => (
  <span className={styles.swatch} style={{ background: theme.bg }}>{[theme.fg, theme.palette[2], theme.palette[4]].map((color, i) => <i key={i} style={{ background: color }} />)}</span>
)

/** The colours: Cosmo's own, built-in ones, and those that came from another terminal. */
export function ThemeRow({ settings: { theme, imported_themes }, themes, onChange }: { settings: TerminalSettings; themes: readonly NamedTheme[]; onChange: Change }) {
  const own = new Set(imported_themes.map(({ name }) => name))
  const all = [...imported_themes, ...themes.filter(({ name }) => !own.has(name))]
  return (
    <Setting name="tset.theme">
      <div className="row gap6">
        {own.has(theme) && <IconButton icon="trash" tip={t('tset.theme_remove', { name: theme })} onClick={() => attempt(() => api.terminalSettings.removeTheme(theme))} />}
        <Select name={t('tset.theme')} value={theme} onChange={(next) => onChange({ theme: next })} options={[{ value: '', label: t('tset.theme_cosmo') }, ...all.map((of) => ({ value: of.name, label: of.name, lead: <Swatch theme={of} />, hint: own.has(of.name) ? t('tset.theme_imported') : undefined }))]} />
      </div>
    </Setting>
  )
}

/** Takes the themes of another terminal over. */
export function ImportRow() {
  const bring = (read: () => Promise<Imported | null>, none: string): void => void attempt(async () => {
    const done = await read()
    if (!done) toast({ title: t(none), tone: 'info' })
    else if (done.chosen) toast({ title: t('tset.theme_now', { theme: done.chosen }), tone: 'ok' })
    else if (done.themes) toast({ title: t('tset.themes_imported', { n: done.themes }), tone: 'ok' })
  })
  return (
    <Setting name="tset.import" hint={t('tset.import_hint')}>
      <Menu align="end" trigger={<Button small>{t('tset.import_from')}<Icon name="chevron-down" size={12} /></Button>}>
        <MenuItem onClick={() => bring(api.terminalSettings.importGhostty, 'tset.ghostty_none')}>Ghostty</MenuItem>
        <MenuItem onClick={() => bring(api.terminalSettings.importWarp, 'tset.warp_none')}>Warp</MenuItem>
        <MenuItem onClick={() => bring(api.terminalSettings.importFiles, 'tset.yaml_none')}>{t('tset.import_yaml')}</MenuItem>
      </Menu>
    </Setting>
  )
}

export function FontRow({ font, onChange }: { font: string; onChange: Change }) {
  const [fonts, setFonts] = useState<string[] | null>(null)
  useEffect(() => void attempt(async () => setFonts(await monospaceFonts())), [])
  // One that is set and not installed stays in the list: it may come back.
  const names = [...new Set([...(font ? [font] : []), ...(fonts ?? [])])]
  return (
    <Setting name="tset.font" hint={fonts ? undefined : t('tset.font_loading')}>
      <Select name={t('tset.font')} value={font} onChange={(font_family) => onChange({ font_family })} options={[{ value: '', label: t('tset.font_bundled') }, ...names.map((name) => ({ value: name, label: name }))]} />
    </Setting>
  )
}
