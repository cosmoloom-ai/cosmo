/** A project that is being planned, a booking app for clinics, and a planner that answers the plan's questions as Claude would. */
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import * as manifest from '../../src/core/manifest'
import * as pipeline from '../../src/core/pipeline'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import * as tasks from '../../src/core/tasks'
import { claude } from './agents'

export const INTENT = `A booking app for small clinics. Patients pick a free time on the web; the clinic sees its day at a glance.

- Patients book, move and cancel without an account
- A reminder goes out the day before
- Nothing about a patient's health is stored`

export const REQUIREMENTS = [
  { kind: 'functional', priority: 'must', text: 'The system shall show the free times of a doctor for the next 30 days.', acceptance: 'Times that are taken are not shown\nA doctor on leave has no free times' },
  { kind: 'functional', priority: 'must', text: 'The system shall let a patient book a free time with a name and a phone number.', acceptance: 'Two patients cannot book the same time\nThe patient gets a confirmation' },
  { kind: 'functional', priority: 'must', text: 'The system shall let a patient move or cancel a booking with the link in the confirmation.', acceptance: 'A cancelled time is free again' },
  { kind: 'functional', priority: 'should', text: 'The system shall send a reminder the day before a booking.', acceptance: 'No reminder for cancelled bookings' },
  { kind: 'functional', priority: 'should', text: 'The system shall show the clinic all bookings of a day, by doctor.', acceptance: '' },
  { kind: 'non_functional', priority: 'must', text: 'The system shall not store health data.', acceptance: 'The reason of a visit is not asked for' },
  { kind: 'non_functional', priority: 'could', text: 'The system shall answer in under 300 ms for 95 of 100 requests.', acceptance: '' }
]

export const TASKS = [
  { title: 'Set up the data model', detail: 'Doctors, opening hours, bookings. No health data.', criteria: ['A migration creates the tables', 'Two bookings cannot have the same time'], after: [], requirements: ['R-002', 'R-006'] },
  { title: 'List free times', detail: 'An endpoint that gives the free times of a doctor.', criteria: ['Taken times are left out', 'A doctor on leave has none'], after: ['Set up the data model'], requirements: ['R-001'] },
  { title: 'Book a time', detail: 'With a name and a phone number; sends the confirmation.', criteria: ['The second of two bookings at the same moment fails'], after: ['List free times'], requirements: ['R-002'] },
  { title: 'Move or cancel a booking', detail: 'With the link in the confirmation.', criteria: ['A cancelled time is free again'], after: ['Book a time'], requirements: ['R-003'] },
  { title: 'Remind patients the day before', detail: '', criteria: [], after: ['Book a time'], requirements: ['R-004'] }
]

const page = (title: string, body: string, states = ''): string => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title>${states && `<meta name="cosmo-states" content="${states}">`}
<style>
*{box-sizing:border-box;margin:0}body{font:16px/1.5 system-ui;color:#12303a;background:#f4f8f8}header{display:flex;align-items:center;gap:32px;padding:20px 40px;background:#fff;border-bottom:1px solid #dbe7e8}
header b{font-size:20px;color:#0b6e75}header a{color:#48666d;text-decoration:none}main{max-width:1080px;margin:40px auto;padding:0 40px}h1{font-size:34px;letter-spacing:-.02em;margin-bottom:8px}p{color:#48666d}
.grid{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-top:32px}.day{background:#fff;border-radius:14px;padding:18px;border:1px solid #dbe7e8}.day h2{font-size:15px;margin-bottom:12px}
.day a{display:block;padding:9px;margin-top:8px;border-radius:9px;background:#e4f3f3;color:#0b6e75;text-align:center;text-decoration:none;font-weight:600}.empty,.loading{display:none;margin-top:40px;padding:60px;text-align:center;background:#fff;border-radius:14px}
form{display:grid;gap:14px;max-width:420px;margin-top:28px}input{height:46px;border:1px solid #c5d7d9;border-radius:10px;padding:0 14px;font:inherit}button{height:48px;border:0;border-radius:10px;background:#0b6e75;color:#fff;font:600 16px system-ui}
body[data-state=empty] .grid{display:none}body[data-state=empty] .empty{display:block}
</style></head><body><header><b>Klinik</b><a href="free-times.html">Free times</a><a href="book.html">My booking</a></header><main>${body}</main>
<script>const show=()=>{document.body.dataset.state=new URLSearchParams(location.hash.slice(1)).get('state')||''};addEventListener('hashchange',show);show()</script></body></html>`

const DAYS = ['Mon 12', 'Tue 13', 'Wed 14', 'Thu 15', 'Fri 16']
export const FREE_TIMES = page('Free times', `<h1>Dr. Deniz Aydin</h1><p>Pick a time. It takes a minute, without an account.</p><div class="grid">${DAYS.map((day, n) => `<div class="day"><h2>${day}</h2>${['09:00', '10:30', '11:15', '14:00', '16:45'].slice(n % 3).map((time) => `<a href="book.html">${time}</a>`).join('')}</div>`).join('')}</div><div class="empty"><h2>No free times this week</h2><p>The next one is on Monday the 19th.</p></div>`, 'empty, loading')
export const BOOK = page('Book a time', '<h1>Tuesday, 10:30</h1><p>With Dr. Deniz Aydin</p><form><input placeholder="Your name"><input placeholder="Phone number"><button>Book this time</button></form>')

export const OPENAPI = `openapi: 3.1.0
info:
  title: Klinik API
  version: 1.0.0
  description: Free times and bookings of a clinic.
servers:
  - url: https://api.klinik.example/v1
tags:
  - name: Times
  - name: Bookings
paths:
  /doctors/{doctorId}/times:
    get:
      tags: [Times]
      operationId: listFreeTimes
      x-cosmo-requirements: [R-001]
      summary: Free times of a doctor
      description: Taken times are left out.
      parameters:
        - { name: doctorId, in: path, required: true, schema: { type: string, format: uuid } }
        - { name: from, in: query, description: First day, schema: { type: string, format: date } }
      responses:
        '200':
          description: The free times, the earliest first
          content:
            application/json:
              schema: { type: array, items: { $ref: '#/components/schemas/FreeTime' } }
        '404': { description: No such doctor }
  /bookings:
    post:
      tags: [Bookings]
      operationId: book
      summary: Book a time
      x-cosmo-requirements: [R-002]
      requestBody:
        required: true
        content:
          application/json:
            schema: { $ref: '#/components/schemas/NewBooking' }
      responses:
        '201':
          description: Booked
          content:
            application/json:
              schema: { $ref: '#/components/schemas/Booking' }
        '409': { description: The time was taken meanwhile }
  /bookings/{token}:
    delete:
      tags: [Bookings]
      operationId: cancel
      summary: Cancel a booking
      x-cosmo-requirements: [R-003]
      parameters:
        - { name: token, in: path, required: true, schema: { type: string } }
      responses:
        '204': { description: Cancelled }
components:
  schemas:
    FreeTime:
      type: object
      required: [start, minutes]
      properties:
        start: { type: string, format: date-time, description: In the clinic's time zone }
        minutes: { type: integer, example: 30 }
    NewBooking:
      type: object
      required: [doctorId, start, name, phone]
      properties:
        doctorId: { type: string, format: uuid }
        start: { type: string, format: date-time }
        name: { type: string, maxLength: 120 }
        phone: { type: string }
    Booking:
      allOf:
        - $ref: '#/components/schemas/NewBooking'
        - type: object
          properties:
            token: { type: string, description: In the link of the confirmation }
            status: { type: string, enum: [booked, moved, cancelled] }
`

const REPLIES = { questions: JSON.stringify([{ question: 'Who will use it day to day?', suggestion: 'The receptionist, and patients at home' }, { question: 'Do patients need an account?', suggestion: 'No, a link in the confirmation is enough' }, { question: 'How many doctors does a clinic have?', suggestion: '' }]), intent: INTENT, requirements: JSON.stringify(REQUIREMENTS), tasks: JSON.stringify(TASKS), analysis: JSON.stringify({ intent: INTENT, requirements: REQUIREMENTS }) }

/** What a stand-in for Claude does when it is asked for one text (`claude -p`), put before what it does in a session. */
export const PLANNER = `
if (args.includes('--version')) { console.log('2.9.0 (Claude Code)'); process.exit() }
if (args.includes('-p') && !args.includes('stream-json')) {
  const prompt = fs.readFileSync(0, 'utf8'), replies = ${JSON.stringify(REPLIES)}
  fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'prompts.txt'), prompt + '\\n=====\\n')
  const slow = path.join(process.env.COSMO_HOME_DIR, 'slow'), fail = path.join(process.env.COSMO_HOME_DIR, 'fail')
  if (fs.existsSync(fail)) { console.error('You have reached your usage limit. It resets at 15:00.'); process.exit(1) }
  const reply = /ask the 3/.test(prompt) ? replies.questions
    : /^Write the intent/.test(prompt) ? replies.intent
    : /^You are a requirements engineer/.test(prompt) ? replies.requirements
    : /^You are a tech lead/.test(prompt) ? replies.tasks
    : /^Analyse the existing/.test(prompt) ? replies.analysis
    : /openapi/i.test(prompt.slice(0, 400)) ? ${JSON.stringify(OPENAPI)}
    : /<!DOCTYPE html>|HTML/.test(prompt) ? (/darker/.test(prompt) ? ${JSON.stringify(FREE_TIMES.replace('#f4f8f8', '#0d2226'))} : ${JSON.stringify(BOOK)})
    : '# Document\\n\\nWritten by the planner.'
  setTimeout(() => { process.stdout.write(reply); process.exit() }, fs.existsSync(slow) ? Number(fs.readFileSync(slow, 'utf8')) : 60)
  return
}
`

/** Files of the project besides the plan. */
export const FILES = { 'package.json': '{ "name": "klinik", "dependencies": { "react": "19" } }\n', 'src/main.tsx': 'export const start = () => {}\n' }

/** Puts a plan into a project: everything there is, with some of the work done. */
export function planned(root: string): void {
  const store = new Store(root)
  manifest.save(store, manifest.Manifest.fromPresets(['web']))
  pipeline.saveIntent(store, INTENT)
  pipeline.applyRequirements(store, JSON.stringify(REQUIREMENTS))
  pipeline.applyTasks(store, JSON.stringify(TASKS), true)
  tasks.update(store, (all) => {
    all[0]!.status = 'done'
    all[0]!.criteria.forEach((criterion) => (criterion.met = true))
    all[1]!.status = 'review'
  })
  fs.mkdirSync(path.join(root, 'contracts'), { recursive: true })
  fs.writeFileSync(path.join(root, 'contracts/openapi.yaml'), OPENAPI)
  screens.save(store, { ...screens.Screen.default(), title: 'Free times', prompt: 'The free times of a doctor for this week', device: 'web' }, FREE_TIMES)
  screens.save(store, { ...screens.Screen.default(), title: 'Book', name: 'book', prompt: 'Book a time with a name and a phone number', device: 'web' }, BOOK)
  const put = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  put('.cosmo/memory/decisions.md', '# Decisions\n\n- Times are stored in UTC and shown in the clinic\'s time zone.\n- No accounts: a link with a token is enough.\n')
  put('.cosmo/memory/conventions.md', '# Conventions\n\n- One module for each part of the domain.\n- Errors carry a text the patient can read.\n')
  put('.cosmo/notes/ideas.md', '# Ideas\n\n- A waiting list for cancelled times\n- Show the way to the clinic\n')
}

/** The planner, and in a session an agent that says it is at work and stays there. */
export const AGENT = `${PLANNER}${claude('heard(async () => { say("On it."); await wait(600000) })')}`

/** A message takes no click in its first moment: it may have come under the pointer. */
export async function undo(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Undo' }).waitFor()
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Undo' }).click()
}

export type View = 'Overview' | 'Tasks' | 'Contracts' | 'Screens' | 'Manifest' | 'Memory' | 'Notes'
/** Opens a view of the plan. */
export async function openView(page: Page, view: View): Promise<void> {
  const place = page.getByRole('navigation').getByRole('button', { name: 'Plan', exact: true })
  if ((await place.getAttribute('aria-current')) === null) await place.click()
  await page.getByRole('radio', { name: view, exact: true }).click()
}
