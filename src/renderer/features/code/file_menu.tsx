import { useEffect, useState } from 'react'
import type { EditorSettings } from '../../../core/editor_settings'
import { MenuItem, MenuLine, SubMenu } from '../../kit/menu'
import { attempt, toast } from '../../kit/toasts'
import { useKeys } from '../../lib/commands'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { usePrefs } from '../../lib/prefs'

type Editors = { id: string; label: string }[]
let known: Promise<Editors> | null = null

/** The editors on this computer that the user wants to see. */
export function useEditors(): Editors {
  const [found, setFound] = useState<Editors>([])
  const wanted = usePrefs((prefs) => prefs.sidebar.open_in)
  useEffect(() => {
    let isCurrent = true
    void (known ??= api.files.editors()).then((editors) => isCurrent && setFound(editors), () => {
      known = null
    })
    return () => {
      isCurrent = false
    }
  }, [])
  return wanted.length ? found.filter(({ id }) => wanted.includes(id)) : found
}

export const revealLabel = (): string => t({ darwin: 'code.reveal_finder', win32: 'code.reveal_explorer' }[window.cosmo.platform as string] ?? 'code.reveal_folder')

export async function copyRelativePath(path: string): Promise<void> {
  await navigator.clipboard.writeText(path)
  toast({ title: t('code.path_copied'), detail: path, tone: 'ok' })
}

/** What can be done with where a file is: the end of every menu about a file. */
export function PlaceItems({ root, path }: { root: string; path: string }) {
  const editors = useEditors()
  const keys = useKeys('editor.copyRelativePath')
  return (
    <>
      <MenuItem icon="copy" onClick={() => void attempt(async () => {
        await api.files.copyPath(root, path)
        toast({ title: t('code.path_copied'), tone: 'ok' })
      })}>{t('code.copy_path')}</MenuItem>
      <MenuItem icon="copy" trail={keys} onClick={() => void attempt(() => copyRelativePath(path))}>{t('code.copy_relative_path')}</MenuItem>
      <MenuItem icon="folder-open" onClick={() => void attempt(() => api.files.reveal(root, path))}>{revealLabel()}</MenuItem>
      {editors.length > 0 && <SubMenu icon="external-link" label={t('code.open_external')}>{editors.map(({ id, label }) => <MenuItem key={id} onClick={() => void attempt(() => api.files.openIn(root, path, id))}>{label}</MenuItem>)}</SubMenu>}
    </>
  )
}

/** The editor's settings, where they are used. */
export function EditorItems({ settings, onFormatter }: { settings: Readonly<EditorSettings>; onFormatter: () => void }) {
  const wrapKeys = useKeys('editor.toggleWordWrap')
  const set = (change: Partial<Omit<EditorSettings, 'formatters'>>) => () => void attempt(() => api.editorSettings.set(change))
  return (
    <>
      <MenuItem icon="corner-down-right" checked={settings.word_wrap} trail={wrapKeys} onClick={set({ word_wrap: !settings.word_wrap })}>{t('code.word_wrap')}</MenuItem>
      <MenuItem icon="git-commit-horizontal" checked={settings.inline_blame} onClick={set({ inline_blame: !settings.inline_blame })}>{t('code.show_blame')}</MenuItem>
      <MenuItem icon="text-cursor" checked={settings.insert_final_newline} onClick={set({ insert_final_newline: !settings.insert_final_newline })}>{t('code.final_newline')}</MenuItem>
      <MenuItem icon="wand-sparkles" checked={settings.format_on_save} onClick={set({ format_on_save: !settings.format_on_save })}>{t('code.format_on_save')}</MenuItem>
      <MenuItem icon="settings" onClick={onFormatter}>{t('code.formatter')}</MenuItem>
      <MenuLine />
    </>
  )
}
