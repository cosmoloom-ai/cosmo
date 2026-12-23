import { useMemo, useState } from 'react'
import { Group, libraryFor, Preset, type Rule } from '../../../../core/manifest/catalog'
import type { ManifestInfo, ManifestScope, RuleChoice } from '../../../../shared/manifest'
import { PageHead } from '../../../app/page_head'
import { Button, IconButton } from '../../../kit/button'
import { Switch } from '../../../kit/choice'
import { Labelled } from '../../../kit/field'
import { Fold } from '../../../kit/fold'
import { Icon, type IconName } from '../../../kit/icon'
import { Menu, MenuItem, Select } from '../../../kit/menu'
import { SavedArea, SavedField } from '../../../kit/setting'
import { attempt, toast } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api, live, useLive } from '../../../lib/ipc'
import { goTo } from '../../../lib/nav'
import { counted } from '../overview/names'
import type { ViewProps } from '../plan'
import shared from '../plan.module.css'
import { FindProjects } from './find_projects'
import styles from './manifest.module.css'
import { Told } from './told'

const ICONS: Record<Preset, IconName> = { web: 'globe', mobile: 'smartphone', desktop: 'monitor', library: 'package', cli: 'terminal', embedded: 'microchip', fpga: 'circuit-board', ml: 'brain-circuit' }
/** The pages besides those of the scopes. */
const TOLD = 'told'

const undoable = (root: string, title: string, before: string | undefined): void => {
  if (before !== undefined) toast({ title, actions: [{ label: t('common.undo'), run: () => void attempt(() => api.manifest.restore(root, before)) }] })
}

/** The rules the project's agents follow, and everything else they are told before their task. */
export function Manifest({ root, item, head }: ViewProps) {
  const info = useLive(live.manifest.info, root)
  const [finding, setFinding] = useState(false)
  if (!info) return <PageHead>{head}</PageHead>
  const show = (next?: string): void => goTo({ place: 'plan', view: 'manifest', item: next })
  const scope = info.scopes.find(({ id }) => id !== null && id === item) ?? info.scopes[0]!
  const clear = async (): Promise<void> => undoable(root, t('rules.removed'), await attempt(() => api.manifest.clear(root)))
  const isTold = item === TOLD
  return (
    <>
      <PageHead controls={info.in_use && (
        <Menu align="end" trigger={<IconButton icon="ellipsis" tip={t('work.actions')} />}>
          <MenuItem icon="file-text" onClick={() => goTo({ place: 'code', file: '.cosmo/manifest.md' })}>{t('manifest.open_text')}</MenuItem>
          <MenuItem icon="trash" danger onClick={() => void clear()}>{t('rules.remove')}</MenuItem>
        </Menu>
      )}>{head}</PageHead>
      {!info.in_use && !isTold ? <NoManifest root={root} onFind={() => setFinding(true)} onTold={() => show(TOLD)} /> : (
        <div className={shared.split}>
          <nav className={shared.list} aria-label={t('rules.scopes')}>
            {info.in_use && info.scopes.map((one) => (
              <button type="button" key={one.id ?? ''} className={shared.item} aria-current={!isTold && one === scope ? 'page' : undefined} onClick={() => show(one.id ?? undefined)}>
                <Icon name={one.id === null ? 'layers' : 'folder'} /><span className="cut grow">{nameOf(one, info)}</span><small>{active(one)}</small>
              </button>
            ))}
            {info.in_use && <button type="button" className={shared.item} onClick={() => setFinding(true)}><Icon name="plus" /><span className="dim">{t('rules.add_project')}</span></button>}
            <div className={styles.gap} />
            <button type="button" className={shared.item} aria-current={isTold ? 'page' : undefined} onClick={() => show(TOLD)}><Icon name="bot" /><span className="cut">{t('manifest.told')}</span></button>
            {!info.in_use && <button type="button" className={shared.item} onClick={() => show()}><Icon name="scroll-text" /><span className="cut">{t('manifest.choose_rules')}</span></button>}
          </nav>
          <div className={shared.detail}>{isTold ? <Told root={root} /> : <Scope key={scope.id ?? ''} root={root} scope={scope} info={info} onGone={() => show()} />}</div>
        </div>
      )}
      {finding && <FindProjects root={root} onClose={() => setFinding(false)} onAdded={(id) => show(id)} />}
    </>
  )
}

const nameOf = ({ id, name }: ManifestScope, { scopes }: ManifestInfo): string => (id !== null ? name : t(scopes.length > 1 ? 'rules.rest_of_workspace' : 'rules.whole_workspace'))
const active = ({ rules }: ManifestScope): number => Object.values(rules).filter(({ enabled }) => enabled).length

/** The kinds of project to choose from; several can be on. `small`: they were chosen already, so without what each one means. */
export function Presets({ value, small, onChange }: { value: readonly Preset[]; small?: boolean; onChange: (presets: Preset[]) => void }) {
  return (
    <div className={small ? styles.chips : styles.presets} role="group" aria-label={t('rules.preset')}>
      {Preset.all().map((preset) => {
        const on = value.includes(preset)
        return (
          <button type="button" key={preset} aria-pressed={on} className={small ? styles.chip : styles.preset} data-tip={small ? t(`preset.${preset}.desc`) : undefined} onClick={() => onChange(on ? value.filter((one) => one !== preset) : Preset.all().filter((one) => one === preset || value.includes(one)))}>
            <Icon name={ICONS[preset]} size={small ? 14 : 16} /><b className="cut">{t(`preset.${preset}`)}</b>{!small && <small>{t(`preset.${preset}.desc`)}</small>}
          </button>
        )
      })}
    </div>
  )
}

function NoManifest({ root, onFind, onTold }: { root: string; onFind: () => void; onTold: () => void }) {
  const [picked, setPicked] = useState<Preset[]>([])
  const count = libraryFor(picked).filter(({ code }) => picked.some((preset) => Preset.levels(preset).has(code))).length
  return (
    <div className={shared.scroll}>
      <div className={shared.column}>
        <h1 className={styles.title}>{t('manifest.start_title')}</h1>
        <p className={styles.lead}>{t('manifest.start_hint')}</p>
        <Presets value={picked} onChange={setPicked} />
        <div className={shared.foot}>
          <Button kind="primary" disabled={!picked.length} onClick={() => void attempt(() => api.manifest.setPresets(root, null, picked))}>{picked.length ? counted('manifest.use_rules', count) : t('manifest.use')}</Button>
          <Button kind="ghost" onClick={onFind}>{t('manifest.several')}</Button>
          <span className="grow" />
          <Button kind="ghost" onClick={onTold}>{t('manifest.told')}</Button>
        </div>
      </div>
    </div>
  )
}

function Scope({ root, scope, info, onGone }: { root: string; scope: ManifestScope; info: ManifestInfo; onGone: () => void }) {
  const { id, presets, rules } = scope
  const [open, setOpen] = useState<string | null>(null)
  const offered = useMemo(() => libraryFor(presets), [presets])
  const groups = Group.all().map((group) => ({ group, rules: offered.filter((rule) => rule.group === group) })).filter((one) => one.rules.length > 0)
  const change = (code: string, choice: Partial<RuleChoice>): void => void attempt(() => api.manifest.setRule(root, id, code, choice))
  const edit = (next: Partial<Pick<ManifestScope, 'name' | 'paths' | 'note'>>): void => void attempt(() => api.manifest.editProject(root, id!, next))
  const choose = async (next: Preset[]): Promise<void> => undoable(root, t('manifest.rules_set'), await attempt(() => api.manifest.setPresets(root, id, next)))
  const remove = async (): Promise<void> => {
    const before = await attempt(() => api.manifest.removeProject(root, id!))
    undoable(root, t('manifest.project_removed', { name: scope.name }), before)
    if (before !== undefined) onGone()
  }
  return (
    <div className={shared.scroll}>
      <div className={shared.column}>
        <header className={styles.head}><h1 className={styles.title}>{nameOf(scope, info)}</h1>{id !== null && <Button small kind="ghost" onClick={() => void remove()}>{t('rules.remove_project')}</Button>}</header>
        <p className={styles.lead}>{id === null ? (info.platforms.length ? t('rules.platform', { platform: info.platforms.map((platform) => t(`preset.${platform}`)).join(' + ') }) : t('rules.no_platform')) : scope.paths.join(', ')}</p>
        {id !== null && (
          <div className={styles.project}>
            <Labelled label={t('rules.project_name')}><SavedField value={scope.name} onSave={(name) => edit({ name })} /></Labelled>
            <Labelled label={t('rules.project_folder')} hint={t('manifest.folders_hint')}><SavedField className="mono" value={scope.paths.join(', ')} onSave={(paths) => edit({ paths: paths.split(',') })} /></Labelled>
            <Labelled label={t('rules.note')}><SavedArea rows={2} value={scope.note} onSave={(note) => edit({ note })} placeholder={t('rules.note_placeholder')} /></Labelled>
          </div>
        )}
        <Presets small value={presets} onChange={(next) => void choose(next)} />
        {groups.map(({ group, rules: list }) => (
          <section key={group} className={styles.group}>
            <h2>{t(`rules.cat.${group}`)}<span>{list.filter(({ code }) => rules[code]?.enabled).length}/{list.length}</span></h2>
            {list.map((rule) => <RuleRow key={rule.code} rule={rule} choice={rules[rule.code]} open={open === rule.code} onOpen={() => setOpen(open === rule.code ? null : rule.code)} onChange={(choice) => change(rule.code, choice)} />)}
          </section>
        ))}
      </div>
    </div>
  )
}

function RuleRow({ rule, choice, open, onOpen, onChange }: { rule: Rule; choice: RuleChoice | undefined; open: boolean; onOpen: () => void; onChange: (choice: Partial<RuleChoice>) => void }) {
  const on = choice?.enabled ?? false
  const level = choice?.level ?? rule.level
  const title = t(`rule.${rule.code}`)
  return (
    <div className={styles.rule} data-open={open || undefined} data-rule={rule.code}>
      <div className={styles.line}>
        <Switch name={title} on={on} onChange={(enabled) => onChange({ enabled, level })} />
        <button type="button" className={styles.words} aria-expanded={open} onClick={onOpen}><b>{title}</b><small className={open ? undefined : 'cut'}>{t(`rule.${rule.code}.summary`)}</small></button>
        {choice?.note && !open && <span className={styles.has} data-tip={choice.note}><Icon name="sticky-note" size={13} /></span>}
        {on && <Select bare name={t('manifest.level')} value={level} onChange={(next) => onChange({ level: next })} options={[{ value: 'required', label: t('rules.required'), hint: t('rules.required_hint') }, { value: 'recommended', label: t('rules.recommended'), hint: t('rules.recommended_hint') }]} />}
      </div>
      <Fold open={open} className={styles.more}>
        <small className="dim">{t('manifest.word_for_word')}</small>
        <p className="selectable" lang="en">{rule.instructions}</p>
        <SavedArea rows={2} value={choice?.note ?? ''} onSave={(note) => onChange({ note })} placeholder={t('rules.note_placeholder')} aria-label={t('rules.note')} />
      </Fold>
    </div>
  )
}

