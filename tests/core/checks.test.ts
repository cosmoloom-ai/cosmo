import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { checksIn, mostTelling, namedTests, nameOf, outcomeOf, runCheck } from '../../src/core/checks'
import { useTemp } from './util/temp'

const { at, write } = useTemp()

const found = (line: string, root?: string) => checksIn(line, root).checks.map(({ command, whole }) => (whole ? command : `${command} (part)`))

describe('a command line', () => {
  it('has the checks people run, by the way they are run', () => {
    const same = ['npm test', 'npm run lint', 'pnpm test:unit', 'npx vitest run', 'npx tsc --noEmit -p tsconfig.json', 'node --test', 'pytest', 'python -m pytest -q tests', 'uv run pytest', 'cargo test --workspace', 'go test ./...', 'make check', './gradlew test', 'node_modules/.bin/eslint .', 'dotnet test', 'node --test tests/*.test.mjs']
    for (const line of same) expect(found(line)).toEqual([line])
    for (const line of ['ls', 'npm install', 'git commit -m "npm test"', 'cat package.json', 'npm run dev', 'npx vitest --watch', 'eslint . --fix', 'jest -u', 'echo pytest', 'grep -rn "npm test" .']) expect(found(line)).toEqual([])
  })

  it('has them between other commands, without what is only for reading them', () => {
    expect(found('cd app && CI=1 npm test 2>&1 | tail -20')).toEqual(['cd app && npm test'])
    expect(found('cd /home/me/shop && npx tsc --noEmit && npm test > out.txt', '/home/me/shop')).toEqual(['npx tsc --noEmit', 'npm test'])
    expect(found('cd /home/me/shop/web/ && npm test', '/home/me/shop')).toEqual(['cd web && npm test'])
    expect(found('cd /elsewhere && npm test', '/home/me/shop')).toEqual([])
    expect(found('cd ../other && npm test', '/home/me/shop')).toEqual([])
    expect(found('timeout 60 npm test; echo "exit $?"')).toEqual(['npm test'])
    // Not all of it is there.
    expect(found('npm test -- --reporter=verbose --some…')).toEqual([])
    expect(found('for f in tests/*; do node --test $f; done')).toEqual([])
  })

  it('tells a part from the whole', () => {
    for (const line of ['npx vitest run src/cart.test.ts', 'pytest -k cart', 'pytest tests/test_cart.py::test_sum', 'go test ./cart', 'cargo test cart', 'npm test -- cart', 'node --test tests/cart.test.mjs']) expect(found(line)).toEqual([`${line} (part)`])
  })

  it('says when its own success is that of the check', () => {
    const tells = (line: string): boolean => checksIn(line).tells
    expect(['npm test', 'cd app && npm test 2>&1', 'npm run lint && npm test', 'rm -rf out; npm test'].map(tells)).toEqual([true, true, true, true])
    expect(['npm test | tail -5', 'npm test; echo $?', 'npm test || true', 'npm test && git add .'].map(tells)).toEqual([false, false, false, false])
  })
})

const VITEST = `
 RUN  v5.1.2 /shop

 ✓ tests/total.test.ts (3 tests) 2ms
 ❯ tests/cart.test.ts (4 tests | 1 failed) 12ms
     ✓ is empty at first 1ms
     × adds up 8ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/cart.test.ts > adds up
AssertionError: expected 3 to be 4 // Object.is equality

 ❯ tests/cart.test.ts:9:21

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 6 passed (7)
`

describe('what a check printed', () => {
  it('says how it went, also when its end does not', () => {
    expect(outcomeOf(VITEST, null, 2000)).toMatchObject({ ok: false, counts: '6 passed, 1 failed' })
    expect(outcomeOf('ℹ tests 5\nℹ pass 5\nℹ fail 0\n', null, 2000)).toEqual({ ok: true, counts: '5 passed', failures: '' })
    expect(outcomeOf('# tests 5\n# pass 4\n# fail 1\n', null, 2000)).toMatchObject({ ok: false, counts: '4 passed, 1 failed' })
    expect(outcomeOf('=== 1 failed, 5 passed in 0.12s ===', null, 2000)).toMatchObject({ ok: false, counts: '5 passed, 1 failed' })
    expect(outcomeOf('test result: ok. 5 passed; 0 failed; 0 ignored\n\ntest result: ok. 2 passed; 0 failed; 0 ignored', null, 2000)).toMatchObject({ ok: true, counts: '7 passed' })
    expect(outcomeOf("src/a.ts(3,1): error TS2322: Type 'string' is not assignable.", null, 2000)).toMatchObject({ ok: false })
    expect(outcomeOf('✖ 3 problems (3 errors, 0 warnings)', null, 2000)).toMatchObject({ ok: false, counts: '3 failed' })
    expect(outcomeOf('✔ takes 2 errors (0.4ms)\nℹ pass 1\nℹ fail 0', null, 2000)).toMatchObject({ ok: true, counts: '1 passed' })
    expect(outcomeOf('', true, 2000)).toEqual({ ok: true, counts: '', failures: '' })
    // Nobody can tell.
    expect(outcomeOf('something', null, 2000)).toBeNull()
  })

  it('is cut to what went wrong', () => {
    const { failures } = outcomeOf(`\u001b[31m${VITEST}\u001b[39m`, false, 2000)!
    expect(failures).toContain('AssertionError: expected 3 to be 4')
    expect(failures).toContain('tests/cart.test.ts:9:21')
    expect(failures).not.toMatch(/total\.test|is empty at first|\u001b|⎯⎯/)
    expect(nameOf(failures)).toBe('AssertionError: expected 3 to be 4 // Object.is equality')
  })

  it('names every failure before it tells more of the first when there is much of it', () => {
    const noise = Array.from({ length: 400 }, (_, i) => `log line ${i} of a program that talks a lot`)
    const output = [...noise, 'FAIL one', 'Error: first', '    at a.ts:1', ...noise.map((line) => `${line} again`), 'FAIL two', 'Error: second', '    at b.ts:2'].join('\n')
    const { failures } = outcomeOf(output, false, 600)!
    expect(failures.length).toBeLessThan(700)
    for (const text of ['FAIL one', 'Error: first', 'a.ts:1', 'FAIL two', 'Error: second', 'b.ts:2']) expect(failures).toContain(text)
    // One that names nothing: its end says most.
    expect(outcomeOf(noise.join('\n'), false, 300)!.failures).toContain('log line 399')
  })
})

describe('a check that is run', () => {
  const run = (command: string, signal = new AbortController().signal) => runCheck(command, at('.'), { env: { SHOP: 'open' }, most: 500, signal })

  it('says how it went, with what it needs from the project and nobody to wait for', async () => {
    write(at('ok.mjs'), "console.log(process.env.SHOP, process.env.CI, '\\n3 passed')")
    write(at('wrong.mjs'), "console.error('Error: closed')\nprocess.exit(2)")
    expect(await run('node ok.mjs')).toMatchObject({ command: 'node ok.mjs', ok: true, counts: '3 passed', failures: '' })
    expect(await run('node wrong.mjs')).toMatchObject({ ok: false, failures: 'Error: closed' })
  })

  it('names files as they are in the project, however the program writes its folder (R17)', async () => {
    const file = at('src/cart.mjs')
    const ways = [file, file.replaceAll('\\', '/'), pathToFileURL(file).href]
    write(at('names.mjs'), `for (const way of ${JSON.stringify(ways)}) console.error('Error: closed at ' + way + ':3')\nprocess.exit(1)`)
    const { failures } = await run('node names.mjs')
    expect(failures.replaceAll('\\', '/').split('\n')).toEqual(expect.arrayContaining(['Error: closed at src/cart.mjs:3']))
    expect(failures).not.toContain('file:')
    expect(failures.replaceAll('\\', '/')).not.toContain(at('.').replaceAll('\\', '/'))
  })

  it('has no result when it was given up', async () => {
    const job = new AbortController()
    write(at('long.mjs'), 'setTimeout(() => {}, 60_000)')
    const running = run('node long.mjs', job.signal)
    job.abort()
    expect(await running).toMatchObject({ ok: 'unknown' })
  })
})

describe('the tests of a project', () => {
  it('are the ones its files name', async () => {
    const project = (name: string, files: Record<string, string>) => {
      for (const [file, text] of Object.entries(files)) write(at(`${name}/${file}`), text)
      return namedTests(at(name))
    }
    const scripts = (test: string): string => JSON.stringify({ scripts: { test } })
    expect(await project('npm', { 'package.json': scripts('vitest run') })).toEqual({ command: 'npm test', whole: true })
    expect(await project('pnpm', { 'package.json': scripts('jest'), 'pnpm-lock.yaml': '' })).toEqual({ command: 'pnpm test', whole: true })
    expect(await project('new', { 'package.json': scripts('echo "Error: no test specified" && exit 1') })).toBeNull()
    expect(await project('rust', { 'Cargo.toml': '' })).toEqual({ command: 'cargo test', whole: true })
    expect(await project('none', { 'README.md': '' })).toBeNull()
  })

  it('are run once, with the types: not every way somebody ran them', () => {
    const all = ['npm run build', 'npx vitest run', 'npm test', 'npm run lint', 'npm run typecheck', 'npx tsc --noEmit'].map((command) => ({ command }))
    expect(mostTelling(all).map(({ command }) => command)).toEqual(['npm run typecheck', 'npx vitest run'])
    expect(mostTelling([{ command: 'npm run lint' }])).toEqual([])
  })
})
