import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { folder, home, write } from '../util/sandbox'
import { hosts, parseFile, resolve, userConfig, userHosts, userResolve } from '../../../src/core/remote/ssh_config'

function config(text: string, others: Record<string, string> = {}): { file: string; blocks: ReturnType<typeof parseFile> } {
  const dir = folder('ssh')
  for (const [name, content] of Object.entries(others)) write(path.join(dir, name), content)
  const file = write(path.join(dir, 'config'), text)
  return { file, blocks: parseFile(file, dir) }
}

describe('the ssh configuration', () => {
  it('names its hosts and what applies to them', () => {
    const { file, blocks } = config(`
# global settings first
ServerAliveInterval 30
User everyone

Host build b1
    HostName build.internal
    User   deploy
    Port = 2200
    IdentityFile ~/.ssh/build_key
    IdentityFile "~/.ssh/fall back" # the old one

Host *.lab !secret.lab
    User labuser

Host edge
    HostName=%h.example.net
    ProxyCommand none
    ProxyJump jump.example.net
Match exec "true"
    User matched
Host jump.example.net BUILD
    GSSAPIAuthentication yes
    RemoteCommand tmux
`)
    const found = hosts(blocks)
    expect(found.map((h) => h.alias)).toEqual(['build', 'b1', 'edge', 'jump.example.net'])
    const [build, , edge, jump] = found
    expect(build).toMatchObject({
      hostname: 'build.internal', user: 'everyone', port: 2200, identity_files: ['~/.ssh/build_key', '~/.ssh/fall back'], keepalive: true, source: file
    })
    // `none` came first and wins.
    expect(edge).toMatchObject({ hostname: 'edge.example.net', proxy_jump: null, proxy_command: null })
    // What the `Match` holds is left out.
    expect(jump).toMatchObject({ gssapi: true, remote_command: true, user: 'everyone' })
    expect(resolve(blocks, 'a.lab')).toMatchObject({ hostname: 'a.lab', user: 'everyone', remote_command: false })
  })

  it('takes the first value given', () => {
    const { blocks } = config('Host gw\n ProxyJump bastion\n ProxyCommand ssh -W %h:%p other\n User first\nHost *\n User second\n Port 22\n')
    expect(resolve(blocks, 'gw')).toMatchObject({ proxy_jump: 'bastion', proxy_command: null, user: 'first', port: 22 })
    expect(resolve(blocks, 'nowhere')).toMatchObject({ hostname: 'nowhere', user: 'second' })
  })

  it('reads other files in place', () => {
    const { blocks } = config('Include conf.d/*.conf\nHost first\n  User one\nMatch all\n  Include later\nHost last\nInclude loop\nPort 7\n', {
      'conf.d/10-a.conf': 'Host alpha\n  HostName a.example\n',
      'conf.d/20-b.conf': 'Host beta\n  User bee\n',
      'conf.d/notes.txt': 'Host ignored\n',
      later: 'User never\nHost gamma\n',
      loop: 'Include loop\nHost looped\n'
    })
    const found = hosts(blocks)
    expect(found.map((h) => h.alias)).toEqual(['alpha', 'beta', 'first', 'gamma', 'last', 'looped'])
    expect(found[0]!.hostname).toBe('a.example')
    expect(found[1]!.user).toBe('bee')
    expect(resolve(blocks, 'last').port).toBe(7)
    expect(resolve(blocks, 'other').user).toBeNull()
  })

  it.each([
    ['*.example.com', 'WWW.Example.com', true],
    ['web?', 'web1', true],
    ['web?', 'web10', false],
    ['a*b*c', 'aXXbYYc', true],
    ['a*b*c', 'aXXbYY', false],
    ['a.b', 'axb', false],
    ['* !secret', 'SECRET', false],
    ['!negative', 'other', false],
    ['"two words" x', 'x', true]
  ])('Host %s for %s: %s', (patterns, name, applies) => {
    expect(resolve(config(`Host ${patterns}\n  User me\n`).blocks, name).user).toBe(applies ? 'me' : null)
  })

  it('of the user is read under their home, and may be missing', () => {
    expect(userConfig()).toBe(path.join(home, '.ssh', 'config'))
    expect(userHosts()).toEqual([])
    write(userConfig(), 'Include ~/extra\nHost pi\n  HostName %h.lan%%\n')
    write(path.join(home, 'extra'), 'Host far\n  Port 99\n')
    expect(userHosts().map((h) => h.alias)).toEqual(['far', 'pi'])
    expect(userResolve('pi').hostname).toBe('pi.lan%')
  })
})
