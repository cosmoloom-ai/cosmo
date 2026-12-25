/** Things of a radio network and of a laboratory as small pictures, each on a grid of its own. Path data with absolute commands. */

import type { Ink } from './scene/types'
import type { Layer, Symbol } from './symbols'

// ---- shapes ----------------------------------------------------------------

const num = (v: number): string => String(Math.round(v * 10) / 10)
type Point = readonly [x: number, y: number]

const run = (points: readonly Point[]): string => `M${points.map(([x, y]) => `${num(x)} ${num(y)}`).join('L')}`
const poly = (...points: Point[]): string => `${run(points)}Z`
const oval = (x: number, y: number, rx: number, ry = rx): string => `M${num(x - rx)} ${num(y)}A${rx} ${ry} 0 1 0 ${num(x + rx)} ${num(y)}A${rx} ${ry} 0 1 0 ${num(x - rx)} ${num(y)}Z`
const slab = (x: number, y: number, w: number, h: number, r = 3): string =>
  `M${x + r} ${y}H${x + w - r}Q${x + w} ${y} ${x + w} ${y + r}V${y + h - r}Q${x + w} ${y + h} ${x + w - r} ${y + h}H${x + r}Q${x} ${y + h} ${x} ${y + h - r}V${y + r}Q${x} ${y} ${x + r} ${y}Z`
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

/** Points and curves turned around 0, 0 and moved to a place; for M, L, Q, C and Z. */
const turned = (d: string, degrees: number, [cx, cy]: Point): string => {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]
  return d.replaceAll(/(-?[\d.]+) (-?[\d.]+)/g, (_, x: string, y: string) => `${num(cx + Number(x) * cos - Number(y) * sin)} ${num(cy + Number(x) * sin + Number(y) * cos)}`)
}

/** A place in a room seen from above a corner: `u` runs down to the right, `v` up to the right, `z` up. */
const room = (x: number, y: number) => (u: number, v: number, z: number): Point => [x + 0.866 * (u + v), y + 0.5 * (u - v) - z]

/** Waves that leave a place, to the right or to the left of it. */
const waves = (x: number, y: number, side: 1 | -1, ...radii: number[]): string =>
  radii.map((r) => `M${num(x + side * r * 0.7)} ${num(y - r * 0.7)}A${r} ${r} 0 0 ${side > 0 ? 1 : 0} ${num(x + side * r * 0.7)} ${num(y + r * 0.7)}`).join('')

const face = (color: Ink, alpha: number, d: string): Layer => ({ d, fill: [color, alpha], line: color })
const pen = (d: string, color: Ink = 'fg2', width = 1.3): Layer => ({ d, line: color, width })
const spot = (d: string, color: Ink = 'fg2', alpha = 1): Layer => ({ d, fill: [color, alpha] })

// ---- a radio network -------------------------------------------------------

/** A mast of steel: its legs, and crosses between them that grow towards the ground. */
function lattice(): string {
  const levels = [26, 42, 59, 78, 100, 126].map((y): [y: number, half: number] => [y, 3 + ((y - 26) * 29) / 100])
  const braces = levels.slice(1).map(([y, half], i) => {
    const [above, narrow] = levels[i]!
    return `M${num(46 - narrow)} ${above}L${num(46 + half)} ${y}M${num(46 + narrow)} ${above}L${num(46 - half)} ${y}M${num(46 - half)} ${y}H${num(46 + half)}`
  })
  return `M43 26L14 126M49 26L78 126${braces.join('')}`
}

const home = room(8, 72)
const [LONG, DEEP, WALL, ROOF] = [46, 38, 24, 18]
const tower = room(8, 84)

const RADIO: Readonly<Record<string, Symbol>> = {
  macrocell: {
    w: 92, h: 130, layers: [
      pen(waves(46, 16, 1, 12, 20) + waves(46, 16, -1, 12, 20), 'accent', 1.6), pen(lattice(), 'fg', 1.2), pen('M46 26V10', 'fg', 2),
      ...[31, 52].map((x) => face('accent', 0.3, slab(x, 26, 9, 22, 2))), spot(oval(46, 8, 3.5), 'danger'),
    ],
  },
  'small-cell': {
    w: 84, h: 116, layers: [
      pen(waves(42, 24, 1, 13, 22, 31) + waves(42, 24, -1, 13, 22, 31), 'accent', 1.5), pen('M42 52V26', 'fg', 1.8), spot(oval(42, 24, 4.5), 'accent'),
      face('fg3', 0.1, 'M33 54L22 106A20 7 0 0 0 62 106L51 54Z'), spot('M44 54H51L62 106A20 7 0 0 1 48 112.6Z', 'fg3', 0.16), face('fg3', 0.22, oval(42, 54, 9, 3.4)),
    ],
  },
  femtocell: {
    w: 90, h: 98, layers: [
      face('fg3', 0.1, poly(home(0, 0, 0), home(LONG, 0, 0), home(LONG, 0, WALL), home(0, 0, WALL))),
      face('fg3', 0.2, poly(home(LONG, 0, 0), home(LONG, DEEP, 0), home(LONG, DEEP, WALL), home(LONG, DEEP / 2, WALL + ROOF), home(LONG, 0, WALL))),
      face('orange', 0.3, poly(home(-3, -4, WALL - 3), home(LONG + 3, -4, WALL - 3), home(LONG + 3, DEEP / 2, WALL + ROOF), home(-3, DEEP / 2, WALL + ROOF))),
      face('blue', 0.3, poly(home(LONG, 14, 0), home(LONG, 25, 0), home(LONG, 25, 17), home(LONG, 14, 17))),
      face('blue', 0.3, poly(home(12, 0, 7), home(26, 0, 7), home(26, 0, 17), home(12, 0, 17))),
      pen(run([home(10, DEEP / 2, WALL + ROOF), home(10, DEEP / 2, WALL + ROOF + 12)]), 'fg', 1.6),
      pen(waves(...home(10, DEEP / 2, WALL + ROOF + 13), 1, 8, 15), 'accent', 1.5), spot(oval(...home(10, DEEP / 2, WALL + ROOF + 13), 2.6), 'accent'),
    ],
  },
  relay: {
    w: 72, h: 116, layers: [
      face('fg3', 0.16, oval(36, 107, 18, 6)), face('fg3', 0.3, slab(34, 8, 4, 99, 1)), pen('M22 24H50M22 38H50', 'fg2', 1.4),
      face('accent', 0.32, slab(16, 14, 9, 34, 2)), face('accent', 0.32, slab(47, 14, 9, 34, 2)), face('fg3', 0.14, slab(28, 66, 16, 20, 2)), pen('M32 72H40M32 77H40'),
    ],
  },
  satellite: {
    w: 128, h: 92, layers: [
      pen(turned('M-24 0L24 0', 24, [64, 42]), 'fg2', 2.4),
      ...[-60, 22].flatMap((x) => [
        face('blue', 0.32, turned(poly([x, -13], [x + 38, -13], [x + 38, 13], [x, 13]), 24, [64, 42])),
        pen([1, 2, 3].map((i) => turned(run([[x + i * 9.5, -13], [x + i * 9.5, 13]]), 24, [64, 42])).join('') + turned(run([[x, 0], [x + 38, 0]]), 24, [64, 42]), 'blue', 0.9),
      ]),
      face('fg3', 0.24, turned(poly([-13, -16], [13, -16], [13, 14], [-13, 14]), 24, [64, 42])), spot(turned(poly([-8, -11], [8, -11], [8, -3], [-8, -3]), 24, [64, 42]), 'orange', 0.6),
      pen(turned('M0 14L0 33', 24, [64, 42]), 'fg2', 1.4), face('fg3', 0.12, turned('M-15 20Q0 38 15 20Z', 24, [64, 42])), spot(oval(50.6, 72.1, 2.4), 'danger'),
    ],
  },
  aircraft: {
    w: 128, h: 84, layers: [
      face('fg3', 0.2, turned('M-2 -8L-14 -32L-5 -32L20 -9Z', -10, [64, 44])),
      face('orange', 0.42, turned('M-46 -5L-56 -30L-45 -30L-26 -7Z', -10, [64, 44])),
      face('fg3', 0.1, turned('M-50 -6C-30 -10 18 -12 38 -10C50 -8 58 -3 58 2C58 7 48 10 34 10C8 11 -30 9 -44 3Z', -10, [64, 44])),
      face('orange', 0.42, turned('M-42 1L-58 -4L-50 -6L-28 -1Z', -10, [64, 44])), face('fg3', 0.3, turned('M-6 14L10 14L10 21L-6 21Z', -10, [64, 44])),
      face('orange', 0.42, turned('M-8 4L-28 32L-17 32L22 5Z', -10, [64, 44])),
      spot(range(7).map((i) => turned(poly([-22 + i * 8, -5], [-18.5 + i * 8, -5], [-18.5 + i * 8, -1.5], [-22 + i * 8, -1.5]), -10, [64, 44])).join(''), 'blue', 0.8),
      face('blue', 0.5, turned('M42 -8L52 -3L42 -2Z', -10, [64, 44])),
    ],
  },
  drone: {
    w: 116, h: 66, layers: [
      pen('M46 32L18 22M70 32L98 22', 'fg2', 3), pen('M18 24V13M98 24V13', 'fg2', 2), face('accent', 0.22, oval(18, 12, 17, 4)), face('accent', 0.22, oval(98, 12, 17, 4)),
      pen('M44 42L34 58H26M72 42L82 58H90', 'fg2', 1.6), face('fg3', 0.18, 'M40 30Q58 18 76 30L72 43Q58 48 44 43Z'), face('fg3', 0.3, oval(58, 48, 7)), spot(oval(58, 48, 3), 'blue'), spot(oval(48, 34, 1.8), 'ok'),
    ],
  },
  vehicle: {
    w: 116, h: 72, layers: [
      pen('M76 23V13', 'fg2', 1.6), pen(waves(76, 13, 1, 8, 15) + waves(76, 13, -1, 8, 15), 'accent', 1.5), spot(oval(76, 13, 2.6), 'accent'),
      face('blue', 0.18, 'M6 54C5 44 12 41 24 39L37 27C40 24 43 23 47 23H73C78 23 81 25 84 28L95 39C106 40 111 44 111 54V58H6Z'),
      face('blue', 0.36, 'M32 39L42 29C43 28 45 28 47 28H56V39Z'), face('blue', 0.36, 'M61 39V28H72C75 28 77 29 79 31L87 39Z'),
      face('fg3', 0.4, oval(29, 58, 10)), face('fg3', 0.4, oval(87, 58, 10)), spot(oval(29, 58, 3.6), 'card'), spot(oval(87, 58, 3.6), 'card'), spot(slab(104, 45, 6, 4, 1), 'note'),
    ],
  },
  'ground-station': {
    w: 92, h: 100, layers: [
      face('fg3', 0.2, 'M40 58L28 94H64L52 58Z'), pen('M22 94H70', 'fg2', 2),
      face('fg3', 0.18, turned('M-32 0C-28 27 28 27 32 0Z', 36, [46, 44])), face('fg3', 0.06, turned('M-32 0C-32 -10 32 -10 32 0C32 10 -32 10 -32 0Z', 36, [46, 44])),
      pen(turned('M-19 4L0 -27M19 4L0 -27', 36, [46, 44]), 'fg2', 1.3), spot(oval(61.9, 22.2, 3.6), 'accent'), pen(waves(63, 21, 1, 9, 16), 'accent', 1.5),
    ],
  },
  'mobile-phone': {
    w: 48, h: 82, layers: [
      face('fg3', 0.24, slab(4, 2, 40, 78, 8)), face('blue', 0.2, slab(8, 11, 32, 56, 2)), pen('M19 6.5H29', 'fg2', 1.8), pen('M18 73.5H30', 'fg2', 1.8),
      spot([44, 38, 31, 23].map((y, i) => slab(14 + i * 5.5, y, 3.5, 52 - y, 1)).join(''), 'accent'),
    ],
  },
  tablet: {
    w: 78, h: 88, layers: [
      face('fg3', 0.24, slab(4, 2, 62, 84, 6)), face('blue', 0.2, slab(9, 9, 52, 66, 2)), spot(oval(35, 80.5, 2.4)),
      pen('M17 22H45M17 31H53M17 40H38', 'blue', 1.6), face('orange', 0.5, poly([70, 24], [75, 26], [58, 62], [54, 65], [53.5, 60])),
    ],
  },
  'laptop-computer': {
    w: 112, h: 74, layers: [
      face('fg3', 0.24, slab(18, 2, 76, 54, 5)), face('blue', 0.2, slab(23, 7, 66, 43, 2)), face('fg3', 0.3, 'M14 58H98L109 68Q109 72 104 72H8Q3 72 3 68Z'),
      pen('M46 66H66', 'fg3', 1.6), pen('M31 17H56M31 26H70M31 35H49', 'blue', 1.6), pen(waves(68, 38, 1, 7, 13), 'accent', 1.5), spot(oval(68, 38, 2.4), 'accent'),
    ],
  },
  'wifi-router': {
    w: 104, h: 76, layers: [
      pen(waves(52, 16, 1, 9, 17) + waves(52, 16, -1, 9, 17), 'accent', 1.5), spot(oval(52, 16, 2.8), 'accent'),
      face('fg3', 0.3, slab(14, 10, 5, 42, 2)), face('fg3', 0.3, slab(85, 10, 5, 42, 2)), face('fg3', 0.14, slab(4, 46, 96, 24, 5)),
      spot([0, 1, 2, 3].map((i) => oval(18 + i * 10, 58, 2.2)).join(''), 'ok'), pen('M66 58H90', 'fg3', 1.6), face('fg3', 0.4, `${slab(14, 70, 12, 4, 1)}${slab(78, 70, 12, 4, 1)}`),
    ],
  },
  'tower-server': {
    w: 78, h: 104, layers: [
      face('blue', 0.12, poly(tower(0, 0, 0), tower(34, 0, 0), tower(34, 0, 62), tower(0, 0, 62))), face('blue', 0.28, poly(tower(34, 0, 0), tower(34, 38, 0), tower(34, 38, 62), tower(34, 0, 62))),
      face('blue', 0.06, poly(tower(0, 0, 62), tower(34, 0, 62), tower(34, 38, 62), tower(0, 38, 62))),
      ...[52, 43].map((z) => face('fg3', 0.24, poly(tower(5, 0, z), tower(29, 0, z), tower(29, 0, z - 6), tower(5, 0, z - 6)))),
      pen([18, 14, 10, 6].map((z) => run([tower(6, 0, z), tower(28, 0, z)])).join(''), 'fg3', 1.2), spot(oval(...tower(9, 0, 29), 2.4), 'ok'), spot(oval(...tower(17, 0, 29), 2.4), 'warn'),
    ],
  },
}

// ---- a laboratory ----------------------------------------------------------

/** The front of an instrument with its screen at the left, a knob and keys beside it, and sockets below. */
const instrument = (screen: readonly Layer[], sockets: number): Symbol => ({
  w: 148, h: 84, layers: [
    face('fg3', 0.4, `${slab(16, 74, 18, 7, 2)}${slab(114, 74, 18, 7, 2)}`), face('fg3', 0.12, slab(4, 4, 140, 72, 6)), face('fg3', 0.26, `${slab(4, 12, 6, 56, 2)}${slab(138, 12, 6, 56, 2)}`),
    face('blue', 0.16, slab(16, 12, 66, 48, 3)), ...screen,
    face('fg3', 0.34, oval(121, 24, 9)), pen('M121 24L126 18', 'fg', 1.6), spot(range(9).map((i) => slab(90 + (i % 3) * 7, 14 + Math.floor(i / 3) * 7.5, 5, 5, 1)).join(''), 'fg3', 0.55),
    spot([0, 1, 2].map((i) => slab(91 + i * 14, 41, 11, 5, 1)).join(''), 'accent', 0.6),
    ...range(sockets).flatMap((i) => [face('fg3', 0.1, oval(127 - i * 13, 60, 5)), spot(oval(127 - i * 13, 60, 1.8), 'fg')]), pen('M20 67H60', 'fg3', 1.6),
  ],
})
const grid = pen('M32.5 12V60M49 12V60M65.5 12V60M16 24H82M16 36H82M16 48H82', 'blue', 0.4)
const shifts = [-3, -1, 1, 3]

/** Figures of a display, of the strokes a to g. */
const STROKES: Readonly<Record<string, string>> = { 0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg', 5: 'acdfg', '-': 'g' }
function figures(text: string, x: number, y: number, h: number): string {
  const [w, mid, low] = [h / 2, y + h / 2, y + h]
  let left = x
  return [...text].map((c) => {
    if (c === '.') {
      left += w * 0.5
      return run([[left - w * 0.62, low], [left - w * 0.38, low]])
    }
    const right = left + w
    const lines: Record<string, readonly Point[]> = { a: [[left, y], [right, y]], b: [[right, y], [right, mid]], c: [[right, mid], [right, low]], d: [[left, low], [right, low]], e: [[left, mid], [left, low]], f: [[left, y], [left, mid]], g: [[left, mid], [right, mid]] }
    left += w * 1.6
    return [...STROKES[c]!].map((stroke) => run(lines[stroke]!)).join('')
  }).join('')
}

const LABORATORY: Readonly<Record<string, Symbol>> = {
  'bench-computer': {
    w: 118, h: 88, layers: [
      face('fg3', 0.24, slab(86, 10, 28, 72, 3)), pen('M91 18H109M91 25H109M91 32H109', 'fg2', 1.4), spot(oval(93, 72, 2.4), 'ok'), pen('M100 68H109M100 72H109M100 76H109', 'fg3', 1),
      face('fg3', 0.24, 'M34 60H50L53 74H31Z'), face('fg3', 0.3, slab(22, 74, 40, 6, 2)), face('fg3', 0.14, slab(4, 6, 76, 54, 4)), face('blue', 0.18, slab(9, 11, 66, 44, 2)),
      pen('M14 34C18 16 24 16 28 34C32 52 38 52 42 34C46 16 52 16 56 34C60 52 66 52 70 34', 'accent', 1.7),
    ],
  },
  'signal-generator': instrument([pen('M21 36C26 12 34 12 39 36C44 60 52 60 57 36C62 12 70 12 75 36', 'accent', 1.8), pen('M21 17H36M21 55H44', 'blue', 1.6)], 1),
  'spectrum-analyzer': instrument([grid, pen('M18 53L24 51L28 54L33 50L38 52L43 49L47 20L51 48L56 52L61 49L64 35L67 51L72 53L80 51', 'accent', 1.6)], 1),
  'vector-analyzer': instrument([pen('M49 14V58M18 36H80', 'blue', 0.8), spot(shifts.flatMap((x) => shifts.map((y) => oval(49 + x * 8, 36 + y * 5.6, 1.9))).join(''), 'accent')], 2),
  'network-analyzer': instrument([pen(`${oval(49, 36, 21)}M28 36H70${oval(59.5, 36, 10.5)}M70 36A21 21 0 0 1 49 15M70 36A21 21 0 0 0 49 57`, 'blue', 0.9), pen('M34 30C40 18 56 20 58 33C59 42 50 44 48 38', 'accent', 1.7)], 2),
  'power-meter': instrument([pen(figures('-10.4', 20, 20, 17), 'accent', 2), face('blue', 0.1, slab(22, 48, 54, 6, 2)), spot(slab(22, 48, 34, 6, 2), 'accent', 0.6)], 1),
  'frequency-counter': instrument([pen(figures('2.4000', 20, 20, 13), 'accent', 1.7), pen('M21 53V44H30V53H39V44H48V53H57V44H66V53H76', 'blue', 1.4)], 2),
  'channel-emulator': instrument([pen('M19 54H79M22 54V17', 'blue', 1), pen('M29 54V20M39 54V31M48 54V26M58 54V41M69 54V46', 'accent', 2), spot([[29, 20], [39, 31], [48, 26], [58, 41], [69, 46]].map(([x, y]) => oval(x!, y!, 2.6)).join(''), 'accent')], 4),
  'noise-source': {
    w: 118, h: 60, layers: [
      face('fg3', 0.3, slab(78, 21, 10, 18, 1)), face('orange', 0.42, slab(88, 17, 17, 26, 2)), pen('M92 17V43M96.5 17V43M101 17V43', 'orange', 0.9), pen('M105 30H114', 'fg2', 2.4),
      face('fg3', 0.14, slab(4, 8, 74, 44, 6)), pen('M12 30L16 24L19 37L23 18L27 41L31 26L34 33L38 16L42 44L46 23L50 36L54 21L58 39L62 27L66 33L70 30', 'accent', 1.5),
    ],
  },
  'bench-supply': {
    w: 148, h: 84, layers: [
      face('fg3', 0.4, `${slab(16, 74, 18, 7, 2)}${slab(114, 74, 18, 7, 2)}`), face('fg3', 0.12, slab(4, 4, 140, 72, 6)), face('blue', 0.16, `${slab(14, 12, 56, 26, 3)}${slab(78, 12, 56, 26, 3)}`),
      pen(figures('12.0', 23, 18, 14), 'ok', 1.8), pen(figures('1.50', 87, 18, 14), 'note', 1.8), face('fg3', 0.34, `${oval(28, 56, 9)}${oval(56, 56, 9)}`), pen('M28 56L33 50M56 56L52 49', 'fg', 1.6),
      face('danger', 0.6, oval(86, 56, 6)), face('fg3', 0.6, oval(106, 56, 6)), face('ok', 0.5, oval(126, 56, 6)),
    ],
  },
  oscilloscope: instrument([grid, pen('M18 34C23 14 29 14 34 34C39 54 45 54 50 34C55 14 61 14 66 34C70 48 76 50 80 40', 'note', 1.7), pen('M18 52H28V44H40V52H52V44H64V52H80', 'ok', 1.4)], 3),
}

export const PICTURES: Readonly<Record<string, Symbol>> = { ...RADIO, ...LABORATORY }
