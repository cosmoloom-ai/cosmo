/** Take the items out of `list` that `match` says, in place; returns how many went. */
export function removeWhere<T>(list: T[], match: (item: T) => boolean): number {
  let kept = 0
  for (const item of list) if (!match(item)) list[kept++] = item
  const removed = list.length - kept
  list.length = kept
  return removed
}
