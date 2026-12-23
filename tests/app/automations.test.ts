import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { claude } from './agents'
import { launch } from './harness'

const AGENT = claude(`heard(async () => {
  say('Two packages are out of date.')
  await cosmo(['done', '**Two packages** are out of date.\\n\\n- vite 7 to 8\\n- zod 3 to 4'])
  await endTurn()
})`)

const DAY = 86_400
const now = Math.floor(Date.now() / 1000)
const at = (days: number, hour: number): number => Math.floor(new Date(new Date().setHours(hour, 0, 0, 0)).getTime() / 1000) - days * DAY

/** A history with every way a run can end. */
function history(home: string): void {
  const base = {
    prompt: 'Check dependencies, failing tests and risky open changes. Say what to do next.', agent: 'claude_code', model: '', workspace: path.join(home, 'shop'), folder: null, run_in: 'folder',
    enabled: true, last_started_at: now - DAY, catch_up_minutes: 240, gate: null, continue_session: false, agent_args: '', created_at: now - 9 * DAY, updated_at: now - 9 * DAY
  }
  const weekdays = { rule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0', zone: '', from: now - 9 * DAY }
  const run = (id: string, days: number, state: string, more = {}): object => ({ id, automation: 'auto-1', title: 'Weekday repo audit', slot: at(days, 9), state, by: 'schedule', created_at: at(days, 9), started_at: at(days, 9), ended_at: at(days, 9) + 260, repeats: 1, ...more })
  fs.writeFileSync(path.join(home, 'config/automations.json'), JSON.stringify({
    version: 2,
    automations: [
      { ...base, id: 'auto-1', title: 'Weekday repo audit', when: weekdays, due_at: at(-3, 9), gate: { command: 'gh pr list --json number', timeout_secs: 60 } },
      { ...base, id: 'auto-2', title: 'Release readiness review', agent: 'codex', when: { ...weekdays, rule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=14;BYMINUTE=0' }, due_at: at(-4, 14), enabled: false },
      { ...base, id: 'auto-3', title: 'Hourly queue check', workspace: path.join(home, 'billing'), when: { ...weekdays, rule: '0 */2 * * *' }, due_at: at(-1, 14) }
    ],
    runs: [
      run('arun-1', 5, 'failed', { error: 'The agent failed.' }), run('arun-2', 4, 'missed', { error: 'Cosmo was not open at that time.', started_at: null, repeats: 2, last_repeat_at: at(3, 9) }),
      run('arun-3', 2, 'gated', { error: 'The precheck exited with code 1.', started_at: null, gate: { command: 'gh pr list', exit_code: 1, timed_out: false, millis: 300, stdout: 'no open pull requests', stderr: '', started_at: at(2, 9), completed_at: at(2, 9) } }),
      run('arun-4', 1, 'finished')
    ]
  }))
}

it('begins with a template, says when it will run, runs once to try, and keeps what came of it', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prepare: (home) => execFileSync('git', ['init', '-q'], { cwd: path.join(home, 'shop') }) })
  const { page } = t
  await page.getByRole('radio', { name: 'Automations' }).click()
  await page.getByRole('heading', { name: 'No automations yet' }).waitFor()
  await t.shot('automations-empty')
  await t.shotOther('automations-empty')
  await page.getByRole('button', { name: 'Weekday repo audit' }).click()
  const editor = page.getByRole('dialog', { name: 'New automation' })
  const times = editor.getByTestId('next-times')
  await expect.poll(() => times.textContent()).toMatch(/^Next: .+ 09:00 · .+ 09:00 · .+ 09:00$/)
  await t.shot('automations-editor')
  await editor.getByRole('radio', { name: 'Custom' }).click()
  await editor.getByRole('textbox', { name: 'Cron or RRULE' }).fill('every day')
  await editor.getByRole('alert').getByText('Cosmo cannot read this schedule.').waitFor()
  await t.shot('automations-editor-wrong')
  await editor.getByRole('radio', { name: 'Daily' }).click()
  await editor.getByRole('textbox', { name: 'Time' }).fill('7:30')
  await expect.poll(() => times.textContent()).toMatch(/07:30 · .+ 07:30 · .+ 07:30$/)
  await editor.getByRole('button', { name: 'More options' }).click()
  await t.shotOther('automations-editor')
  await editor.getByRole('button', { name: 'Save and try now' }).click()
  await editor.waitFor({ state: 'hidden' })

  // Its page: the run goes on, then has its result.
  await page.getByRole('heading', { name: 'Weekday repo audit' }).waitFor()
  await page.getByText(/^Daily at 07:30 · next/).waitFor()
  await page.getByRole('button', { name: /Two packages are out of date/ }).first().waitFor({ timeout: 20_000 })
  await page.getByRole('main').getByRole('button', { name: /Two packages are out of date/ }).click()
  await page.getByText('vite 7 to 8').waitFor()
  await t.shot('automations-result')
  await page.getByRole('main').getByRole('button', { name: 'Open session' }).click()
  await page.getByRole('main').getByRole('heading', { name: 'Weekday repo audit' }).waitFor()
  const saved = JSON.parse(fs.readFileSync(path.join(t.home, 'config/automations.json'), 'utf8')) as { automations: { when: { rule: string } }[]; runs: { by: string; state: string }[] }
  expect(saved.automations[0]!.when.rule).toBe('FREQ=DAILY;BYHOUR=7;BYMINUTE=30')
  expect(saved.runs).toMatchObject([{ by: 'hand', state: 'finished' }])
  expect(t.errors).toEqual([])
})

it('shows what ran, what did not and why, and pauses or deletes one', async () => {
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prepare: history })
  const { page } = t
  await page.getByRole('radio', { name: 'Automations' }).click()
  await page.getByRole('button', { name: /Weekday repo audit/ }).waitFor()
  await t.shot('automations')
  await t.shotOther('automations')
  await page.getByRole('switch', { name: /Release readiness review/ }).click()
  await expect.poll(() => page.getByText('Paused').count()).toBe(0)

  await page.getByRole('button', { name: /Weekday repo audit/ }).click()
  await page.getByText('2 times in a row', { exact: false }).waitFor()
  await page.getByRole('button', { name: /ended with code 1/ }).click()
  await page.getByText('no open pull requests').waitFor()
  await t.shot('automations-history')
  await t.shotOther('automations-history')
  await page.getByRole('button', { name: 'More', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await page.getByRole('button', { name: /Release readiness review/ }).waitFor()
  await expect.poll(() => page.getByText('Weekday repo audit').count()).toBe(0)
  expect(t.errors).toEqual([])
})

it('finds one among many, and starts another from a template', async () => {
  const many = (home: string): void => {
    history(home)
    const file = path.join(home, 'config/automations.json')
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as { automations: { id: string; title: string }[] }
    const more = Array.from({ length: 6 }, (_, i) => ({ ...kept.automations[0]!, id: `auto-m${i}`, title: `Check mirror ${i + 1}`, prompt: i === 4 ? 'Compare the Lisbon mirror.' : 'Compare the mirror.' }))
    fs.writeFileSync(file, JSON.stringify({ ...kept, automations: [...kept.automations, ...more] }))
  }
  await using t = await launch({ trusted: true, projects: { shop: {} }, programs: { claude: AGENT }, prepare: many })
  const { page } = t
  await page.getByRole('radio', { name: 'Automations' }).click()
  await page.getByRole('button', { name: /Check mirror 1/ }).waitFor()
  const find = page.getByRole('textbox', { name: 'Find an automation' })
  await find.fill('lisbon')
  await page.getByRole('button', { name: /Check mirror 5/ }).waitFor()
  await expect.poll(() => page.getByRole('button', { name: /Check mirror/ }).count()).toBe(1)
  await t.shot('automations-found')
  await t.shotOther('automations-found')
  await find.press('Escape')
  await page.getByRole('button', { name: /Weekday repo audit/ }).waitFor()
  await page.getByRole('button', { name: 'New automation' }).click()
  await page.getByRole('menuitem', { name: /Release readiness/ }).waitFor()
  await t.shot('automations-new-menu')
  await t.shotOther('automations-new-menu')
  await page.getByRole('menuitem', { name: /Release readiness/ }).click()
  await expect(page.getByRole('dialog', { name: 'New automation' }).getByRole('textbox').first().inputValue()).resolves.toMatch(/Release readiness/)
  expect(t.errors).toEqual([])
})
