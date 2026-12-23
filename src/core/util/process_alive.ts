/** Is process `pid` running? */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    return process.kill(pid, 0)
  } catch (e) {
    // Running, but another user's.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}
