import path from 'node:path'

/** A program that comes with Windows. By its whole path: PATH may lack the folder, or have another program of that name before it. */
export const system32 = (...names: string[]): string => path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...names)
