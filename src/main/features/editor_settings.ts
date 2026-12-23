import * as editor_settings from '../../core/editor_settings'
import { DEFAULT_INCLUDE, type EditorSettings, type Formatter, formatterArgv, projectKey } from '../../core/editor_settings'
import { snapshot } from '../ipc/live'

/** The code editor's settings (`editor.json`), and the formatter of each project. */
export const editorSettingsFeature = () => ({
  call: {
    set: (change: Partial<Omit<EditorSettings, 'formatters'>>): void => editor_settings.update((settings) => void Object.assign(settings, change)),
    /** Without a command the project has none. Without files it formats what such programs usually do. */
    setFormatter(root: string, { command, include }: Formatter): void {
      if (command.trim()) formatterArgv(command, '', '')
      editor_settings.update((settings) => {
        const { [projectKey(root)]: _old, ...others } = settings.formatters
        settings.formatters = command.trim() ? { ...others, [projectKey(root)]: { command: command.trim(), include: include.length ? include : [DEFAULT_INCLUDE] } } : others
      })
    }
  },
  live: {
    all: snapshot<'all', Readonly<EditorSettings>>(() => editor_settings.get(), (_key, changed) => editor_settings.onChange(changed)),
    formatter: snapshot<string, Formatter>((root) => editor_settings.EditorSettings.formatter(editor_settings.get(), root) ?? { command: '', include: [DEFAULT_INCLUDE] }, (_root, changed) => editor_settings.onChange(changed))
  }
})
