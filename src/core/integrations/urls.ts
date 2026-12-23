/** `Example.atlassian.net/` → `https://example.atlassian.net`: scheme, host and path without a trailing `/`. Null for anything that is not http(s). */
export function normalizeUrl(url: string): string | null {
  const text = url.trim()
  if (!text || /\s/.test(text)) return null
  const parsed = URL.parse(text.includes('://') ? text : `https://${text}`)
  if (!parsed?.hostname || !/^https?:$/.test(parsed.protocol)) return null
  return parsed.origin + parsed.pathname.replace(/\/+$/, '')
}

/** The host of a URL, with its port when it has one of its own (`https://a.b:8443/x` → `a.b:8443`). */
export function hostOf(url: string): string {
  return URL.parse(url.includes('://') ? url : `https://${url}`)?.host ?? ''
}

export const hostName = (host: string): string => host.split(':')[0]!
