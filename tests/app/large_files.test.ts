import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { expect, it } from 'vitest'
import { launch } from './harness'
import { soon } from './menu_kit'

// Files that do not come in one piece: the window asks for the next part until it has all it needs.

/** A PDF whose pages each have a photograph of several megabytes that nothing makes smaller. */
function album(pages: number): Buffer {
  const [width, height] = [1400, 1000]
  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n')]
  const places: number[] = []
  let size = parts[0]!.length
  const add = (text: string, data?: Buffer): void => {
    places.push(size)
    const n = places.length
    const whole = data ? Buffer.concat([Buffer.from(`${n} 0 obj\n${text}\nstream\n`), data, Buffer.from('\nendstream\nendobj\n')]) : Buffer.from(`${n} 0 obj\n${text}\nendobj\n`)
    parts.push(whole)
    size += whole.length
  }
  add('<< /Type /Catalog /Pages 2 0 R >>')
  add(`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`)
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  for (let i = 0; i < pages; i++) {
    const at = 4 + i * 3
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${at + 1} 0 R /Resources << /Font << /F 3 0 R >> /XObject << /P ${at + 2} 0 R >> >> >>`)
    const draws = Buffer.from(`BT /F 24 Tf 60 780 Td (Photograph ${i + 1}) Tj ET q 400 0 0 300 60 420 cm /P Do Q`)
    add(`<< /Length ${draws.length} >>`, draws)
    const picture = crypto.randomBytes(width * height * 3)
    add(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${picture.length} >>`, picture)
  }
  const table = `xref\n0 ${places.length + 1}\n0000000000 65535 f \n${places.map((place) => `${String(place).padStart(10, '0')} 00000 n \n`).join('')}`
  parts.push(Buffer.from(`${table}trailer\n<< /Size ${places.length + 1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`))
  return Buffer.concat(parts)
}

/** A photograph that a PNG cannot make smaller. */
function photograph(width: number, height: number): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  crypto.randomFillSync(rows)
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0
  const chunk = (type: string, data: Buffer): Buffer => {
    const named = Buffer.concat([Buffer.from(type), data])
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)]
    length.writeUInt32BE(data.length)
    sum.writeUInt32BE(zlib.crc32(named))
    return Buffer.concat([length, named, sum])
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))])
}

it('shows a photograph and a PDF of many megabytes', async () => {
  await using t = await launch({ trusted: true, projects: { shop: { 'a.txt': 'a\n' } }, prepare(home) {
    fs.writeFileSync(path.join(home, 'shop/album.pdf'), album(6))
    fs.writeFileSync(path.join(home, 'shop/shelf.png'), photograph(3200, 2400))
  } })
  const { page } = t
  await page.getByTestId('place-code').click()
  await page.getByText('shelf.png').first().click()
  await soon(() => page.getByTestId('picture').evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight].join())).toBe('3200,2400')
  await t.shot('large-picture')
  await page.getByText('album.pdf').first().click()
  const pdf = page.getByTestId('pdf')
  await pdf.getByText('Photograph 1', { exact: true }).waitFor()
  await soon(() => page.getByTestId('pdf-page').innerText()).toBe('1 of 6')
  await pdf.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await pdf.getByText('Photograph 6', { exact: true }).waitFor()
  // The photograph itself is there, not only the words: its colours are all kinds.
  await soon(() => pdf.locator('canvas').last().evaluate((canvas: HTMLCanvasElement) => {
    const copy = new OffscreenCanvas(80, 40)
    const context = copy.getContext('2d')!
    context.drawImage(canvas, canvas.width * 0.2, canvas.height * 0.25, 80, 40, 0, 0, 80, 40)
    return new Set(new Uint32Array(context.getImageData(0, 0, 80, 40).data.buffer)).size > 500
  })).toBe(true)
  await t.shot('large-pdf')
  expect(t.errors).toEqual([])
})
