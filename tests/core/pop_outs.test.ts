import { describe, expect, it } from 'vitest'
import { onScreens, popKey } from '../../src/shared/pop_outs'

const LAPTOP = { x: 0, y: 25, width: 1440, height: 875 }
const BESIDE = { x: 1440, y: 0, width: 1920, height: 1080 }

describe('where a window of its own goes', () => {
  it('stays where it was while a screen shows its head', () => {
    const there = { x: 1600, y: 100, width: 800, height: 600 }
    expect(onScreens(there, [LAPTOP, BESIDE])).toEqual(there)
    // Partly outside is where the user put it.
    const aside = { x: 1300, y: 500, width: 800, height: 600 }
    expect(onScreens(aside, [LAPTOP])).toEqual(aside)
  })
  it('comes to the first screen when its own is gone, no larger than that', () => {
    expect(onScreens({ x: 1600, y: 100, width: 800, height: 600 }, [LAPTOP])).toEqual({ x: 320, y: 163, width: 800, height: 600 })
    expect(onScreens({ x: 1600, y: 100, width: 1900, height: 1000 }, [LAPTOP])).toEqual(LAPTOP)
    expect(onScreens({ x: 100, y: -700, width: 800, height: 600 }, [LAPTOP]).y).toBeGreaterThanOrEqual(LAPTOP.y)
  })
})

it('knows which pages can have a window', () => {
  expect(popKey('/a', { place: 'code' })).toBeNull()
  expect(popKey('/a', { place: 'git' } as never)).toBeNull()
  expect(popKey('/a', { place: 'design', view: 'screens' })).toBeNull()
  // Saved by a version that had other pages.
  expect(popKey('/a', { place: 'plan', view: 'diagrams', item: 'x' } as never)).toBeNull()
  expect(popKey('/a', { place: 'terminals', shell: null })).not.toBe(popKey('/a', { place: 'terminals', shell: 't1' }))
  // The line in a file is no other page.
  expect(popKey('/a', { place: 'code', file: 'x.ts', line: 4 })).toBe(popKey('/a', { place: 'code', file: 'x.ts' }))
})
