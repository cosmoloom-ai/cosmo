import { expect, it } from 'vitest'
import { fullPath, inProject } from '../../src/renderer/lib/paths'

it('a path is copied as the system writes it (F12)', () => {
  expect(fullPath('/home/me/shop', 'src/cart.ts')).toBe('/home/me/shop/src/cart.ts')
  expect(fullPath('C:\\Users\\me\\shop', 'src/cart.ts')).toBe('C:\\Users\\me\\shop\\src\\cart.ts')
  expect(fullPath('\\\\wsl.localhost\\Ubuntu\\shop', 'src/cart.ts')).toBe('\\\\wsl.localhost\\Ubuntu\\shop\\src\\cart.ts')
})

it('a file of the project is one file, however a link writes its path (F12)', () => {
  expect(inProject('/home/me/shop', '/home/me/shop/src/cart.ts')).toBe('src/cart.ts')
  expect(inProject('/home/me/shop', '/home/me/shop-old/src/cart.ts')).toBe('/home/me/shop-old/src/cart.ts')
  for (const file of ['C:\\Users\\me\\shop\\src\\cart.ts', 'c:/users/me/shop/src/cart.ts']) expect(inProject('C:\\Users\\me\\shop', file)).toBe('src/cart.ts')
  expect(inProject('C:\\Users\\me\\shop', 'D:\\notes.md')).toBe('D:\\notes.md')
  expect(inProject('C:\\Users\\me\\shop', 'src/cart.ts')).toBe('src/cart.ts')
})
