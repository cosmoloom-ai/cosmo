import { describe, expect, it } from 'vitest'
import { tasksFromMarkdown } from '../../src/shared/task_markdown'

const titles = (text: string): string[] => tasksFromMarkdown(text).map(({ title }) => title)

describe('tasks out of Markdown', () => {
  it('reads a checklist with its text and its criteria; what is ticked is done', () => {
    expect(tasksFromMarkdown('# Later\n- [ ] **Waiting list**\n  For cancelled times.\n  - [ ] The first in line is asked first\n- [x] Logo\n- Way to the clinic\n')).toEqual([
      { title: 'Waiting list', detail: 'For cancelled times.', criteria: ['The first in line is asked first'] },
      { title: 'Logo', detail: '', criteria: [], status: 'done' },
      { title: 'Way to the clinic', detail: '', criteria: [] }
    ])
  })

  it('takes a list item over boxes for their title, not for a task', () => {
    expect(titles('- Billing\n  - [ ] Invoices\n  - [ ] Refunds\n')).toEqual(['Invoices', 'Refunds'])
  })

  it('reads plain and numbered lists under chapters', () => {
    expect(titles('# Plan\n\n## First\n1. Model\n2. Page\n\n## Then\n* Reminders\n')).toEqual(['Model', 'Page', 'Reminders'])
  })

  it('reads headings with text as tasks', () => {
    expect(tasksFromMarkdown('# Plan\n\n## Model\nTables and types.\n- Dates in UTC\n\n## Page\nThe free times.\n\n## Mail\nThe reminder.\n')).toEqual([
      { title: 'Model', detail: 'Tables and types.', criteria: ['Dates in UTC'] },
      { title: 'Page', detail: 'The free times.', criteria: [] },
      { title: 'Mail', detail: 'The reminder.', criteria: [] }
    ])
  })

  it('leaves code, the front matter and links in peace', () => {
    expect(titles('---\n- not: this\n---\n- [ ] See [the issue](https://example.com/1)\n\n```\n- [ ] not this\n```\n')).toEqual(['See the issue'])
    expect(titles('')).toEqual([])
    expect(titles('Only words.')).toEqual([])
  })

  it('reads a long list at once', () => {
    const start = performance.now()
    expect(titles(Array.from({ length: 5000 }, (_, n) => `- [ ] Task ${n}\n  - Is true\n`).join(''))).toHaveLength(5000)
    expect(performance.now() - start).toBeLessThan(2000)
  })
})
