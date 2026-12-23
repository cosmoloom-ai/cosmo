/** How often other work got its turn while `work` ran: input and terminals wait when it is never. */
export async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
  let turns = 0
  let next = setImmediate(function tick() {
    turns++
    next = setImmediate(tick)
  })
  await work()
  clearImmediate(next)
  return turns
}
