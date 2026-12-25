import { expect, it } from 'vitest'
import { parse } from '../../src/core/contracts'
import { designGuide } from '../../src/core/design_guide'
import { bitsOf, fieldsToText, layoutOf, readField, textToFields } from '../../src/core/packets'
import { Store } from '../../src/core/store'

it.each([
  ['uint32 no little endian "bu veri numarasi"', ['uint32', 'no', 'little', 'bu veri numarasi']],
  ['int8   control  -       "control"', ['int8', 'control', '', 'control']],
  ['- uint16 crc big-endian CRC-16 of all before it', ['uint16', 'crc', 'big', 'CRC-16 of all before it']],
  ['uint8_t data[16]; // what was measured', ['uint8_t[16]', 'data', '', 'what was measured']],
  ['float speed', ['float', 'speed', '', '']],
  ['unsigned short port BE', ['ushort', 'port', 'big', '']],
  ['uint16 count little of all samples', ['uint16', 'count', 'little', 'of all samples']],
  ['---', null], ['', null], ['# a remark', null]
])('reads %j', (line, expected) => {
  const field = textToFields(line)[0]
  expect(field ? [field.type, field.name, field.endian, field.note] : null).toEqual(expected)
})

it('writes a field as it reads it', () => {
  const text = 'uint32 no little "bu veri numarası"\nint8 control - "control"\nuint8[length] data -'
  expect(fieldsToText(textToFields(text))).toBe(text)
})

it.each([['uint32', 32], ['int8', 8], ['u16', 16], ['uint24_t', 24], ['f64', 64], ['float', 32], ['double', 64], ['bool', 8], ['uint8:3', 3], ['bits4', 4], ['Header', null], ['string', null]])('%s has %j bits', (type, bits) => {
  expect(bitsOf(type)).toBe(bits)
})

const placesOf = (text: string, types?: Parameters<typeof layoutOf>[1], order?: string): [string[], string] => {
  const { fields, size } = layoutOf(textToFields(text), types, order)
  return [fields.map((field) => [field.offset, field.size, field.name, field.endian].join(' ').trim()), size]
}

it('counts where each field lies', () => {
  expect(placesOf('uint32 no\nint8 control\nuint16[4] samples big\nchar[8] name', undefined, 'little')).toEqual([['0 4 no little', '4 1 control', '5 8 samples big', '13 8 name'], '21'])
  expect(placesOf('uint8:3 mode\nuint8:5 rest\nuint8 next')).toEqual([['0 3 bit mode', '0.3 5 bit rest', '1 1 next'], '2'])
})

it('names what only the message says', () => {
  expect(placesOf('uint16 length\nuint8[length] data\nuint16[count] more\nuint32 crc')).toEqual([['0 2 length', '2 length data', '2 + length 2 × count more', '2 + length + 2 × count 4 crc'], '6 + length + 2 × count'])
  expect(placesOf('string name\nuint8 end')[0]).toEqual(['0 ? name', '? 1 end'])
})

it('opens types of the file, and is not caught by one inside itself', () => {
  const types = new Map([['Header', textToFields('uint32 no\nuint8 kind')], ['Loop', textToFields('uint8 a\nLoop again')]])
  expect(placesOf('Header head\nint8 control', types, 'big')).toEqual([['0 5 head', '0 4 no big', '4 1 kind', '5 1 control'], '6'])
  expect(placesOf('Header[2] heads\nuint8 end', types)[0][0]).toBe('0 10 heads')
  expect(layoutOf(textToFields('Loop l'), types).fields.length).toBeLessThan(40)
})

it('reads the contract the guide shows', async () => {
  const guide = await designGuide(new Store('/none'), 'contract', null)
  const doc = await parse(/```yaml\n([\s\S]*?)```/.exec(guide)![1]!)
  expect(doc).toMatchObject({ spec: 'packets', title: 'Motor control', servers: ['control: udp://192.168.1.20:5005'], op_count: 1 })
  const [message] = doc.sections[0]!.ops
  expect(message).toMatchObject({ method: 'UDP', path: 'SetSpeed', id: '0x01', way: 'panel → motor', summary: 'Sets the speed' })
  expect(message!.messages[0]!.packet).toMatchObject({ size: '5', fields: [{ name: 'header', depth: 0 }, { name: 'no', endian: 'little', note: 'number of the message', depth: 1 }, { name: 'control', offset: '4', note: 'what to do' }] })
  expect(doc.schemas).toMatchObject([{ title: 'Header', packet: { size: '4' } }])
})

it('takes fields as text, as lines and as mappings', async () => {
  const doc = await parse(`packets: 1
messages:
  A:
    fields: |
      uint32 no little endian "bu veri numarasi"

      int8   control  -       "control"
  B:
    fields:
      - uint32 no little endian "bu veri: numarasi"
      - int8 control - "control"
  C:
    fields:
      - { type: uint32, name: no, endian: little, description: "bu veri numarasi" }
      - { type: int8, name: control, description: control }
`)
  for (const { messages } of doc.sections[0]!.ops) {
    expect(messages[0]!.packet).toMatchObject({ size: '5', fields: [{ type: 'uint32', name: 'no', endian: 'little' }, { type: 'int8', name: 'control', offset: '4', endian: '', note: 'control' }] })
  }
  expect(doc.sections[0]!.ops.map(({ method }) => method)).toEqual(['PACKET', 'PACKET', 'PACKET'])
})

it('is no field without a name', () => {
  expect(readField('uint32')).toBeNull()
})
