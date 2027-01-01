import { expect, it } from 'vitest'
import { deleteColumn, deleteRow, delimiterOf, insertColumn, insertRow, parse, serialize, serializeCell, setCell, sorted, swapColumns, type Table } from '../../src/core/csv'
import { naturalCmp } from '../../src/core/files'
import { within } from '../limits'

const read = (text: string): Table => parse(text, delimiterOf(text, 'x.csv'))
const cells = (table: Table): string[][] => table.rows.map((row) => [...row.cells])

it('text nobody edited is written as it was', () => {
  for (const text of ['a,b\n1,2\n', 'a,b\r\n"x, y","say ""hi"""\r\n', 'a;b\n\n"multi\nline";2', '', '\ufeffh\tx\n1\t2\n', 'x\n\n', '"open', 'a,"b"c\n', 'a\rb,c\n'])
    expect(serialize(read(text))).toBe(text)
  expect(cells(read('a,b\n"x, y",2\n'))).toEqual([['a', 'b'], ['x, y', '2']])
  expect(cells(read('a;b\n\n"multi\nline";2'))).toEqual([['a', 'b'], [''], ['multi\nline', '2']])
  expect(cells(read('"say ""hi""",2'))).toEqual([['say "hi"', '2']])
})

it('an edit writes its record only, and cells keep their quotes', () => {
  let table = read('name,note\r\n"Ann","hi"\r\nBob,plain\r\nCy,\'z\'\r\n')
  const before = table
  table = setCell(setCell(table, 1, 1, 'a, b'), 2, 1, 'say "x"')
  expect(setCell(table, 3, 0, 'Cy')).toBe(table)
  expect(serialize(table)).toBe('name,note\r\n"Ann","a, b"\r\nBob,"say ""x"""\r\nCy,\'z\'\r\n')
  // What undo goes back to.
  expect(serialize(before)).toContain('"Ann","hi"')
  expect(serialize(setCell(setCell(read('"a",b\n'), 0, 0, 'c'), 0, 1, 'd'))).toBe('"c",d\n')
  expect(serialize(setCell(parse('a\tb\n1\t2', '\t'), 1, 1, 'x\ty'))).toBe('a\tb\n1\t"x\ty"')
  expect(serializeCell('1;2', ';', false)).toBe('"1;2"')
  expect(serializeCell('1;2', ',', false)).toBe('1;2')
})

it('adds, removes and moves rows and columns', () => {
  let table = setCell(insertRow(read('a,b\n1,"2"\n'), 2), 2, 0, '3')
  expect(serialize(table)).toBe('a,b\n1,"2"\n3,\n')
  table = insertColumn(table, 1, 'Column 3')
  expect(serialize(table)).toBe('a,Column 3,b\n1,,"2"\n3,,\n')
  table = swapColumns(table, 1, 2)
  expect(serialize(table)).toBe('a,b,Column 3\n1,"2",\n3,,\n')
  table = deleteRow(deleteColumn(table, 2), 1)
  expect(serialize(table)).toBe('a,b\n3,\n')
  expect(serialize(deleteRow(read('a\nb'), 1))).toBe('a')
  // A record of one empty cell is no blank line.
  expect(serialize(setCell(read('a\nb\n'), 1, 0, ''))).toBe('a\n""\n')
  // A record that is too short for the move is filled up.
  expect(serialize(swapColumns(read('a,b,c\n1\n'), 0, 2))).toBe('c,b,a\n,,1\n')
})

it('picks the delimiter from the first line, not from what is in quotes', () => {
  expect(delimiterOf('a;b;c\n1,2,3,4', 'x.csv')).toBe(';')
  expect(delimiterOf('"a;b;c;d",b\n', 'x.csv')).toBe(',')
  expect(delimiterOf('a\tb', 'x.csv')).toBe('\t')
  expect(delimiterOf('a,b', 'x.TSV')).toBe('\t')
  expect(delimiterOf('', 'x.csv')).toBe(',')
})

it('sorts for the view: numbers as numbers, the header first, empty cells last', () => {
  const table = read('n\n10\n9\n\n1,200\n-3\nb2\nb10\n'.replace('1,200', '"1,200"'))
  const column = (direction: 'up' | 'down'): string[] => sorted(table, 0, direction, naturalCmp).map((row) => table.rows[row]!.cells[0]!)
  expect(column('up').filter((v) => !v.startsWith('b'))).toEqual(['n', '-3', '9', '10', '1,200', ''])
  expect(column('down')[0]).toBe('n')
  expect(column('down').at(-1)).toBe('')
  expect(serialize(table)).toBe('n\n10\n9\n\n"1,200"\n-3\nb2\nb10\n')
})

it('reads a megabyte in a moment', () => {
  const text = 'id,name,"a, quoted one",12.5,x\n'.repeat(35_000)
  const start = performance.now()
  expect(read(text).rows).toHaveLength(35_000)
  expect(performance.now() - start).toBeLessThan(within(500))
})

it('stops after the rows it was asked for, however long the rest is (E6)', () => {
  const line = 'one,"two, three",3\n'
  const from = performance.now()
  expect(parse(line.repeat(1_000_000), ',', 5001).rows).toHaveLength(5001)
  expect(performance.now() - from).toBeLessThan(within(300))
})
