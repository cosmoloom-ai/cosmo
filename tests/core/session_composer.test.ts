import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { folder, write } from './util/session'
import * as i18n from '../../src/core/i18n'
import {
  filterSlash, mentionEntries, Places, rankMentions, replaceToken, replyQuote, selectionQuote, slashItems, tokenAt
} from '../../src/core/session/composer'

describe('tokens', () => {
  it('open at the start or after a space', () => {
    expect(tokenAt('fix @src/ma', 11, '@')).toEqual({ start: 4, query: 'src/ma' })
    expect(tokenAt('/rev', 4, '/')).toEqual({ start: 0, query: 'rev' })
    expect(tokenAt('/', 1, '/')).toEqual({ start: 0, query: '' })
    // Not inside a word, not after a space ended it, not with the cursor before the sign.
    expect([tokenAt('a/b', 3, '/'), tokenAt('@src done', 9, '@'), tokenAt('/rev', 0, '/')]).toEqual([null, null, null])
    // Letters of any script and line ends.
    expect(tokenAt('\u00e7ay \u{1f600}\n@\u0131\u015f', 10, '@')).toEqual({ start: 7, query: '\u0131\u015f' })
  })

  it('are replaced with a space after', () => {
    const [text, at] = replaceToken('see @ma now', tokenAt('see @ma now', 7, '@')!, 7, '@src/main.rs')
    expect(text).toBe('see @src/main.rs now')
    expect(text.slice(at)).toBe('now')
    expect(replaceToken('/re', { start: 0, query: 're' }, 3, '/review')).toEqual(['/review ', 8])
    expect(replaceToken('/bt', { start: 0, query: 'bt' }, 3, '/btw ')).toEqual(['/btw ', 5])
  })
})

describe('mentions', () => {
  it('rank names first', () => {
    const entries = mentionEntries(['src/main.rs', 'src/app/mainframe.rs', 'docs/domain.md', 'README.md'])
    expect(entries.filter((e) => e.dir).map((e) => e.path)).toEqual(['docs/', 'src/', 'src/app/'])
    expect(rankMentions('main', entries, 3).map((e) => e.path)).toEqual(['src/main.rs', 'src/app/mainframe.rs', 'docs/domain.md'])
    expect(rankMentions('app', entries, 1)).toEqual([{ path: 'src/app/', dir: true }])
    expect(rankMentions('smr', entries, 1)).toEqual([{ path: 'src/main.rs', dir: false }])
    expect(rankMentions('zzz', entries, 5)).toEqual([])
    expect(rankMentions('', entries, 2)).toHaveLength(2)
  })

  it('stay quick in a large project', () => {
    const files = Array.from({ length: 50_000 }, (_, i) => `packages/p${i % 300}/src/module${i}.ts`)
    const began = performance.now()
    const entries = mentionEntries(files)
    for (const query of ['m', 'mo', 'module4', 'pkgmod']) rankMentions(query, entries, 20)
    expect(performance.now() - began).toBeLessThan(2000)
  })
})

describe('commands', () => {
  it('and skills are listed for each agent', async () => {
    const base = folder('composer')
    const at = (...parts: string[]): string => path.join(base, ...parts)
    write(at('proj/.claude/commands/ship.md'), '---\ndescription: Ship it\nargument-hint: [branch]\n---\nDo it')
    write(at('proj/.claude/commands/frontend/lint.md'), '# Lint the UI\n')
    write(at('proj/.claude/commands/review.md'), "---\ndescription: 'Our review'\n---\n")
    write(at('claude/commands/ship.md'), 'The user has one of that name too')
    write(at('codex/prompts/fix.md'), 'Fix the build')
    for (const agent of ['claude', 'codex']) write(at(agent, 'skills/pdf/SKILL.md'), '---\nname: pdf\ndescription: Read PDFs\n---\n')
    const places: Places = { home: at('home'), cwd: at('proj'), claude: at('claude'), codex: at('codex') }

    const claude = await slashItems('claude_code', places)
    const named = (name: string) => claude.filter((i) => i.name === name)
    expect(named('ship')).toEqual([{ kind: 'command', name: 'ship', description: 'Ship it', hint: '[branch]', insert: '/ship' }])
    expect(named('frontend:lint')).toMatchObject([{ description: 'Lint the UI', insert: '/frontend:lint' }])
    // The project's own takes the place of Claude's.
    expect(named('review')).toMatchObject([{ description: 'Our review' }])
    expect(named('pdf')).toMatchObject([{ kind: 'skill', insert: '/pdf', description: 'Read PDFs' }])

    const codex = await slashItems('codex', places)
    expect(codex.find((i) => i.kind === 'skill')).toMatchObject({ name: 'pdf', insert: '$pdf' })
    expect(codex.find((i) => i.name === 'prompts:fix')).toMatchObject({ description: 'Fix the build', insert: '/prompts:fix' })
    for (const items of [claude, codex, await slashItems('aider', places)]) {
      // What Cosmo does itself.
      expect(items.filter((i) => ['fork', 'btw', 'side', 'exit'].includes(i.name)).map((i) => i.insert)).toEqual(['/fork', '/btw', '/side', '/exit'])
      const kinds = items.map((i) => i.kind)
      expect(kinds).toEqual(kinds.toSorted())
    }

    const found = filterSlash(claude, 're', 20)
    // A name that starts with it first, commands before skills.
    expect(found[0]!.name).toBe('review')
    expect(found.at(-1)).toMatchObject({ kind: 'skill', name: 'pdf' })
    expect(filterSlash(claude, 'lint', 5)[0]!.name).toBe('frontend:lint')
    expect(filterSlash(claude, 'nothing like it', 5)).toEqual([])
  })

  it('say in the user’s language what they do, also the skills of Cosmo', async () => {
    const home = folder()
    onTestFinished(() => i18n.setLocale('en'))
    for (const [name, text] of [['cosmo-uml', '  short-description: draw UML diagrams'], ['mine', '  short-description: mine alone']]) {
      write(path.join(home, '.claude/skills', name!, 'SKILL.md'), `---\nname: ${name}\ndescription: In full.\nmetadata:\n${text}\n---\n`)
    }
    i18n.setLocale('tr')
    const items = await slashItems('claude_code', { home, cwd: home, claude: home, codex: home })
    const about = (name: string) => items.find((item) => item.name === name)
    expect(about('compact')).toMatchObject({ description: 'Bağlamda yer açmak için konuşmayı özetler' })
    expect(about('btw')).toMatchObject({ hint: '<soru>' })
    expect([about('cosmo-uml')!.description, about('mine')!.description]).toEqual(['UML diyagramları çizer', 'In full.'])
    // Every command has a text: a key alone would show itself.
    expect([...items, ...await slashItems('codex', { home, cwd: home, claude: home, codex: home })].filter(({ description }) => description.startsWith('slash.'))).toEqual([])
  })

  it('come from the folders the user has', () => {
    const home = process.env.COSMO_HOME_DIR!
    expect(Places.user('/w')).toEqual({ home, cwd: '/w', claude: path.join(home, '.claude'), codex: path.join(home, '.codex') })
  })
})

describe('quotes', () => {
  it('quote each line', () => {
    expect(replyQuote('line one\nline two', 200)).toBe('> line one\n> line two')
    expect(replyQuote('It runs:\n\n```sh\nnpm test\n```\n\nThen it ends.\n```\nopen', 200)).toBe('> It runs:\n> …\n> Then it ends.\n> …')
    expect(replyQuote('```\nonly code\n```', 200)).toBe('> ```\n> only code\n> ```')
    expect(replyQuote(Array(20).fill('x').join('\n'), 200).split('\n')).toHaveLength(6)
    expect(selectionQuote('a\nb')).toBe('> a\n> b\n\n')
  })
})
