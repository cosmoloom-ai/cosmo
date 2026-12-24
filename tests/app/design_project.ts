/** A project with designs, a booking app for clinics, and an agent that writes down what it is asked. */
import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import * as screens from '../../src/core/screens'
import { Store } from '../../src/core/store'
import { claude } from './agents'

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

/** Files of the project besides the designs. */
export const FILES = { 'package.json': '{ "name": "klinik", "dependencies": { "react": "19" } }\n', 'src/main.tsx': 'export const start = () => {}\n' }

const DIAGRAM = {
  version: 1, kind: 'high-level', title: 'Klinik', nodes: [{ id: 'web', type: 'client', label: 'Web' }, { id: 'api', type: 'service', label: 'Bookings' }, { id: 'db', type: 'database', label: 'Database' }],
  edges: [{ id: 'e1', source: 'web', target: 'api', type: 'request' }, { id: 'e2', source: 'api', target: 'db', type: 'uses' }]
}

/** Puts a contract, two screens and a diagram into a project. */
export function designed(root: string): void {
  const store = new Store(root)
  const put = (file: string, text: string): void => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), text)
  }
  put('contracts/openapi.yaml', OPENAPI)
  put('.cosmo/diagrams/klinik.json', JSON.stringify(DIAGRAM))
  screens.save(store, { ...screens.Screen.default(), title: 'Free times', prompt: 'The free times of a doctor for this week', device: 'web' }, FREE_TIMES)
  screens.save(store, { ...screens.Screen.default(), title: 'Book', name: 'book', prompt: 'Book a time with a name and a phone number', device: 'web' }, BOOK)
}

/** An agent that writes down what it hears and is done; asked to change a screen, it makes it darker. */
export const AGENT = claude(`heard(async (text) => {
  fs.appendFileSync(path.join(process.env.COSMO_HOME_DIR, 'heard.txt'), text + '\\n=====\\n')
  const file = /^Change the screen .* in \`(.+?)\`/.exec(text)?.[1]
  if (file) fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('#f4f8f8', '#0d2226'))
  say('Done.')
  await endTurn()
})`)
export const heard = (home: string): string => (fs.existsSync(path.join(home, 'heard.txt')) ? fs.readFileSync(path.join(home, 'heard.txt'), 'utf8') : '')

/** A message takes no click in its first moment: it may have come under the pointer. */
export async function undo(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Undo' }).waitFor()
  await page.waitForTimeout(700)
  await page.getByRole('button', { name: 'Undo' }).click()
}

export type View = 'Diagrams' | 'Screens' | 'Contracts'
/** Opens a view of Diagrams & Screens. */
export async function openView(page: Page, view: View): Promise<void> {
  const place = page.getByTestId('place-design')
  if ((await place.getAttribute('aria-current')) === null) await place.click()
  await page.getByRole('radio', { name: view, exact: true }).click()
}
