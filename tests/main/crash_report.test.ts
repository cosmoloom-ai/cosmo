import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dismiss, pending, record, recordLast, reportText } from '../../src/main/crash_report'
import { folder } from '../core/util/sandbox'

describe('a crash report', () => {
  it('names the version, the system and the reason, and ends with the last lines of the log', () => {
    const log = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n')
    const text = reportText({ what: 'app', reason: 'boom\n  at x.ts:1', version: '1.2.3', log })
    expect(text).toContain('version: 1.2.3')
    expect(text).toContain('reason: boom at x.ts:1')
    expect(text).toContain('line 81\n')
    expect(text).not.toContain('line 80\n')
    expect(text.trimEnd().endsWith('line 200')).toBe(true)
  })

  it('is offered until it was seen, and the first one is kept', () => {
    const dir = folder('crash')
    expect(pending(dir)).toBeNull()
    record('window', 'crashed (5)', '1.2.3', dir)
    record('window', 'oom (9)', '1.2.3', dir)
    expect(pending(dir)).toMatchObject({ what: 'window', reason: 'crashed (5)' })
    dismiss(dir)
    expect(pending(dir)).toBeNull()
    expect(fs.readdirSync(dir)).toEqual([expect.stringMatching(/^crash-report-\d+\.txt$/)])
  })

  it('is written at the next start when only a dump is there, once', () => {
    const [dir, dumps] = [folder('crash'), folder('dumps')]
    recordLast(dumps, '1.2.3', dir)
    expect(pending(dir)).toBeNull()
    fs.mkdirSync(path.join(dumps, 'completed'))
    fs.writeFileSync(path.join(dumps, 'completed/a.dmp'), '')
    recordLast(dumps, '1.2.3', dir)
    expect(pending(dir)).toMatchObject({ what: 'app', reason: expect.stringContaining(dumps) })
    dismiss(dir)
    recordLast(dumps, '1.2.3', dir)
    expect(pending(dir)).toBeNull()
  })
})
