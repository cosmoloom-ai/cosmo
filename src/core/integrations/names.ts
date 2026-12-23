const MAX = 48

/**
 * A name for a worktree from any text: lower case ASCII letters, digits, `.`, `_` and `-`, everything else one `-`; accents
 * and apostrophes are dropped. At most 48 characters, without punctuation at the ends.
 */
export function workspaceSlug(text: string): string {
  return text
    .replaceAll('ı', 'i')
    .normalize('NFKD')
    .replace(/[\p{M}'‘’]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^[-.]+/, '')
    .slice(0, MAX)
    .replace(/[-._]+$/, '')
}

/** The key, then the title without a repeated key: `ENG-123` "Fix login" → `eng-123-fix-login`. */
export function issueWorkspaceName(key: string, title: string): string {
  const [k, t] = [workspaceSlug(key), workspaceSlug(title)]
  if (!k || t === k) return t
  return workspaceSlug(`${k}-${t.startsWith(`${k}-`) ? t.slice(k.length + 1) : t}`)
}
