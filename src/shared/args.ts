/** 'Single' and "double" quotes, spaces, plain text; a quote that is left open is a letter. */
const PIECES = /'([^']*)'|"((?:\\["\\]|[^"\\]|\\(?!["\\]))*)"|(\s+)|([^\s'"]+|['"])/g

/** A line of arguments as the program gets them. Nothing is expanded. */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  let arg: string | null = null
  for (const [, single, double, space, plain] of line.matchAll(PIECES)) {
    if (space) {
      if (arg !== null) out.push(arg)
      arg = null
    } else arg = (arg ?? '') + (single ?? double?.replace(/\\(["\\])/g, '$1') ?? plain)
  }
  if (arg !== null) out.push(arg)
  return out
}

/** The line that `splitArgs` reads back as these arguments. */
export const joinArgs = (args: readonly string[]): string => args.map((arg) => (!arg || /[\s'"]/.test(arg) ? `"${arg.replace(/["\\]/g, '\\$&')}"` : arg)).join(' ')
