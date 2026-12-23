import { paramValue } from './hdl_names'
import { type Warning, warning } from './types'

/** Parameters shown on a block; vendor IP has hundreds. */
const MOST = 40

/** The parameters to show on `block`, with a warning when there are more. */
export function shownParams(block: string, params: readonly (readonly [string, string])[], warnings: Warning[]): Record<string, unknown> | undefined {
  if (params.length > MOST) warnings.push(warning('paramsTruncated', params.length - MOST, block))
  return params.length ? Object.fromEntries(params.slice(0, MOST).map(([name, value]) => [name, paramValue(value)])) : undefined
}
