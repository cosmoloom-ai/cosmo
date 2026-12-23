import { Platform, load } from '../manifest'
import type { Store } from '../store'

interface Info {
  /** What the page is laid out at (for the web what the browser shows of it). */
  size: readonly [width: number, height: number]
  /** What the designer is told beyond the size. */
  brief: string
}

const DEVICES = {
  web: {
    size: [1440, 900],
    brief:
      'a web page or web app shown in a browser (no browser chrome in the page itself). Responsive: designed at 1440 px wide, it must still work down to 375 px (Tailwind `sm:`/`md:`/`lg:` classes); web conventions (top navigation or sidebar, links, URLs per screen)',
  },
  desktop: {
    size: [1280, 800],
    brief:
      "a desktop application's window (native-app conventions: toolbar or sidebar, dense controls, keyboard shortcuts shown in menus and tooltips; no marketing layout, no browser look)",
  },
  tablet: { size: [834, 1112], brief: 'a tablet app (touch: 44×44 px targets, no hover-only affordances, safe areas)' },
  mobile: {
    size: [390, 844],
    brief: 'a phone app (touch: 44×44 px targets, thumb-reachable primary actions, safe areas, platform navigation such as a tab bar or a back button)',
  },
} satisfies Record<string, Info>

/** What a screen is designed for: `desktop` is an application's window, `web` a page in a browser. */
export type Device = keyof typeof DEVICES

export const Device = {
  all: (): Device[] => Object.keys(DEVICES) as Device[],
  fromId: (id: string): Device | null => Device.all().find((d) => d === id) ?? null,
  key: (d: Device): string => `screens.${d}`,
  size: (d: Device): readonly [width: number, height: number] => DEVICES[d].size,
  brief: (d: Device): string => DEVICES[d].brief,
  /** `web, 1440×900`. */
  text: (d: Device): string => `${d}, ${DEVICES[d].size.join('×')}`,
}

/** The device new screens start with: the first platform the manifest names, else the web. */
export function defaultDevice(store: Store): Device {
  const m = load(store)
  return [m, ...m.projects].flatMap((scope) => scope.presets).map(Platform.of).find((p) => p !== null) ?? 'web'
}
