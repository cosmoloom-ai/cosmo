import type { Terminal } from '@xterm/xterm'
import { currentTheme } from '../../../lib/theme'
import { type Cell, rowsBetween } from './cells'
import { cellSize } from './inside'
import type { Match } from './search'

/** Marks over the text of a terminal: what was found, and the cursor of copy mode. */
export class Marks {
  matches: readonly Match[] = []
  current: Match | null = null
  cursor: Cell | null = null
  private canvas: HTMLCanvasElement | null = null
  private queued = 0

  constructor(private readonly terminal: Terminal) {
    terminal.onRender(() => {
      if (this.canvas) this.draw()
    })
  }

  /** Something of it changed. */
  readonly update = (): void => {
    if (!this.canvas) {
      this.canvas = document.createElement('canvas')
      this.canvas.dataset.marks = ''
      this.canvas.style.cssText = 'position: absolute; left: 0; top: 0; z-index: 3; pointer-events: none'
      this.terminal.element!.querySelector('.xterm-screen')!.append(this.canvas)
    }
    this.queued ||= requestAnimationFrame(() => {
      this.queued = 0
      this.draw()
    })
  }

  dispose(): void {
    cancelAnimationFrame(this.queued)
    this.canvas?.remove()
  }

  private draw(): void {
    const { terminal, matches, current, cursor } = this
    const canvas = this.canvas!
    const [width, height] = cellSize(terminal)
    const [w, h] = [Math.round(terminal.cols * width), Math.round(terminal.rows * height)]
    if (canvas.width !== w * devicePixelRatio || canvas.height !== h * devicePixelRatio) {
      canvas.width = w * devicePixelRatio
      canvas.height = h * devicePixelRatio
      canvas.style.width = `${w}px`
      canvas.style.height = `${h}px`
    }
    const context = canvas.getContext('2d')!
    context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
    context.clearRect(0, 0, w, h)
    const { colors } = currentTheme()
    const top = terminal.buffer.active.viewportY
    const mark = ({ from, to }: Match, color: string, opacity: number, line: boolean): void => {
      for (const { y, from: left, to: right } of rowsBetween(from, to, terminal.cols)) {
        if (y < top || y >= top + terminal.rows) continue
        const box = [left * width, (y - top) * height, (right - left + 1) * width, height] as const
        context.globalAlpha = opacity
        context.fillStyle = color
        context.fillRect(...box)
        if (!line) continue
        context.globalAlpha = 1
        context.strokeStyle = color
        context.strokeRect(box[0] + 0.5, box[1] + 0.5, box[2] - 1, box[3] - 1)
      }
    }
    // The newest is first, so those above the screen are all behind the first one of them.
    for (const match of matches) {
      if (match.to[1] < top) break
      if (match !== current && match.from[1] < top + terminal.rows) mark(match, colors.wait, 0.28, false)
    }
    if (current) mark(current, colors.accent, 0.4, true)
    if (cursor) mark({ from: cursor, to: cursor }, colors.accent, 0.55, true)
  }
}
