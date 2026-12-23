import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert';

const bin = resolve(import.meta.dirname, '../../bin/marked.js');
let dir;

before(async() => {
  dir = await mkdtemp(join(tmpdir(), 'marked-formats-'));
});
after(() => rm(dir, { recursive: true, force: true }));

// Runs the tool in an empty home folder, so that no config file is found.
function run(args, { input = '', env = {} } = {}) {
  return new Promise(done => {
    const child = execFile(process.execPath, [bin, ...args], {
      cwd: dir,
      env: { ...process.env, NO_COLOR: undefined, FORCE_COLOR: undefined, HOME: dir, USERPROFILE: dir, ...env },
    }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function write(format, markdown, ...args) {
  const { code, stdout, stderr } = await run(['--format', format, ...args], { input: markdown });
  assert.strictEqual(stderr, '');
  assert.strictEqual(code, 0);
  return stdout;
}

const text = (...args) => write('text', ...args);
const terminal = (...args) => write('terminal', ...args);
const lines = (...all) => all.join('\n') + '\n';

// What is on after each character: a list of [character, set of attributes] for each line.
function screen(output) {
  const on = new Map();
  const sequence = /\x1b\[([0-9;:]*)m/y;
  const result = [[]];
  const ends = [];
  for (let i = 0; i < output.length;) {
    sequence.lastIndex = i;
    const found = sequence.exec(output);
    if (found) {
      const codes = found[1].split(';').map(Number);
      while (codes.length) {
        const code = codes.shift();
        if (code === 0) on.clear();
        else if (code === 22) ['bold', 'dim'].forEach(name => on.delete(name));
        else if (code >= 23 && code <= 29) on.delete({ 23: 'italic', 24: 'underline', 27: 'inverse', 29: 'strike' }[code]);
        else if (code === 39) on.delete('colour');
        else if (code === 49) on.delete('background');
        else if (code === 38 || code === 48) {
          on.set(code === 38 ? 'colour' : 'background', true);
          codes.splice(0, codes[0] === 5 ? 2 : 4);
        } else if ((code >= 40 && code <= 47) || code >= 100) on.set('background', true);
        else if (code >= 30) on.set('colour', true);
        else on.set({ 1: 'bold', 2: 'dim', 3: 'italic', 4: 'underline', 7: 'inverse', 9: 'strike' }[code] ?? 'other', true);
      }
      i += found[0].length;
      continue;
    }
    if (output[i] === '\n') {
      ends.push([...on.keys()]);
      result.push([]);
    } else {
      result.at(-1).push([output[i], new Set(on.keys())]);
    }
    i++;
  }
  return { lines: result, ends };
}

const plain = output => screen(output).lines.map(line => line.map(([char]) => char).join('')).join('\n');

// The attributes of a word, which must be the same for all its characters.
function look(output, word) {
  for (const line of screen(output).lines) {
    const at = line.map(([char]) => char).join('').indexOf(word);
    if (at === -1) continue;
    const all = line.slice(at, at + word.length).map(([, on]) => [...on].sort().join(' '));
    assert.strictEqual(new Set(all).size, 1, `${word} has one look`);
    return all[0].split(' ').filter(Boolean);
  }
  assert.fail(`${word} is not in the output`);
}

// Other attributes, such as a colour, are the choice of the author.
function has(output, word, on, off = []) {
  const found = look(output, word);
  for (const name of on) assert.ok(found.includes(name), `${word} is ${name}`);
  for (const name of off) assert.ok(!found.includes(name), `${word} is not ${name}`);
}

describe('--format', () => {
  it('html is the default and does not change', async() => {
    const { stdout } = await run(['-s', '# a\n\nb']);
    assert.strictEqual(stdout, '<h1>a</h1>\n<p>b</p>\n\n');
    assert.strictEqual((await run(['--format', 'html', '-s', '# a\n\nb'])).stdout, stdout);
  });

  it('tokens is the same as --tokens', async() => {
    const { stdout } = await run(['--tokens', '-s', '*a*']);
    assert.strictEqual((await run(['--format=tokens', '-s', '*a*'])).stdout, stdout);
    assert.strictEqual(JSON.parse(stdout)[0].type, 'paragraph');
  });

  it('has the short form -f', async() => {
    assert.strictEqual((await run(['-f', 'text', '-s', '*a*'])).stdout, 'a\n');
  });

  it('names the possible formats when it does not know one', async() => {
    const { code, stdout, stderr } = await run(['--format', 'docx', '-s', 'a']);
    assert.strictEqual(code, 1);
    assert.strictEqual(stdout, '');
    for (const name of ['docx', 'html', 'page', 'text', 'terminal', 'tokens']) assert.ok(stderr.includes(name), name);
  });

  it('does not accept a wrong width', async() => {
    for (const width of ['0', '-5', '1.5', 'wide', '20px']) {
      const { code, stdout, stderr } = await run(['--format', 'text', `--width=${width}`, '-s', 'a']);
      assert.strictEqual(code, 1, width);
      assert.strictEqual(stdout, '');
      assert.notStrictEqual(stderr, '');
    }
  });

  it('ends with one line break, in a file too', async() => {
    for (const format of ['text', 'terminal', 'page']) {
      const out = join(dir, `${format}.out`);
      const { stdout } = await run(['--format', format, '-s', 'a\n\n- b']);
      assert.match(stdout, /[^\n]\n$/, format);
      await run(['--format', format, '-o', out, '-s', 'a\n\n- b']);
      assert.strictEqual(await readFile(out, 'utf8'), stdout, format);
    }
  });

  it('works with options for the source and with a config file', async() => {
    assert.strictEqual(await text('~~a~~'), 'a\n');
    assert.strictEqual(await text('~~a~~', '--no-gfm'), '~~a~~\n');
    const config = join(dir, 'config.json');
    await writeFile(config, JSON.stringify({ gfm: false }));
    assert.strictEqual(await text('~~a~~', '--config', config), '~~a~~\n');
  });

  it('is described in the man page and the docs', async() => {
    for (const file of ['../../man/marked.1.md', '../../docs/INDEX.md']) {
      const page = await readFile(resolve(import.meta.dirname, file), 'utf8');
      for (const word of ['--format', '--width', '--css', 'terminal']) assert.ok(page.includes(word), `${word} in ${file}`);
    }
  });
});

describe('--format text', () => {
  it('writes paragraphs with their line breaks', async() => {
    assert.strictEqual(await text('one\ntwo  \nthree\n\n\n\nfour\n'), lines('one', 'two', 'three', '', 'four'));
  });

  it('underlines headings of level 1 and 2', async() => {
    assert.strictEqual(await text('# One *big*\ntext\n## Two\n### Three\nend'),
      lines('One big', '=======', '', 'text', '', 'Two', '---', '', 'Three', '', 'end'));
    assert.strictEqual(await text('a longer line\nshort\n==='), lines('a longer line', 'short', '============='));
  });

  it('writes tight lists', async() => {
    assert.strictEqual(await text('* a\n* b\n  c\n   * d\n* e'), lines('- a', '- b', '  c', '  - d', '- e'));
  });

  it('counts from the start of the list and indents by the mark', async() => {
    assert.strictEqual(await text('9. a\n   b\n10. c\n    d'), lines('9. a', '   b', '10. c', '    d'));
  });

  it('writes loose lists', async() => {
    assert.strictEqual(await text('- a\n\n  b\n- c\n\n      code\n'), lines('- a', '', '  b', '', '- c', '', '      code'));
  });

  it('writes tasks', async() => {
    assert.strictEqual(await text('- [x] a\n- [ ] b\n  c'), lines('- [x] a', '- [ ] b', '  c'));
    assert.strictEqual(await text('- [x] a\n\n- [ ] b'), lines('- [x] a', '', '- [ ] b'));
  });

  it('writes quotes', async() => {
    assert.strictEqual(await text('> a\n> b\n>\n> - c\n>\n>   > d'), lines('> a', '> b', '>', '> - c', '>', '>   > d'));
  });

  it('writes code as it is, and rules', async() => {
    assert.strictEqual(await text('```js\nif (a &amp; b) {\n\n  *c*\n}\n```\n\n***\n'),
      lines('    if (a &amp; b) {', '', '      *c*', '    }', '', '---'));
  });

  it('writes tables', async() => {
    assert.strictEqual(await text('| Fruit | Price |\n|---|--:|\n| Apple | 1.20 |'),
      lines('Fruit | Price', '------+------', 'Apple |  1.20'));
    assert.strictEqual(await text('| a | b | c |\n|:-:|---|---|\n| wide *xx* | [l](u) | |\n| y | | z |'),
      lines('   a    | b     | c', '--------+-------+--', 'wide xx | l (u) |', '   y    |       | z'));
  });

  it('writes links and images', async() => {
    assert.strictEqual(await text('[a *b*](https://x.org "t") <https://y.org/?a=1&b=2> <me@y.org> [z][z]\n\n[z]: /z?a&amp;b'),
      'a b (https://x.org) https://y.org/?a=1&b=2 me@y.org z (/z?a&b)\n');
    assert.strictEqual(await text('a ![the *alt* text](p.png) b'), 'a the alt text b\n');
  });

  it('leaves out tags, comments, scripts and styles', async() => {
    assert.strictEqual(await text('a <b class="x">b</b><!-- c -->!<br>d'), lines('a b!', 'd'));
    assert.strictEqual(await text('<div title="a > b">\nHello <i>you</i>\n</div>\n\nend'), lines('Hello you', '', 'end'));
    assert.strictEqual(await text('a\n\n<!-- x\n\ny -->\n\n<style>\n\nb { }\n\n</style>\n\n<script>\nlet c\n</script>\n\nd'), lines('a', '', 'd'));
    assert.strictEqual(await text('| a |\n|---|\n| b<br>c |'), lines('a', '---', 'b c'));
  });

  it('decodes references outside of code', async() => {
    assert.strictEqual(await text('&lt;a&gt; &amp;amp; &#65;&#x42; &quot;c&quot; &apos; `&lt;`'), '<a> &amp; AB "c" \' &lt;\n');
  });

  it('leaves out control characters', async() => {
    assert.strictEqual(await text('a\x1b[31mb&#27;[2Jc&#x1b;de\x07\x7f'), 'a[31mb[2Jcde\n');
    assert.strictEqual(await text('`a\x1bb`\n\n```\nc\x1b]0;d\x07\te\n```\n\n[f](<g\x1bh>)'), lines('ab', '', '    c]0;d\te', '', 'f (gh)'));
  });

  it('has no spaces at the end of a line', async() => {
    const output = await text('-\n- a\n\n  ```\n  b   \n\n  ```\n\n> c\n>\n> d\n\n| e | f |\n|---|---|\n| long | |');
    for (const line of output.split('\n')) assert.doesNotMatch(line, /[ \t]$/);
  });
});

describe('--width', () => {
  it('fills lines up again', async() => {
    assert.strictEqual(await text('aaa bbb\nccc ddd eee', '--width', '11'), lines('aaa bbb ccc', 'ddd eee'));
    assert.strictEqual(await text('aaa bbb\nccc ddd eee', '--width', '10'), lines('aaa bbb', 'ccc ddd', 'eee'));
  });

  it('keeps hard line breaks and no-break spaces', async() => {
    assert.strictEqual(await text('a  \nb c&nbsp;d e', '--width', '5'), lines('a', 'b c\u00a0d', 'e'));
  });

  it('lets a long word stick out', async() => {
    assert.strictEqual(await text('a verylongword b', '--width', '5'), lines('a', 'verylongword', 'b'));
  });

  it('counts what stands before the text in lists and quotes', async() => {
    assert.strictEqual(await text('> 10. aaa bbb ccc\n>     - ddd eee fff', '--width', '13'),
      lines('> 10. aaa bbb', '>     ccc', '>     - ddd', '>       eee', '>       fff'));
  });

  it('underlines the longest line of a heading', async() => {
    assert.strictEqual(await text('# aaaa bb cccccc', '--width', '7'), lines('aaaa bb', 'cccccc', '======='));
  });

  it('does not cut a word at the end of emphasis', async() => {
    assert.strictEqual(await text('aaa **bb**`cc`, d', '--width', '6'), lines('aaa', 'bbcc,', 'd'));
  });

  it('leaves code and tables as they are', async() => {
    assert.strictEqual(await text('```\na long line of code\n```\n\n| a long | table |\n|---|---|\n| b | c |', '--width', '8'),
      lines('    a long line of code', '', 'a long | table', '-------+------', 'b      | c'));
  });
});

describe('--format terminal', () => {
  const sample = '# Title *more*\n\nSome **bold *both* bold2** ~~gone~~ `code` [link](https://x.org) text that goes on\n\n'
    + '> 1. **strong words in a quoted list**\n>\n> ```\n> block\n> ```\n\n| a | **b** |\n|---|--:|\n| `c` | long |\n';

  it('is the text output with styles', async() => {
    for (const width of [[], ['--width', '12'], ['--width', '30']]) {
      const output = await terminal(sample, ...width);
      assert.ok(output.includes('\x1b['));
      assert.strictEqual(plain(output), await text(sample, ...width));
    }
  });

  it('has a style for each kind of text', async() => {
    const output = await terminal(sample);
    has(output, 'Title', ['bold'], ['italic']);
    has(output, 'more', ['bold', 'italic']);
    has(output, 'gone', ['strike'], ['bold', 'italic']);
    has(output, 'https://x.org', ['underline'], ['bold', 'italic', 'strike']);
    assert.deepStrictEqual(look(output, 'Some'), []);
    assert.deepStrictEqual(look(output, 'text that'), []);
    assert.notDeepStrictEqual(look(output, 'code'), []);
    assert.notDeepStrictEqual(look(output, 'block'), []);
  });

  it('adds nested styles up and goes on with the outer one', async() => {
    const output = await terminal(sample);
    has(output, 'bold ', ['bold'], ['italic']);
    has(output, 'both', ['bold', 'italic']);
    has(output, 'bold2', ['bold'], ['italic']);
    const deep = await terminal('*a `b` ~~c **d** e~~ f*');
    has(deep, 'd', ['bold', 'italic', 'strike']);
    has(deep, 'e', ['italic', 'strike'], ['bold']);
    has(deep, 'f', ['italic'], ['bold', 'strike']);
    has(deep, 'b', ['italic'], ['bold']);
  });

  it('ends all styles at the end of a line and begins them again', async() => {
    const output = await terminal('> - **aaa bbb ccc *ddd eee fff***', '--width', '11');
    assert.strictEqual(plain(output), lines('> - aaa bbb', '>   ccc ddd', '>   eee fff'));
    for (const end of screen(output).ends) assert.deepStrictEqual(end, []);
    has(output, 'ccc', ['bold'], ['italic']);
    has(output, 'eee', ['bold', 'italic']);
    const code = await terminal('```\none\ntwo\n```');
    for (const end of screen(code).ends) assert.deepStrictEqual(end, []);
    assert.notDeepStrictEqual(look(code, 'two'), []);
  });

  it('lets through no escape sequence of the document', async() => {
    const output = await terminal('a\x1b]0;b\x07 &#27;[2J `\x1b[5m`');
    assert.doesNotMatch(output.replace(/\x1b\[[0-9;:]*m/g, ''), /[\x1b\x07]/);
    assert.strictEqual(plain(output), await text('a\x1b]0;b\x07 &#27;[2J `\x1b[5m`'));
  });

  it('has no styles with NO_COLOR', async() => {
    const args = ['--format', 'terminal', '--width', '20'];
    const { stdout } = await run(args, { input: sample, env: { NO_COLOR: '1' } });
    assert.strictEqual(stdout, await text(sample, '--width', '20'));
    const empty = await run(args, { input: sample, env: { NO_COLOR: '' } });
    assert.ok(empty.stdout.includes('\x1b['));
  });

  it('takes the width of the terminal it writes to', async() => {
    const { main } = await import('../../bin/main.js');
    const { Writable } = await import('node:stream');
    const words = 'aaa bbb ccc ddd';
    async function inTerminal(...args) {
      let output = '';
      const stdout = new Writable({
        decodeStrings: false,
        write(part, _, done) {
          output += part;
          done();
        },
      });
      stdout.isTTY = true;
      stdout.columns = 7;
      stdout.getWindowSize = () => [7, 24];
      const home = process.env.HOME;
      process.env.HOME = dir;
      let code;
      await main({
        argv: ['node', 'marked', '--format', 'terminal', ...args, '-s', words],
        env: { HOME: dir },
        cwd: () => dir,
        stdout,
        stderr: { write: (_, done) => done?.() },
        exit: value => { code = value; },
      });
      process.env.HOME = home;
      assert.strictEqual(code, 0);
      return output;
    }
    assert.strictEqual(plain(await inTerminal()), lines('aaa bbb', 'ccc ddd'));
    assert.strictEqual(plain(await inTerminal('--width', '11')), lines('aaa bbb ccc', 'ddd'));
    const out = join(dir, 'terminal.txt');
    await inTerminal('-o', out);
    assert.strictEqual(await readFile(out, 'utf8'), lines(words));
  });
});

describe('--format page', () => {
  const page = (...args) => write('page', ...args);
  const title = html => /<title>([^]*?)<\/title>/.exec(html)[1];

  it('is a complete document around the usual html', async() => {
    const markdown = 'a *b*\n\n```js\nc\n```\n';
    const output = await page(markdown);
    assert.match(output, /^<!DOCTYPE html>\s*<html[^>]*>\s*<head>[^]*<meta charset="utf-8">[^]*<\/head>\s*<body>[^]*<\/body>\s*<\/html>\n$/);
    assert.strictEqual(/<body>([^]*)<\/body>/.exec(output)[1].trim(), (await write('html', markdown)).trim());
  });

  it('takes its title from the first heading of level 1', async() => {
    assert.strictEqual(title(await page('## no\n\n# A *b* `c` &amp; <i>d</i> [e](f)\n\n# g')), 'A b c &amp; d e (f)');
    assert.strictEqual(title(await page('# `</title><script>`')), '&lt;/title&gt;&lt;script&gt;');
  });

  it('or else from the file, or else is marked', async() => {
    const file = join(dir, 'my.notes.md');
    await writeFile(file, 'text');
    assert.strictEqual(title((await run(['-f', 'page', '-i', file])).stdout), 'my.notes');
    assert.strictEqual(title((await run(['-f', 'page', file])).stdout), 'my.notes');
    assert.strictEqual(title(await page('text')), 'marked');
  });

  it('links the stylesheets in order', async() => {
    const output = await page('a', '--css', 'a.css', '--css=b.css?x=1&y="2"');
    assert.deepStrictEqual([...output.matchAll(/<link rel="stylesheet" href="([^"]*)">/g)].map(found => found[1]),
      ['a.css', 'b.css?x=1&amp;y=&quot;2&quot;']);
    assert.ok(output.indexOf('b.css') < output.indexOf('</head>'));
  });
});
