import { isMoving } from './leave'

/** What takes a click by itself. All else that does has the pointer's hand: a card, a row, a message. */
const BUTTONS = 'button, select, summary, a[href], [role="tab"], [role="option"], [role="treeitem"]'
/** Where a press writes, or goes to what the label belongs to. */
const FIELDS = 'input, textarea, label, [contenteditable="true"]'
/** Too small for a wave: it goes round them. */
const SMALL = '[role="switch"], [role="checkbox"]'
/** What is drawn has no ground that a wave could go over. */
const DRAWN = 'canvas, .xterm'

/** What is pressed with `target`; null when that is nothing, or a wave has no place there. */
function pressable(target: Element): HTMLElement | null {
  const nearest = target.closest<HTMLElement>(`${BUTTONS}, ${FIELDS}`)
  let found = nearest?.matches(FIELDS) ? nearest.querySelector<HTMLElement>(SMALL) : nearest
  if (!nearest && !target.closest(DRAWN)) {
    // The hand is inherited: it begins at what takes the click.
    for (let at: Element | null = target; at && getComputedStyle(at).cursor === 'pointer'; at = at.parentElement) found = at as HTMLElement
  }
  return found && !found.matches(':disabled, [aria-disabled="true"]') && getComputedStyle(found).display !== 'inline' ? found : null
}

const WAVE = 'wave'

/**
 * From where it is pressed a wave goes over the ground of a button, below its words, and fades once it is let go. It is only painted: nothing
 * is put into the button, whose own rules count what is in it, and with the button the wave is gone, too. A picture would hide it: what is
 * marked with `data-wave`, the button or the picture in it, has the wave over all that is in it (`base.css`).
 */
function press(button: HTMLElement, at?: { x: number; y: number }): void {
  const over = button.matches('[data-wave]') ? button : button.querySelector<HTMLElement>('[data-wave]')
  const ground = over ?? button
  const isSmall = button.matches(SMALL)
  // Of a switch it is the knob.
  const kind = { id: WAVE, ...((over || button.matches('[role="switch"]')) && { pseudoElement: '::after' }), fill: 'forwards' } as const
  const { left, top, width, height } = ground.getBoundingClientRect()
  const [x, y] = at ? [at.x - left, at.y - top] : [width / 2, height / 2]
  const reach = Math.ceil(Math.hypot(Math.max(x, width - x), Math.max(y, height - y)))
  for (const last of ground.getAnimations({ subtree: true })) if (last.id === WAVE) last.cancel()
  const ink = 'calc(var(--wave-ink) * 1%), transparent)'
  const look = isSmall ? { boxShadow: `0 0 0 var(--wave-reach) color-mix(in srgb, var(--fg) ${ink}`, composite: 'add' as const } : {
    backgroundImage: `radial-gradient(circle at ${x}px ${y}px, color-mix(in srgb, currentColor ${ink} var(--wave-reach), transparent calc(var(--wave-reach) + 1px))`,
    backgroundOrigin: 'border-box', backgroundPosition: '0 0', backgroundRepeat: 'no-repeat', backgroundSize: 'auto'
  }
  const [from, to] = isSmall ? [0, 10] : [reach / 5, reach]
  const spread = ground.animate([{ ...look, '--wave-reach': `${from}px` }, { ...look, '--wave-reach': `${to}px` }], { ...kind, duration: 280, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  const released = new AbortController()
  const go = async (): Promise<void> => {
    released.abort()
    // A short press shows the whole wave, too. It is cut off when the button is pressed again.
    if (!(await spread.finished.catch(() => null))) return
    const fade = ground.animate([{}, { '--wave-ink': 0 }], { ...kind, duration: 200 })
    fade.onfinish = () => {
      spread.cancel()
      fade.cancel()
    }
  }
  // Wherever it is let go; a drag and a menu end the press as well, and so does another window.
  for (const end of ['pointerup', 'pointercancel', 'contextmenu', 'keyup']) window.addEventListener(end, () => void go(), { signal: released.signal, capture: true })
  window.addEventListener('blur', () => void go(), { signal: released.signal })
}

/** All that can be pressed shows where it is pressed, by the pointer or a key. */
export function installRipples(): void {
  document.addEventListener('pointerdown', ({ target, button, clientX, clientY }) => {
    const pressed = button === 0 && isMoving() && pressable(target as Element)
    if (pressed) press(pressed, { x: clientX, y: clientY })
  }, { capture: true, passive: true })
  document.addEventListener('keydown', ({ target, key, repeat }) => {
    if ((key !== 'Enter' && key !== ' ') || repeat || !isMoving()) return
    const pressed = pressable(target as Element)
    if (pressed === target) press(pressed as HTMLElement)
  }, true)
}
