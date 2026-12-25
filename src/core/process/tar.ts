import { system32 } from './system32'

/** The system's own `tar`. By its full path on Windows, where another one (Git's) may come first and reads `C:` as a computer's name. */
export const tar = (): string => (process.platform === 'win32' ? system32('tar.exe') : 'tar')
