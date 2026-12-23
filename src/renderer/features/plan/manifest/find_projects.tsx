import { useEffect, useState } from 'react'
import type { FoundProject } from '../../../../shared/manifest'
import type { Preset } from '../../../../core/manifest/catalog'
import { Button } from '../../../kit/button'
import { CheckBox } from '../../../kit/choice'
import { Dialog } from '../../../kit/dialog'
import { Field, Labelled } from '../../../kit/field'
import { WorkingDots } from '../../../kit/status'
import { attempt } from '../../../kit/toasts'
import { t } from '../../../lib/i18n'
import { api } from '../../../lib/ipc'
import { counted } from '../overview/names'
import { Presets } from './manifest'
import styles from './manifest.module.css'

/** Gives folders of the workspace rules of their own: those that look like projects, or one the user names. */
export function FindProjects({ root, onClose, onAdded }: { root: string; onClose: () => void; onAdded: (id: string | undefined) => void }) {
  const [found, setFound] = useState<FoundProject[] | null>(null)
  const [off, setOff] = useState<ReadonlySet<string>>(new Set())
  const [own, setOwn] = useState(false)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [presets, setPresets] = useState<Preset[]>([])
  useEffect(() => {
    let gone = false
    void attempt(() => api.manifest.find(root)).then((list) => {
      if (gone) return
      setFound(list ?? [])
      if (!list?.length) setOwn(true)
    })
    return () => {
      gone = true
    }
  }, [root])
  const chosen = (found ?? []).filter(({ path }) => !off.has(path))
  const mine = own && folder.trim() ? [{ name: name.trim() || folder.trim().split('/').filter(Boolean).at(-1)!, path: folder.trim(), presets }] : []
  const count = chosen.length + mine.length
  const add = async (): Promise<void> => {
    const ids = await attempt(() => api.manifest.addProjects(root, [...chosen.map(({ name: called, path, presets: kinds }) => ({ name: called, path, presets: kinds })), ...mine]))
    if (!ids) return
    onClose()
    onAdded(ids[0])
  }
  return (
    <Dialog
      title={t('manifest.projects_title')} width={620} onClose={onClose}
      footer={<><Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button><Button kind="primary" disabled={!count} onClick={() => void add()}>{count ? counted('manifest.add_projects', count) : t('rules.add')}</Button></>}
    >
      <div className="col gap12">
        <p className="dim">{t('manifest.projects_hint')}</p>
        {!found && <WorkingDots />}
        {found?.map((project) => (
          <CheckBox key={project.path} on={!off.has(project.path)} onChange={(on) => setOff((all) => new Set(on ? [...all].filter((one) => one !== project.path) : [...all, project.path]))}>
            <span className={styles.found}><b>{project.name}</b><code>{project.path}</code><small className="cut">{project.presets.map((preset) => t(`preset.${preset}`)).join(', ')} · {project.markers.join(', ')}</small></span>
          </CheckBox>
        ))}
        {found?.length === 0 && <p>{t('rules.no_projects_found')}</p>}
        {found && !own && <Button kind="ghost" icon="plus" className={styles.other} onClick={() => setOwn(true)}>{t('manifest.other_folder')}</Button>}
        {own && (
          <div className={styles.project}>
            <Labelled label={t('rules.project_folder')}><Field autoFocus className="mono" value={folder} onChange={setFolder} placeholder="apps/web" /></Labelled>
            <Labelled label={t('rules.project_name')}><Field value={name} onChange={setName} placeholder={folder.split('/').filter(Boolean).at(-1)} /></Labelled>
            <Presets value={presets} onChange={setPresets} />
          </div>
        )}
      </div>
    </Dialog>
  )
}
