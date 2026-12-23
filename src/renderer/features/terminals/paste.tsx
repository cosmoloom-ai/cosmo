import { type ReactNode, useState } from 'react'
import type { TerminalKey } from '../../../shared/terminals'
import { Button } from '../../kit/button'
import { Dialog } from '../../kit/dialog'
import { attempt } from '../../kit/toasts'
import { t } from '../../lib/i18n'
import { api } from '../../lib/ipc'
import { givePictures } from './pictures'
import styles from './terminal.module.css'
import type { Screen } from './view/screen'

const CTRL_V = '\x16'
/** Lines of a paste the question shows. */
const SHOWN = 12

interface Paste {
  /** What was copied or dropped. */
  take(data: DataTransfer): void
  /** What the clipboard has. */
  fromClipboard(): void
  question: ReactNode
}

/** The ways things get into a terminal: text, with a question when a program would run its lines one by one, files as their paths, pictures. */
export function usePaste(at: TerminalKey, screen: () => Screen | null, hasAgent: boolean): Paste {
  const [asked, ask] = useState<string | null>(null)
  const send = (text: string): void => void attempt(() => api.terminals.paste(at, text))

  const text = (pasted: string): void => {
    if (!pasted) return
    // A program with bracketed paste sees that it is pasted and runs nothing by itself.
    if (/\r|\n/.test(pasted.trimEnd()) && !screen()?.terminal.modes.bracketedPasteMode) ask(pasted)
    else send(pasted)
  }
  const files = async (paths: string[]): Promise<void> => {
    await attempt(() => api.terminals.pasteFiles(at, paths))
    givePictures(`${at.root} ${at.id}`, paths)
  }
  const picture = async (bytes: Blob): Promise<void> => {
    // An agent reads the clipboard itself when it gets the key.
    if (hasAgent) return void api.terminals.input(at, CTRL_V)
    const kept = await attempt(async () => api.terminals.keepPicture(at, new Uint8Array(await bytes.arrayBuffer()), bytes.type.replace('image/', '')))
    if (kept) await files([kept])
  }
  return {
    take(data) {
      const paths = [...data.files].map((file) => window.cosmo.pathOf(file)).filter(Boolean)
      const [first] = data.files
      if (paths.length) void files(paths)
      else if (data.getData('text/plain')) text(data.getData('text/plain'))
      else if (first?.type.startsWith('image/')) void picture(first)
    },
    fromClipboard: () => void attempt(async () => {
      const copied = await navigator.clipboard.readText()
      if (copied) return text(copied)
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((name) => name.startsWith('image/'))
        if (type) return picture(await item.getType(type))
      }
    }),
    question: asked !== null && <Lines text={asked} onClose={() => ask(null)} onPaste={(chosen) => {
      ask(null)
      send(chosen)
    }} />
  }
}

function Lines({ text, onPaste, onClose }: { text: string; onPaste: (text: string) => void; onClose: () => void }) {
  const lines = text.trimEnd().split(/\r\n|\r|\n/)
  return (
    <Dialog
      question title={t('term.paste_title', { n: lines.length })} icon="clipboard-paste" width={520} onClose={onClose}
      footer={<>
        <Button kind="ghost" className="start" onClick={() => onPaste(lines.map((line) => line.trim()).filter(Boolean).join(' '))}>{t('term.paste_one')}</Button>
        <Button kind="ghost" onClick={onClose}>{t('common.cancel')}</Button>
        <Button kind="primary" autoFocus onClick={() => onPaste(text)}>{t('term.paste_all')}</Button>
      </>}
    >
      <p className="dim">{t('term.paste_text')}</p>
      <pre className={styles.lines}>{lines.slice(0, SHOWN).join('\n')}{lines.length > SHOWN && '\n…'}</pre>
    </Dialog>
  )
}
