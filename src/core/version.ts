/** The version of the app this code is part of. */
export { version as VERSION } from '../../package.json'

/** `1.2.3`, a leading `v`, a prerelease and `+build` allowed; null when it is no version. */
export function parseVersion(text: string): { core: number[]; pre: string[] } | null {
  const found = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+.*)?$/.exec(text.trim())
  return found && { core: found.slice(1, 4).map(Number), pre: found[4]?.split('.') ?? [] }
}

/**
 * Below 0 when `a` comes before `b`, above 0 when after: numbers by value, a prerelease before its release, and in it numbers before
 * words. Text that is no version comes before every version.
 */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parseVersion(a), parseVersion(b)]
  if (!x || !y) return Number(x !== null) - Number(y !== null)
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i]! - y.core[i]!
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i]!, y.pre[i]!]
    if (p === q) continue
    const [m, n] = [/^\d+$/.test(p), /^\d+$/.test(q)]
    if (m && n) return Number(p) - Number(q)
    return m !== n ? Number(n) - Number(m) : p < q ? -1 : 1
  }
  return x.pre.length - y.pre.length
}
