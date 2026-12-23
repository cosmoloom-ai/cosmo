import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { link, linkState, pathHas, pathIn, pathWith, state } from '../../src/core/cli_path'
import { useTemp } from './util/temp'

const temp = useTemp()

it('needs a command shipped with the program', async () => {
  expect(await state()).toEqual({ kind: 'no_cli' })
})

describe.runIf(process.platform !== 'win32')('the link in ~/.local/bin', () => {
  const cli = (): string => temp.write(temp.at('app', 'cosmo'), '')
  const place = (): string => temp.home('.local', 'bin', 'cosmo')

  it('is made once, and again after the app moved', () => {
    const shipped = cli()
    expect(linkState(shipped)).toEqual({ kind: 'not_registered', path: place() })
    expect(link(shipped)).toBe(place())
    expect(link(shipped)).toBe(place())
    expect(linkState(shipped)).toEqual({ kind: 'registered', path: place() })
    fs.renameSync(temp.at('app'), temp.at('moved'))
    expect(linkState(temp.at('moved', 'cosmo')).kind).toBe('not_registered')
    link(temp.at('moved', 'cosmo'))
    expect(fs.readlinkSync(place())).toBe(temp.at('moved', 'cosmo'))
  })

  it('never replaces another command', () => {
    const shipped = cli()
    temp.write(place(), 'mine')
    expect(linkState(shipped).kind).toBe('blocked')
    expect(() => link(shipped)).toThrow(`${place()} already exists and is not Cosmo's`)
    expect(temp.read(place())).toBe('mine')
  })
})

it('compares and extends a Path value of Windows', () => {
  const folder = 'C:\\Program Files\\Cosmo'
  expect(pathHas('C:\\Windows;c:/program files/cosmo\\;D:\\x', folder)).toBe(true)
  expect(pathHas('C:\\Windows;C:\\Program Files\\Cosmo2;', folder)).toBe(false)
  expect(pathWith('%USERPROFILE%\\bin;', folder)).toBe(`%USERPROFILE%\\bin;${folder}`)
  expect(pathWith('', folder)).toBe(folder)
  process.env.COSMO_TEST_FILES = 'C:\\Program Files'
  expect(pathHas('%COSMO_TEST_FILES%\\Cosmo;%COSMO_TEST_NONE%\\x', folder)).toBe(true)
  delete process.env.COSMO_TEST_FILES
})

it('reads the Path of an exported registry key with its variables', () => {
  const bytes = [...Buffer.from('%USERPROFILE%\\bin;C:\\Größe\0', 'utf16le')].map((b) => b.toString(16).padStart(2, '0')).join(',')
  const lines = bytes.replace(/((?:..,){22})/g, '$1\\\r\n  ')
  const exported = (value: string): string => `Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Environment]\r\n"OldPath"="x"\r\n${value}"TEMP"=hex(2):25,00\r\n\r\n`
  expect(lines.split('\n').length).toBeGreaterThan(2)
  expect(pathIn(exported(`"Path"=hex(2):${lines}\r\n`))).toBe('%USERPROFILE%\\bin;C:\\Größe')
  expect(pathIn(exported('"PATH"="C:\\\\Tools;D:\\\\x\\\\"\r\n'))).toBe('C:\\Tools;D:\\x\\')
  expect(pathIn(exported(''))).toBe('')
})
