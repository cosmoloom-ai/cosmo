/** A project for the tests of Code: a little of everything the editor and the viewers show. */
import fs from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import { git, repository, write } from './git_tools'

const CART = `import { listPrice, type Item } from './price'

const FREE_SHIPPING_FROM = 5000
const SHIPPING = 490

export interface Totals {
  subtotal: number
  shipping: number
  total: number
}

/** What the customer pays, in cents. */
export function totals(items: readonly Item[]): Totals {
  const subtotal = items.reduce((sum, item) => sum + listPrice(item) * item.count, 0)
  const shipping = subtotal >= FREE_SHIPPING_FROM ? 0 : SHIPPING
  return { subtotal, shipping, total: subtotal + shipping }
}

/** For the receipt. */
export function lines(items: readonly Item[]): string[] {
  return items.map((item) => \`\${item.count} x \${item.name}: \${listPrice(item)}\`)
}
`
const PRICE = `export interface Item {
  name: string
  count: number
  price: number
}

/** The price without discounts. */
export const listPrice = (item: Item): number => item.price
`
const GUIDE = `---
title: Checkout
owner: payments
---

# Checkout

How an order becomes a payment. Read [the prices](../src/price.ts) first, and see the picture below.

> [!NOTE]
> Amounts are in cents, everywhere.

## Steps

1. The cart gives its **totals**.
2. The customer picks how to pay.
3. The payment is made, then the order is kept.

- [x] Discounts
- [ ] Gift cards

\`\`\`mermaid
flowchart LR
  cart[Cart] --> totals[Totals]
  totals --> pay{Paid?}
  pay -->|yes| order[(Orders)]
  pay -->|no| cart
\`\`\`

| Step | Owner | Time |
| --- | --- | ---: |
| Totals | shop | 2 ms |
| Payment | bank | 900 ms |

\`\`\`ts
const { total } = totals(cart.items)
await pay(total)
\`\`\`

![The shop](<img/the shop.png>)

## Questions

<details><summary>What about refunds?</summary>

They are made by hand for now.

</details>
`
const ORDERS = ['id,customer,city,items,total,paid', ...Array.from({ length: 60 }, (_, i) => `${1001 + i},${['Ada Lovelace', '"Hopper, Grace"', 'Alan Turing', 'Edsger Dijkstra'][i % 4]},${['London', 'New York', 'Wilmslow', 'Rotterdam'][i % 4]},${(i * 7) % 9 + 1},${((i * 1373) % 9000) / 100},${i % 3 ? 'yes' : 'no'}`)].join('\n') + '\n'
const FLOW = `sequenceDiagram
  participant C as Customer
  participant S as Shop
  participant B as Bank
  C->>S: Pay the order
  S->>B: Ask for 49.90
  B-->>S: Approved
  S-->>C: Thank you
`
const cell = (cell_type: string, source: string, more: object = {}): object => ({ cell_type, metadata: {}, source: source.split(/(?<=\n)/), ...more })
const NOTEBOOK = `${JSON.stringify({
  cells: [
    cell('markdown', '# Orders by city\n\nWhich cities buy the most?'),
    cell('code', 'orders = {"London": 15, "New York": 12, "Rotterdam": 9}\nfor city, n in orders.items():\n    print(f"{city:<10} {n}")', { execution_count: 1, outputs: [{ name: 'stdout', output_type: 'stream', text: ['London     15\n', 'New York   12\n', 'Rotterdam  9\n'] }] }),
    cell('code', 'sum(orders.values())', { execution_count: null, outputs: [] })
  ],
  metadata: { kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' }, language_info: { name: 'python' } }, nbformat: 4, nbformat_minor: 5
}, null, 1)}\n`

/** A picture: a shop front in flat colours, half of it see-through. */
export function picture(width = 640, height = 400): Buffer {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isRoof = y < height * 0.3 && y > height * 0.12
      const isWall = y >= height * 0.3 && y < height * 0.92 && x > width * 0.08 && x < width * 0.92
      const isDoor = isWall && x > width * 0.42 && x < width * 0.58 && y > height * 0.5
      const colour = isDoor ? [70, 56, 48, 255] : isRoof ? (Math.floor((x / width) * 10) % 2 ? [217, 90, 60, 255] : [246, 238, 226, 255]) : isWall ? [232, 205, 160, 255] : [0, 0, 0, 0]
      png.data.set(colour, (y * width + x) * 4)
    }
  }
  return PNG.sync.write(png)
}

/** A PDF of plain pages, each with its number and some words. */
export function pdf(pages: number): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  for (let i = 0; i < pages; i++) {
    const words = `BT /F1 28 Tf 72 720 Td (Invoice ${i + 1}) Tj /F1 12 Tf 0 -40 Td (Two boxes of tea and a kettle, sent on Monday.) Tj 0 -20 Td (Total: ${(i + 1) * 12}.90) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`, `<< /Length ${words.length} >>\nstream\n${words}\nendstream`)
  }
  let text = '%PDF-1.4\n'
  const starts = objects.map((body, i) => {
    const at = text.length
    text += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = text.length
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${starts.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(text, 'latin1')
}

export const FILES: Record<string, string> = {
  '.gitignore': 'dist\nnode_modules\n', 'package.json': '{\n  "name": "shop",\n  "type": "module"\n}\n', 'src/cart.ts': CART, 'src/price.ts': PRICE, 'src/checkout/pay.ts': "import { totals } from '../cart'\n\nexport const pay = (total: number): boolean => total > 0 && totals([]).total === 490\n",
  'src/checkout/receipt.py': 'def receipt(lines):\n    """The lines of a receipt."""\n    return "\\n".join(lines)\n', 'tests/cart.test.ts': "it('is free from fifty on', () => {})\n", 'docs/checkout.md': GUIDE, 'docs/flow.mmd': FLOW, 'data/orders.csv': ORDERS, 'notes/orders.ipynb': NOTEBOOK
}

/** Makes it a repository; then an agent changed one file, added one and left one ignored. */
export function prepareShop(home: string, name = 'shop'): void {
  const dir = path.join(home, name)
  write(dir, { 'docs/img/the shop.png': picture(), 'docs/invoices.pdf': pdf(40) })
  repository(dir)
  write(dir, {
    'src/cart.ts': CART.replace('const SHIPPING = 490\n', 'const SHIPPING = 390\n').replace("/** For the receipt. */\n", "/** For the receipt, one line for each kind of item. */\n").replace('  total: number\n}', '  total: number\n  /** In percent. */\n  discount?: number\n}'),
    'src/discounts.ts': 'export const discount = (total: number, percent: number): number => Math.round(total * (1 - percent / 100))\n', 'dist/shop.js': 'built()\n'
  })
  fs.rmSync(path.join(dir, 'tests/cart.test.ts'))
  git(dir, 'status', '--short')
}
