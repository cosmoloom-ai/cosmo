// Draws the picture behind the icons of the macOS disk image: `build/background.png` and, for sharp screens,
// `build/background@2x.png`. Needed only when the drawing changes: `npx electron scripts/dmg-background.mjs`
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { app, BrowserWindow } from 'electron'

// The title bar takes 32 of the height. The icons stand where `dmg.contents` in electron-builder.yml puts them.
const WIDTH = 660
const HEIGHT = 432
const APP = { x: 190, y: 198 }
const FOLDER = { x: 500, y: 198 }

const IVORY = '#f7f4ed'
const ORANGE = '#ff621c'
// The Finder writes the names in black, also in dark mode, so they need a light plate.
const PLATE = '#d9d2c6'
// The ground: distance from the app's icon, and its colour there.
const GROUND = { reach: 420, stops: [[0, 74, 34, 16], [0.34, 34, 19, 12], [1, 12, 12, 12]] }

/** A point on a circle around the app's icon, `angle` in degrees from the right, upwards. */
function around(radius, angle) {
  const a = (angle * Math.PI) / 180
  return { x: APP.x + radius * Math.cos(a), y: APP.y - radius * Math.sin(a) }
}

/** A ring of the logo, open to the right by `gap` degrees on each side. */
function ring(radius, gap, color) {
  const from = around(radius, gap)
  const to = around(radius, -gap)
  return `<path d="M${from.x} ${from.y}A${radius} ${radius} 0 1 0 ${to.x} ${to.y}" stroke="${color}" stroke-width="9"/>`
}

const orbit = (radius, opacity) => `<circle cx="${APP.x}" cy="${APP.y}" r="${radius}" stroke="${IVORY}" stroke-opacity="${opacity}"/>`

function planet(radius, angle, size, color, opacity) {
  const { x, y } = around(radius, angle)
  return `<circle cx="${x}" cy="${y}" r="${size}" fill="${color}" fill-opacity="${opacity}"/>`
}

const plate = ({ x, y }, width) => `<rect x="${x - width / 2}" y="${y + 72}" width="${width}" height="22" rx="11" fill="${PLATE}"/>`

/** The logo drawn large around the app's icon, its hand pointing to the folder. */
function drawing(scale) {
  const y = APP.y
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH * scale}" height="${HEIGHT * scale}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
<defs><linearGradient id="hand" gradientUnits="userSpaceOnUse" x1="268" y1="0" x2="404" y2="0"><stop offset="0" stop-color="${ORANGE}" stop-opacity=".25"/><stop offset=".55" stop-color="${ORANGE}"/></linearGradient></defs>
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
${orbit(182, 0.13)}${orbit(232, 0.1)}${orbit(290, 0.08)}${orbit(356, 0.06)}${orbit(430, 0.045)}${orbit(512, 0.035)}
${planet(182, 52, 3.5, IVORY, 0.9)}${planet(182, 205, 3, ORANGE, 0.9)}${planet(232, -38, 5, ORANGE, 1)}${planet(290, 31, 3, IVORY, 0.6)}
${planet(356, -22, 3.5, IVORY, 0.55)}${planet(430, 19, 4, ORANGE, 0.8)}
${ring(142, 40, IVORY)}${ring(112, 38, ORANGE)}
<rect x="272" y="${y - 4.5}" width="130" height="9" rx="4.5" fill="url(#hand)"/>
<path d="M389 ${y - 14}l14 14l-14 14" stroke="${ORANGE}" stroke-width="9"/>
${plate(APP, 84)}${plate(FOLDER, 100)}
</g></svg>`
}

/** Runs in the window. Gives the picture's pixels, four bytes each, in base64. */
async function paint(source, scale, center, ground) {
  const image = new Image()
  image.src = source
  await image.decode()
  // It comes four times larger: made smaller, its edges are smooth.
  const canvas = new OffscreenCanvas(image.width / 4, image.height / 4)
  const pen = canvas.getContext('2d')
  const pixels = pen.createImageData(canvas.width, canvas.height)
  // So dark a gradient shows steps in eight bits; a fine pattern of 8 × 8 hides them.
  const threshold = (x, y) => {
    let value = 0
    for (let bit = 0; bit < 3; bit++) {
      const down = (y >> bit) & 1
      value |= ((((x >> bit) & 1) ^ down) << 1 | down) << (2 * (2 - bit))
    }
    return (value + 0.5) / 64
  }
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const far = Math.min(1, Math.hypot(x / scale - center.x, y / scale - center.y) / ground.reach)
      const next = far < ground.stops[1][0] ? 1 : 2
      const [start, ...from] = ground.stops[next - 1]
      const [end, ...to] = ground.stops[next]
      const at = (y * canvas.width + x) * 4
      for (let c = 0; c < 3; c++) pixels.data[at + c] = Math.floor(from[c] + ((to[c] - from[c]) * (far - start)) / (end - start) + threshold(x, y))
      pixels.data[at + 3] = 255
    }
  }
  pen.putImageData(pixels, 0, 0)
  pen.imageSmoothingQuality = 'high'
  pen.drawImage(image, 0, 0, canvas.width, canvas.height)
  const { data } = pen.getImageData(0, 0, canvas.width, canvas.height)
  let text = ''
  for (let i = 0; i < data.length; i += 32768) text += String.fromCharCode(...data.subarray(i, i + 32768))
  return btoa(text)
}

/** A PNG without the alpha channel: a third of the size the canvas would write. */
function png(rgba, width, height) {
  const rows = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0, to = 0; y < height; y++) {
    to++
    for (let x = 0; x < width; x++, to += 3) rgba.copy(rows, to, (y * width + x) * 4, (y * width + x) * 4 + 3)
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const framed = Buffer.alloc(body.length + 8)
    framed.writeUInt32BE(data.length, 0)
    body.copy(framed, 4)
    framed.writeUInt32BE(zlib.crc32(body), body.length + 4)
    return framed
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2], 8)
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return Buffer.concat([signature, chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

async function draw() {
  const page = new BrowserWindow({ show: false })
  await page.loadURL('data:text/html,')
  for (const [name, scale] of [['background.png', 1], ['background@2x.png', 2]]) {
    const source = `data:image/svg+xml;base64,${Buffer.from(drawing(scale * 4)).toString('base64')}`
    const pixels = await page.webContents.executeJavaScript(`(${paint})(${[source, scale, APP, GROUND].map((value) => JSON.stringify(value)).join()})`)
    fs.writeFileSync(path.join(import.meta.dirname, '../build', name), png(Buffer.from(pixels, 'base64'), WIDTH * scale, HEIGHT * scale))
  }
}

// Not the folder of an installed Cosmo.
app.setPath('userData', path.join(os.tmpdir(), 'dmg-background'))
app.dock?.hide()
// Not awaited: Electron is ready only after this file has run to its end.
app.whenReady().then(draw).then(() => app.quit(), (error) => {
  console.error(error)
  app.exit(1)
})
