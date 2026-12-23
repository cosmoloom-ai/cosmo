import fs from 'node:fs'
import path from 'node:path'
import { zipSync, type Zippable } from 'fflate'
import { describe, expect, it } from 'vitest'
import { importFolder, importZip, listPacks, matchTech, pngSize, resolve, sanitizeSvg, type Pack } from '../../src/core/diagrams/icons'
import { nameFromStem, variantScore } from '../../src/core/diagrams/icons/names'
import type { NodeData } from '../../src/core/diagrams/model'
import { node } from './util/diagram'
import { useTemp } from './util/temp'

const temp = useTemp()
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path d="M0 0h64v64z"/></svg>'
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')

const AWS = 'Architecture-Service-Icons_07312026'
const zip = (name: string, files: Record<string, string | Uint8Array>, level: 0 | 6 = 6): string => {
  const entries: Zippable = Object.fromEntries(Object.entries(files).map(([file, data]) => [file, typeof data === 'string' ? bytes(data) : data]))
  fs.writeFileSync(temp.at(name), zipSync(entries, { level }))
  return temp.at(name)
}
const service = (data: NodeData): ReturnType<typeof node> => node('n', 'service', { provider: 'aws', ...data })

describe('importing a pack', () => {
  it('takes only pictures with a name inside the pack, and only the drawing of an SVG', async () => {
    const hostile = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" onload="x()"><script>alert(1)</script><image href="http://evil/x.png"/><path d="M0 0h64v64z"/></svg>'
    for (const level of [0, 6] as const) {
      const file = zip(`aws-icons-${level}.zip`, {
        [`${AWS}/Arch_Compute/64/Arch_Amazon-EC2_64.svg`]: hostile,
        '../../evil/Arch_Amazon-S3_64.svg': hostile,
        'C:/evil/Arch_Amazon-SNS_64.svg': hostile,
        [`${AWS}/__MACOSX/._Arch_X_64.svg`]: hostile,
        [`${AWS}/Arch_Compute/64/not-a-png_64.png`]: 'nope',
        [`${AWS}/readme.txt`]: 'text',
      }, level)
      const { index, skipped } = await importZip(file, temp.at('data'))
      expect(index).toMatchObject({ provider: 'aws', name: `aws-icons-${level}`, icons: [{ name: 'Amazon EC2', category: 'Compute', kind: 'service', w: 64, h: 64 }] })
      expect(skipped).toBe(3)
      const stored = temp.read(temp.at('data', 'aws', index.packId, index.icons[0]!.file))
      expect(stored).toContain('<path d="M0 0h64v64z"/>')
      expect(stored).not.toMatch(/script|onload|evil/)
    }
    expect(fs.readdirSync(temp.dir).sort()).toEqual(['aws-icons-0.zip', 'aws-icons-6.zip', 'data', 'home'])
    const packs = await listPacks(temp.at('data'))
    expect(packs).toHaveLength(2)
    expect(fs.existsSync(resolve(packs, service({ service: 'Amazon EC2' }))!)).toBe(true)
  })

  it('keeps the best variant of an icon, and the same pack once', async () => {
    const files = {
      [`${AWS}/Arch_Database/16/Arch_Amazon-RDS_16.svg`]: SVG.replaceAll('64', '16'),
      [`${AWS}/Arch_Database/64/Arch_Amazon-RDS_64.svg`]: SVG,
      [`${AWS}/Arch_Database/64/Arch_Amazon-RDS_64@5x.png`]: PNG,
      [`${AWS}/Arch_Database/64/Arch_Amazon-RDS_64_Dark.svg`]: SVG,
    }
    const file = zip('aws.zip', files)
    const first = await importZip(file, temp.at('data'))
    expect(first.index.icons).toMatchObject([{ stem: 'Arch_Amazon-RDS_64', format: 'svg', w: 64 }])
    expect((await importZip(file, temp.at('data'))).index.packId).toBe(first.index.packId)
    expect(await listPacks(temp.at('data'))).toHaveLength(1)
  })

  it('says why it cannot be used, and leaves nothing behind', async () => {
    fs.writeFileSync(temp.at('text.zip'), 'this is no zip')
    await expect(importZip(temp.at('text.zip'), temp.at('data'))).rejects.toMatchObject({ code: 'not_zip' })
    await expect(importZip(temp.at('gone.zip'), temp.at('data'))).rejects.toMatchObject({ code: 'io' })
    await expect(importZip(zip('some.zip', { 'a/box.svg': SVG }), temp.at('data'))).rejects.toMatchObject({ code: 'provider_unknown' })
    await expect(importZip(zip('aws.zip', { 'readme.md': 'x' }), temp.at('data'), 'aws')).rejects.toMatchObject({ code: 'no_icons' })
    await expect(importZip(zip('bad.zip', { 'a.svg': '<svg', 'b.png': 'x' }), temp.at('data'), 'aws')).rejects.toMatchObject({ code: 'no_icons' })
    const whole = fs.readFileSync(zip('cut.zip', { 'a.svg': SVG }))
    fs.writeFileSync(temp.at('cut.zip'), whole.subarray(0, whole.length - 30))
    await expect(importZip(temp.at('cut.zip'), temp.at('data'), 'aws')).rejects.toMatchObject({ code: 'not_zip' })
    expect(fs.existsSync(temp.at('data', 'aws')) ? fs.readdirSync(temp.at('data', 'aws')) : []).toEqual([])
    // the user may name the vendor
    expect((await importZip(temp.at('some.zip'), temp.at('data'), 'gcp')).index.provider).toBe('gcp')
  })

  it('reads an unpacked folder, and a folder of packs from another Cosmo', async () => {
    temp.write(temp.at('icons', 'Azure_Public_Service_Icons', 'Icons', 'databases', '10121-icon-service-Azure-Cosmos-DB.svg'), SVG)
    temp.write(temp.at('icons', 'Azure_Public_Service_Icons', 'Icons', 'compute', '10021-icon-service-Virtual-Machine.svg'), SVG)
    const [azure] = await importFolder(temp.at('icons'), temp.at('data'))
    expect(azure!.index).toMatchObject({ provider: 'azure', icons: [{ name: 'Azure Cosmos DB', category: 'databases' }, { name: 'Virtual Machine' }] })

    const [copied] = await importFolder(temp.at('data'), temp.at('other'))
    expect(copied!.index.icons).toEqual(azure!.index.icons)
    expect(resolve(await listPacks(temp.at('other')), service({ provider: 'azure', service: 'Cosmos DB' }))).toContain(temp.at('other'))
    // its own folder is left as it is
    expect(await importFolder(temp.at('data'), temp.at('data'))).toMatchObject([{ skipped: 0 }])
    expect(await listPacks(temp.at('data'))).toHaveLength(1)
  })

  it('an index that was tampered with names no file outside its pack', async () => {
    const pack = temp.at('data', 'aws', 'evil-00000000')
    const icons = [{ name: 'A', stem: 'a', kind: 'service', format: 'svg', file: '../../../secret.svg' }, { name: 'B', stem: 'b', kind: 'odd', format: 'svg', file: 'icons/000001.svg' }]
    temp.write(path.join(pack, 'index.json'), JSON.stringify({ version: 1, provider: 'aws', packId: 'evil-00000000', icons }))
    temp.write(temp.at('data', 'aws', 'broken-00000000', 'index.json'), '{')
    temp.write(temp.at('data', 'aws', 'later-00000000', 'index.json'), JSON.stringify({ version: 2, provider: 'aws', packId: 'later-00000000', icons }))
    const packs = await listPacks(temp.at('data'))
    expect(packs.map((p) => p.index.icons.map((i) => [i.name, i.kind]))).toEqual([[['B', 'service']]])
    expect(await listPacks(temp.at('nothing'))).toEqual([])
  })
})

describe('an SVG from outside', () => {
  it.each([
    ['a script', '<script>x()</script>', /script|x\(\)/],
    ['a script in a script', '<script><script></script>x()</script>', /script/],
    ['events without a space', '<path/onload="x()" d="M0 0"/>', /onload/],
    ['a page', '<foreignObject><iframe src="http://evil"/></foreignObject>', /iframe|evil|foreign/],
    ['a link to a script', '<a href="javascript:x()"><path d="M0 0"/></a>', /javascript/],
    ['a hidden link', '<use href="java&#115;cript:x()"/>', /script/],
    ['a picture from the web', '<image href="https://evil/x.png"/>', /evil/],
    ['a style that loads', '<style>@import "http://evil"; .a{fill:url(http://evil/a)} .b{background:\\75rl(http://evil/b)}</style>', /url\(|@import/],
    ['an animation that sets a link', '<use href="#a"><set attributeName="href" to="http://evil"/></use>', /evil|<set/],
    ['a comment that hides one', '<!-- <script> --><script>x()</script>', /script/],
  ])('loses %s', (_, inside, bad) => {
    const out = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9">${inside}<rect width="9" height="9"/></svg>`)
    expect(out).not.toMatch(bad)
    expect(out).toContain('<rect width="9" height="9"/>')
  })

  it('is refused as a whole when its tags cannot be told apart', () => {
    expect(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><scr<script></script>ipt>x()</script></svg>')).toBeNull()
  })

  it('keeps everything that draws, also as Illustrator writes it', () => {
    const drawn = '<defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient><style>.a{fill:url(#g)}</style></defs><g class="a" transform="scale(2)"><path d="M0 0L1 1"/></g><use xlink:href="#g"/>'
    const file = `<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd" [\n<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n]>\n<svg xmlns="&ns_svg;" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 9 9">${drawn}</svg>`
    const out = sanitizeSvg(file)!
    for (const part of ['xmlns="http://www.w3.org/2000/svg"', 'viewBox="0 0 9 9"', 'stop-color="#fff"', '.a{fill:url(#g)}', 'transform="scale(2)"', 'd="M0 0L1 1"', 'xlink:href="#g"']) expect(out).toContain(part)
    expect(sanitizeSvg(out)).toBe(out)
  })

  it('is refused when it is none', () => {
    for (const text of ['', 'text', '<html><svg/></html>', '<svg']) expect(sanitizeSvg(text), text).toBeNull()
    expect(pngSize(PNG)).toEqual([1, 1])
    expect(pngSize(bytes('no png'))).toBeNull()
  })
})

describe('finding the icon of a service', () => {
  const pack = (provider: 'aws' | 'gcp', names: [string, ('service' | 'resource' | 'group' | 'category')?][]): Pack => ({
    dir: `/packs/${provider}`,
    index: {
      version: 1, provider, packId: provider, name: '', source: '', importedAt: '', bytes: 0,
      icons: names.map(([name, kind = 'service'], i) => ({ name, stem: name.replaceAll(' ', '-'), kind, file: `icons/${i}.svg`, format: 'svg' })),
    },
  })
  const names: [string, ('service' | 'resource' | 'group' | 'category')?][] = [
    ['Amazon EC2'], ['Amazon Simple Storage Service'], ['Amazon RDS'], ['AWS Lambda'], ['Elastic Load Balancing'], ['Amazon Route 53'],
    ['Amazon EC2 Instance', 'resource'], ['Private subnet', 'group'], ['Public subnet', 'group'], ['Virtual private cloud VPC', 'group'], ['Compute', 'category'],
  ]
  const aws = pack('aws', names)
  const found = (data: NodeData, type = 'service'): string | null => {
    const file = resolve([aws], node('n', type, { provider: 'aws', ...data }))
    return file && names[Number(/(\d+)\.svg$/.exec(file)![1])]![0]
  }

  it.each([
    ['Amazon EC2', 'Amazon EC2'], ['EC2', 'Amazon EC2'], ['AWS EC2', 'Amazon EC2'], ['S3', 'Amazon Simple Storage Service'], ['Lambda function', 'AWS Lambda'],
    ['RDS for PostgreSQL', 'Amazon RDS'], ['Route53', 'Amazon Route 53'], ['Application Load Balancer', 'Elastic Load Balancing'], ['Something of our own', null], ['Service', null],
  ])('%s: %s', (name, icon) => {
    expect(found({ service: name })).toBe(icon)
  })

  it('a frame takes a group’s icon, and a named icon goes before the service', () => {
    expect(found({ scope: 'subnet', exposure: 'public' }, 'zone')).toBe('Public subnet')
    expect(found({ scope: 'subnet' }, 'zone')).toBe('Private subnet')
    expect(found({ scope: 'vpc' }, 'zone')).toBe('Virtual private cloud VPC')
    expect(found({ service: 'EC2', icon: 'Amazon-RDS.svg' })).toBe('Amazon RDS')
  })

  it('only in packs of its vendor', () => {
    expect(resolve([aws], node('n', 'service', { provider: 'gcp', service: 'EC2' }))).toBeNull()
    expect(resolve([aws], node('n', 'service', { service: 'EC2' }))).toBeNull()
  })
})

it('file names of the vendors', () => {
  for (const [stem, name] of [['Arch_Amazon-EC2_64', 'Amazon EC2'], ['10121-icon-service-Azure-Cosmos-DB', 'Azure Cosmos DB'], ['BigQuery-512-color', 'BigQuery'], ['Res_Amazon-S3_Bucket_48_Dark', 'Amazon S3 Bucket']]) {
    expect(nameFromStem(stem!)).toBe(name)
  }
  expect(variantScore('a/64/x_64.svg')).toBeGreaterThan(variantScore('a/16/x_16.svg'))
  expect(variantScore('a/x_64.svg')).toBeGreaterThan(variantScore('a/x_64_Dark.svg'))
})

it.each([
  ['torch', 'pytorch'], ['PostgreSQL 16', 'postgresql'], ['DynamoDB', 'amazondynamodb'], ['AWS DynamoDB', 'amazondynamodb'], ['Cosmos DB', 'azurecosmosdb'],
  ['ElastiCache for Redis', 'amazonelasticache'], ['Google Cloud Firestore', 'googlefirestore'], ['Cloud Spanner', 'googlespanner'], ['SQL Server 2022', 'microsoftsqlserver'],
  ['Redis', 'redis'], ['Database', null], ['SQL', null], ['Amazon Relational Database Service', 'amazonrds'], ['MySQL', 'mysql'], ['PostgreSQL', 'postgresql'],
])('the logo of %s is %s', (name, slug) => {
  expect(matchTech(name)).toBe(slug)
})
