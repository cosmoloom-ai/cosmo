export type FillValues = Readonly<Record<string, string | number>>

/**
 * Fills in the `{name}` placeholders of a text (unknown ones stay) and settles each "(s)" right after a word by the value
 * before it: "{n} agent(s)" reads "1 agent" or "2 agents".
 */
export function fill(template: string, values: FillValues): string {
  let last = ''
  let out = ''
  let from = 0
  for (const match of template.matchAll(/\{([^{}]*)\}|\(s\)/g)) {
    out += template.slice(from, match.index)
    from = match.index + match[0].length
    const name = match[1]
    if (name === undefined) out += /\p{Alphabetic}$/u.test(out) ? (last === '1' ? '' : 's') : match[0]
    else if (name in values) out += last = String(values[name])
    else out += match[0]
  }
  return out + template.slice(from)
}
