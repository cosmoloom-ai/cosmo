/** Something that ended Cosmo or its window without anybody asking for it. Its report is on this computer only. */
export interface CrashReport {
  /** `app`: Cosmo itself ended · `window`: its page did, and was loaded again. */
  what: 'app' | 'window'
  /** What is known of the reason, in one line. */
  reason: string
  file: string
  text: string
}
