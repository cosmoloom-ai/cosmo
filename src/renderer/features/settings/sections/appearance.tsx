import { useState } from 'react'
import { ACCENTS, type Look, palette, ROLES, type Role, SCHEMES } from '../../../../shared/theme'
import { Button, IconButton } from '../../../kit/button'
import { Segments } from '../../../kit/choice'
import { Icon } from '../../../kit/icon'
import { Setting, SettingGroup, Stepper, SwitchSetting } from '../../../kit/setting'
import { t } from '../../../lib/i18n'
import { CHAT_TEXT } from '../../../../shared/prefs'
import { usePrefs } from '../../../lib/prefs'
import { SettingsPage } from '../page'
import { setApp, setPref, useAppSettings } from '../values'
import styles from './appearance.module.css'

const PLAIN: Look = { dark_theme: null, light_theme: null, accent: null, custom: {} }

export default function Appearance() {
  const settings = useAppSettings()
  const prefs = usePrefs((all) => all)
  if (!settings) return null
  const { look, chat, sidebar } = prefs
  return (
    <SettingsPage>
      <SettingGroup>
        <Setting name="settings.theme">
          <Segments
            label={t('settings.theme')} value={settings.theme} onChange={(theme) => setApp({ theme })}
            items={[{ value: 'light', label: t('settings.light'), icon: 'sun' }, { value: 'dark', label: t('settings.dark'), icon: 'moon' }, { value: 'system', label: t('settings.system'), icon: 'monitor' }]}
          />
        </Setting>
        <Setting name="settings.dark_theme" below={<Themes dark look={look} />} />
        <Setting name="settings.light_theme" below={<Themes dark={false} look={look} />} />
        <Setting name="settings.accent" hint={t('settings.accent_hint')}><Accents accent={look.accent} /></Setting>
        <OwnColors look={look} />
      </SettingGroup>

      <SettingGroup title={t('settings.chat')}>
        <Setting name="settings.chat_text"><Stepper name={t('settings.chat_text')} min={CHAT_TEXT.least} max={CHAT_TEXT.most} value={chat.text_size} onChange={(text_size) => setPref({ chat: { text_size } })} /></Setting>
        <Setting name="settings.chat_width">
          <Segments label={t('settings.chat_width')} value={chat.width} onChange={(width) => setPref({ chat: { width } })} items={(['narrow', 'normal', 'wide', 'full'] as const).map((value) => ({ value, label: t(`settings.width_${value}`) }))} />
        </Setting>
      </SettingGroup>

      <SettingGroup title={t('settings.window')}>
        <SwitchSetting name="settings.animations" hint={t('settings.animations_hint')} on={prefs.animations} onChange={(animations) => setPref({ animations })} />
        <SwitchSetting name="settings.window_blur" hint={t('settings.window_blur_hint')} on={prefs.window_blur} onChange={(window_blur) => setPref({ window_blur })} />
        <SwitchSetting name="settings.status_symbols" hint={t('settings.status_symbols_hint')} on={sidebar.status_symbols} onChange={(status_symbols) => setPref({ sidebar: { status_symbols } })} />
        <SwitchSetting name="settings.status_bar" hint={t('settings.status_bar_hint')} on={prefs.status_bar} onChange={(status_bar) => setPref({ status_bar })} />
        <SwitchSetting name="settings.pet" hint={t('settings.pet_hint')} on={prefs.pet} onChange={(pet) => setPref({ pet })} />
      </SettingGroup>
    </SettingsPage>
  )
}

const capital = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1)

/** The colour schemes of one mode, each as a small window in its colours; Cosmo's own first. */
function Themes({ dark, look }: { dark: boolean; look: Look }) {
  const key = dark ? 'dark_theme' : 'light_theme'
  const chosen = look[key]
  return (
    <div role="radiogroup" aria-label={t(`settings.${key}`)} className={styles.themes}>
      {[null, ...SCHEMES.filter((scheme) => scheme.dark === dark).map(({ name }) => name)].map((name) => {
        const colors = palette(dark, { ...PLAIN, [key]: name })
        return (
          <button key={name} type="button" role="radio" aria-checked={name === chosen} data-wave className={styles.theme} onClick={() => setPref({ look: { [key]: name } })}>
            <span className={styles.preview} style={{ background: colors.side, boxShadow: `inset 0 0 0 1px ${colors['line-strong']}` }}>
              <span style={{ background: colors.sheet }}><i style={{ background: colors.fg, width: '60%' }} /><i style={{ background: colors.fg3, width: '85%' }} /><i style={{ background: colors.accent, width: '30%' }} /></span>
            </span>
            {name ? capital(name) : t('settings.theme_cosmo')}
          </button>
        )
      })}
    </div>
  )
}

function Accents({ accent }: { accent: string | null }) {
  const [own] = ACCENTS
  return (
    <div role="radiogroup" aria-label={t('settings.accent')} className={styles.accents}>
      {ACCENTS.map((color) => {
        const on = (accent ?? own) === color
        return <button key={color} type="button" role="radio" aria-checked={on} aria-label={color} className={styles.accent} style={{ background: color }} onClick={() => setPref({ look: { accent: color === own ? null : color } })}>{on && <Icon name="check" size={12} />}</button>
      })}
    </div>
  )
}

/** Any single colour of the window, changed on top of the themes. */
function OwnColors({ look }: { look: Look }) {
  const [open, setOpen] = useState(false)
  const shown = usePrefs((prefs) => prefs.look.custom)
  const count = Object.keys(shown).length
  const set = (role: Role, color: string | null): void => {
    const { [role]: _old, ...others } = look.custom
    setPref({ look: { custom: color ? { ...others, [role]: color } : others } })
  }
  return (
    <Setting
      name="settings.own_colors" hint={count ? t('settings.own_colors_count', { n: count }) : t('settings.own_colors_hint')}
      below={open && <div className={styles.colors}>{ROLES.map((role) => <OwnColor key={role} role={role} color={look.custom[role] ?? null} onChange={(color) => set(role, color)} />)}</div>}
    >
      {count > 0 && <Button small kind="ghost" onClick={() => setPref({ look: { custom: {} } })}>{t('settings.own_colors_reset')}</Button>}
      <Button small aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? 'settings.own_colors_close' : 'settings.own_colors_open')}</Button>
    </Setting>
  )
}

function OwnColor({ role, color, onChange }: { role: Role; color: string | null; onChange: (color: string | null) => void }) {
  /** While the system's picker is open its colour is only shown here; it is set when it closes. */
  const [picked, setPicked] = useState<string | null>(null)
  const label = t(`role.${role}`)
  return (
    <div className={styles.color} data-role={role}>
      <label>
        <span className={styles.swatch} data-set={color ? '' : undefined} style={{ background: picked ?? color ?? undefined }}>
          <input
            type="color" value={picked ?? color ?? '#808080'} onInput={(event) => setPicked(event.currentTarget.value)}
            ref={(input) => {
              if (!input) return
              // React's `onChange` comes with every move in the picker; the element's own comes when it closes.
              const set = (): void => {
                onChange(input.value)
                setPicked(null)
              }
              input.addEventListener('change', set)
              return () => input.removeEventListener('change', set)
            }}
          />
        </span>
        {label}
      </label>
      {color && <IconButton icon="rotate-ccw" size={22} tip={t('settings.own_color_reset', { name: label })} onClick={() => onChange(null)} />}
    </div>
  )
}
