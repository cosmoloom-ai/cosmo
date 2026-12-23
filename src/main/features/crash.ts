import { shell } from 'electron'
import { logWarn } from '../../core/store'
import type { CrashReport } from '../../shared/crash'
import { dismiss, pending } from '../crash_report'

/** Of an error and where it came from, in characters. */
const LONGEST = 4000

/** The report of the last crash, offered once. */
export const crashFeature = () => ({
  call: {
    pending: (): CrashReport | null => pending(),
    dismiss: (): void => dismiss(),
    /** One view of the window failed; the rest of it goes on. */
    viewFailed: (part: string, what: string): void => logWarn(`the view ${part} failed: ${what.slice(0, LONGEST)}`),
    showFile: (): void => {
      const report = pending()
      if (report) shell.showItemInFolder(report.file)
    }
  }
})
