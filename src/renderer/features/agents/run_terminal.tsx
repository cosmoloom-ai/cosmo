import '@xterm/xterm/css/xterm.css'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { type ITheme, Terminal } from '@xterm/xterm'
import { useEffect, useRef } from 'react'
import { TerminalView } from '../../../core/vt/view'
import { RUN_SIZE } from '../../../shared/agents'
import { terminalColors } from '../../../shared/theme'
import { api, follow, live } from '../../lib/ipc'
import { currentTheme, onTheme } from '../../lib/theme'
import styles from './run.module.css'

const [COLS, ROWS] = RUN_SIZE

const colors = (): ITheme => {
  const { colors, dark } = currentTheme()
  return terminalColors(colors, dark)
}

/** The screen of a command of an agent (`AgentRun`). It has the keyboard, as the command may ask something. */
export function RunTerminal({ id, name }: { id: string; name: string }) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const terminal = new Terminal({ cols: COLS, rows: ROWS, fontFamily: getComputedStyle(document.body).getPropertyValue('--mono'), fontSize: 12, lineHeight: 1.3, theme: colors(), allowProposedApi: true, scrollback: 1000 })
    terminal.loadAddon(new Unicode11Addon())
    terminal.open(box.current!)
    const view = new TerminalView(terminal, {
      images: false, cellSize: () => [8, 16], imagesChanged: () => {},
      input: (data, binary) => void api.agents.runInput(id, binary ? Uint8Array.from(data, (char) => char.charCodeAt(0)) : data).catch(() => {})
    })
    const stops = [
      follow(live.agents.runScreen, id, (update) => {
        if (!('patch' in update)) return
        const message = update.patch
        view.show(message, 'seq' in message ? () => void api.agents.runSeen(id, message.seq) : undefined)
      }),
      onTheme(() => { terminal.options.theme = colors() })
    ]
    terminal.focus()
    return () => {
      for (const stop of stops) stop()
      terminal.dispose()
    }
  }, [id])
  return <div ref={box} className={styles.terminal} role="group" aria-label={name} />
}
