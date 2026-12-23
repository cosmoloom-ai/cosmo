declare global {
  interface Window {
    queryLocalFonts?: () => Promise<{ family: string }[]>
  }
}

/** Wide and narrow letters: in a font for terminals they are all as wide. */
const LETTERS = ['i', 'M', 'W', '.', '0']
/** Fonts looked at before the window gets to draw again. */
const AT_ONCE = 40

let found: Promise<string[]> | null = null

/** The installed fonts with letters of one width, by name. They are looked for once. */
export const monospaceFonts = (): Promise<string[]> => (found ??= look().catch((error: unknown) => {
  // Asked again the next time.
  found = null
  throw error
}))

async function look(): Promise<string[]> {
  const families = [...new Set((await window.queryLocalFonts?.() ?? []).map(({ family }) => family))].filter((family) => !family.startsWith('.'))
  const pen = document.createElement('canvas').getContext('2d')!
  const fixed: string[] = []
  for (const [i, family] of families.entries()) {
    if (i % AT_ONCE === AT_ONCE - 1) await new Promise((resolve) => setTimeout(resolve))
    pen.font = `20px ${JSON.stringify(family)}, serif`
    const [first, ...others] = LETTERS.map((letter) => pen.measureText(letter).width)
    if (first && others.every((width) => Math.abs(width - first) < 0.05)) fixed.push(family)
  }
  return fixed.sort((a, b) => a.localeCompare(b))
}
