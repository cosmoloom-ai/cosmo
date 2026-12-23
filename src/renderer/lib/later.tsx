import { type ComponentType, type ReactNode, useEffect, useState } from 'react'

/**
 * A view whose code is loaded when it is first shown, or before that by `preload`. Until then its place is empty, or has what `meanwhile`
 * makes of its props. `lazy` of React does the same, but keeps a view back for 0.3 s after that; this one shows as soon as it is there.
 */
export function later<P extends object>(load: () => Promise<{ default: ComponentType<P> }>, meanwhile?: (props: P) => ReactNode): ComponentType<P> & { preload: () => void } {
  let Loaded: ComponentType<P> | null = null
  let loading: Promise<ComponentType<P>> | null = null
  const start = (): Promise<ComponentType<P>> => (loading ??= load().then(
    (module) => (Loaded = module.default),
    (error: unknown) => {
      loading = null
      throw error
    }
  ))
  const View = (props: P) => {
    const [Shown, show] = useState<ComponentType<P> | null>(() => Loaded)
    useEffect(() => {
      if (Shown) return
      let isCurrent = true
      start().then(
        (found) => isCurrent && show(() => found),
        // Thrown while drawing: there the view around it catches it.
        (error: unknown) => isCurrent && show(() => {
          throw error
        })
      )
      return () => {
        isCurrent = false
      }
    }, [Shown])
    return Shown ? <Shown {...props} /> : meanwhile?.(props)
  }
  return Object.assign(View, { preload: () => void start().catch(() => {}) })
}
