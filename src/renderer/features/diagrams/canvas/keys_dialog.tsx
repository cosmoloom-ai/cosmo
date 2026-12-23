import { Dialog } from '../../../kit/dialog'
import { Kbd } from '../../../kit/text'
import { MAC } from '../../../lib/commands'
import { t } from '../../../lib/i18n'
import styles from './dialogs.module.css'

const mod = MAC ? '⌘' : 'Ctrl '
const shift = MAC ? '⇧' : 'Shift '
const alt = MAC ? '⌥' : 'Alt '

const GROUPS: readonly { title: string; keys: readonly (readonly [name: string, ...keys: string[]])[] }[] = [
  { title: 'diagrams.keys_tools', keys: [['tool_select', 'V'], ['tool_hand', 'H', 'Space'], ['tool_connect', 'C'], ['tool_note', 'M'], ['add', 'A'], ['inspector', 'I'], ['ask_agent', '/']] },
  { title: 'diagrams.keys_view', keys: [['zoom_in', '+'], ['zoom_out', '−'], ['key_full', '0'], ['fit', `${shift}1`], ['key_fit_selection', `${shift}2`]] },
  { title: 'diagrams.keys_select', keys: [['key_step', 'Tab', `${shift}Tab`], ['key_walk', `${alt}↑↓←→`], ['select_all', `${mod}A`], ['key_clear', 'Esc']] },
  {
    title: 'diagrams.keys_edit',
    keys: [
      ['edit_label', MAC ? '↩' : 'Enter', 'F2'], ['key_nudge', '↑↓←→', `${shift}↑↓←→`], ['duplicate', `${mod}D`], ['key_copy', `${mod}C`, `${mod}X`, `${mod}V`], ['group', `${mod}G`], ['ungroup', MAC ? '⇧⌘G' : 'Ctrl Shift G'],
      ['align', `${alt}A H D W V S`], ['key_distribute', `${alt}${shift}H`, `${alt}${shift}V`], ['undo', `${mod}Z`], ['redo', MAC ? '⇧⌘Z' : 'Ctrl Y'], ['key_delete', MAC ? '⌫' : 'Del']
    ]
  }
]

/** Every key of the canvas. */
export function KeysDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title={t('diagrams.keys')} icon="keyboard" width={640} onClose={onClose}>
      <div className={styles.keys}>
        {GROUPS.map(({ title, keys }) => (
          <section key={title}>
            <h3>{t(title)}</h3>
            {keys.map(([name, ...all]) => <div key={name}><span className="cut">{t(`diagrams.${name}`)}</span>{all.map((one) => <Kbd key={one}>{one}</Kbd>)}</div>)}
          </section>
        ))}
      </div>
    </Dialog>
  )
}
