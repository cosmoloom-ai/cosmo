/** What a page tells about one of its elements. This function runs in the page, as text: it can use nothing from outside of itself. */
export interface Described {
  selector: string
  tag: string
  text: string
  rect: { x: number; y: number; width: number; height: number }
  styles: Record<string, string>
  components: string[]
  /** Places the framework's development build wrote down. */
  places: { file: string; line: number | null; column: number | null }[]
  /** A stack that leads to where the element was made. */
  stack: string
}

export function describe(this: Element): Described {
  const element = this.nodeType === 1 ? this : this.parentElement!
  const one = (text: string, most: number): string => {
    const flat = text.replace(/\s+/g, ' ').trim()
    return flat.length > most ? `${flat.slice(0, most)}…` : flat
  }

  const selector = (): string => {
    const only = (text: string): boolean => {
      try {
        const root = element.getRootNode() as Document
        return root.querySelectorAll(text).length === 1
      } catch {
        return false
      }
    }
    // An id or a class with many digits was made by a tool and is another one tomorrow.
    const isMade = (name: string): boolean => /\d{3,}|^:r|^radix-|^css-|^sc-|__[A-Za-z0-9_-]{5,}$|^_[A-Za-z0-9]+_/.test(name)
    const path: string[] = []
    for (let at: Element | null = element; at; at = at.parentElement) {
      const tag = at.tagName.toLowerCase()
      const test = ['data-testid', 'data-test', 'data-cy'].map((name) => [name, at!.getAttribute(name)] as const).find(([, value]) => value)
      const classes = [...at.classList].filter((name) => !isMade(name)).slice(0, 2).map((name) => `.${CSS.escape(name)}`).join('')
      const alike = at.parentElement ? [...at.parentElement.children].filter((other) => other.tagName === at!.tagName) : []
      const place = alike.length > 1 ? `:nth-of-type(${alike.indexOf(at) + 1})` : ''
      const sure = at.id && !isMade(at.id) ? `#${CSS.escape(at.id)}` : test ? `[${test[0]}="${CSS.escape(test[1]!)}"]` : null
      if (sure) return [sure, ...path].join(' > ')
      const whole = [`${tag}${classes}`, ...path].join(' > ')
      if (only(whole)) return whole
      path.unshift(`${tag}${classes}${place}`)
      const counted = path.join(' > ')
      if (only(counted)) return counted
    }
    return path.join(' > ')
  }

  const styles = (): Record<string, string> => {
    const css = getComputedStyle(element)
    const plain: Record<string, RegExp> = {
      display: /^(block|inline)$/, position: /^static$/, 'flex-direction': /^row$/, 'justify-content': /^normal$/, 'align-items': /^normal$/, gap: /^normal$/, margin: /^0px$/, padding: /^0px$/,
      'background-color': /^(rgba\(0, 0, 0, 0\)|transparent)$/, 'background-image': /^none$/, border: /^0px /, 'border-radius': /^0px$/, 'box-shadow': /^none$/, opacity: /^1$/, 'text-align': /^(start|left)$/,
      'text-transform': /^none$/, 'letter-spacing': /^normal$/, overflow: /^visible$/, 'z-index': /^auto$/, transform: /^none$/
    }
    const found: Record<string, string> = {}
    for (const name of ['color', 'font-size', 'font-weight', 'font-family', 'line-height', ...Object.keys(plain)]) {
      const value = one(css.getPropertyValue(name), 120)
      if (value && !plain[name]?.test(value)) found[name] = value
    }
    if (!css.display.includes('flex') && !css.display.includes('grid')) for (const name of ['flex-direction', 'justify-content', 'align-items', 'gap']) delete found[name]
    return found
  }

  const components: string[] = []
  const places: Described['places'] = []
  let stack = ''
  const place = (file: unknown, line: unknown, column: unknown): void => {
    if (typeof file === 'string' && file) places.push({ file, line: Number(line) || null, column: Number(column) || null })
  }
  type Loose = Record<string, any>
  const own = (at: Element, start: string): Loose | null => {
    const key = Object.keys(at).find((name) => name.startsWith(start))
    return key ? (at as unknown as Loose)[key] : null
  }
  /** The names of a chain of components, the nearest last. */
  const chain = (first: Loose | null | undefined, up: (at: Loose) => Loose | null | undefined, name: (at: Loose) => unknown): void => {
    for (let at = first, n = 0; at && n < 200 && components.length < 5; at = up(at), n++) {
      const text = name(at)
      if (typeof text === 'string' && /^[\w$.-]{1,60}$/.test(text) && components[0] !== text) components.unshift(text)
    }
  }

  const told = element.closest('[data-v-inspector], [data-astro-source-file], [data-source-file]')
  const inspector = told?.getAttribute('data-v-inspector')?.split(':')
  if (inspector) place(inspector[0], inspector[1], inspector[2])
  else if (told) {
    const [line, column] = (told.getAttribute('data-astro-source-loc') ?? told.getAttribute('data-source-line') ?? '').split(':')
    place(told.getAttribute('data-astro-source-file') ?? told.getAttribute('data-source-file'), line, column)
  }
  for (let at: Element | null = element; at; at = at.parentElement) {
    const fiber = own(at, '__reactFiber$') ?? own(at, '__reactInternalInstance$')
    if (fiber) {
      const nameOf = (type: any): unknown => (typeof type === 'function' ? type.displayName || type.name : type && typeof type === 'object' ? type.displayName || nameOf(type.render ?? type.type) : null)
      chain(fiber, (f) => f.return, (f) => nameOf(f.type))
      for (let f: Loose | null = fiber, n = 0; f && n < 4 && !stack; f = f.return, n++) {
        if (f._debugSource) place(f._debugSource.fileName, f._debugSource.lineNumber, f._debugSource.columnNumber)
        // The page that is made on the server has a list of calls instead of a stack.
        if (f._debugStack) stack = String(f._debugStack.stack ?? '')
      }
      break
    }
    const vue = (at as unknown as Loose).__vueParentComponent
    if (vue) {
      chain(vue, (c) => c.parent, (c) => c.type?.name ?? c.type?.__name ?? c.type?.__file?.match(/([^/\\]+)\.vue$/)?.[1])
      place(vue.type?.__file, null, null)
      break
    }
    const older = (at as unknown as Loose).__vue__
    if (older) {
      chain(older, (c) => c.$parent, (c) => c.$options?.name ?? c.$options?._componentTag ?? c.$options?.__file?.match(/([^/\\]+)\.vue$/)?.[1])
      place(older.$options?.__file, null, null)
      break
    }
    const svelte = (at as unknown as Loose).__svelte_meta?.loc
    if (svelte) {
      // Older versions count lines from 0; they are the ones that also say the place as one number.
      place(svelte.file, svelte.char === undefined ? svelte.line : svelte.line + 1, svelte.column)
      const name = String(svelte.file ?? '').match(/([^/\\]+)\.svelte$/)?.[1]
      if (name) components.unshift(name)
      break
    }
  }

  const box = element.getBoundingClientRect()
  const label = element.getAttribute('aria-label') ?? element.getAttribute('alt') ?? element.getAttribute('placeholder') ?? ''
  return {
    selector: selector(), tag: one((element.cloneNode(false) as Element).outerHTML.replace(/<\/[^>]+>$/, ''), 200), text: one((element as HTMLElement).innerText ?? element.textContent ?? '', 160) || one(label, 160),
    rect: { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }, styles: styles(), components, places, stack
  }
}
