Our command line tool can only write HTML. Please let it write other formats too: plain text, text with colours for reading in a terminal, and a complete HTML page. This belongs to the command line tool alone; the library in `src/` stays as it is, and there are no new dependencies.

## Options

- `-f, --format <name>`: `html` (as now, the default), `page`, `text`, `terminal` or `tokens` (the same as `--tokens`, which stays). For another name the tool stops with exit code 1 and an error that contains the wrong name and the names that are possible.
- `--width <columns>`: for `text` and `terminal`, see below. Anything but a whole number above 0 is an error with exit code 1.
- `--css <address>`: for `page`. It may be given several times.

What `html` and `tokens` write does not change. `page`, `text` and `terminal` end with exactly one line break, on standard output as in a file written with `-o`. Options for the Markdown source, such as `--no-gfm`, and the options and extensions of a config file work with all formats.

## `text`

Blocks are separated by one empty line, and no line ends with a space.

- **Paragraphs** keep the line breaks of the source.
- **Headings**: level 1 has a line of `=` below it, level 2 a line of `-`, as long as the longest line of the heading. The others are only their text.
- **Lists**: `- ` or the number (`1. `, `2. `, counted from the start of the list) before each item. All further lines of the item are indented by the length of this mark. Tight lists have no empty lines, loose ones have one between all blocks and items. The text of a task begins with `[x] ` or `[ ] `.
- **Quotes**: `> ` before each line, `>` before an empty one.
- **Code blocks**: as they are, indented by four spaces.
- **Rules**: `---`
- **Tables**: columns as wide as their longest cell, aligned as the source says, with ` | ` between them and a line of `-` with `-+-` below the header:

  ```
  Fruit | Price
  ------+------
  Apple |  1.20
  ```
- **Emphasis, strong, deleted text and inline code** are only their text.
- **Links** are written as `text (address)`, or only the text if it is the address (`mailto:` in front makes no difference). **Images** are their alternative text.
- **HTML**: tags and comments are left out and the text between them stays. The content of `script` and `style` blocks is left out too. `<br>` is a line break, or a space in a table cell.
- **Character references** are decoded where they are not code: the numeric ones, and `amp`, `lt`, `gt`, `quot`, `apos`, `nbsp`.
- **Control characters** other than tabs and line breaks are left out, everywhere and also when they come from a character reference. A document must not be able to steer the terminal of its reader.

With `--width`, paragraphs, headings and what is in lists and quotes are filled up again: as many words in a line as fit, and no line longer than this, indentation and `> ` included. Only a word that is too long by itself may stick out. A hard line break stays one, a no-break space does not break. Code blocks and tables are not touched. One character counts as one column.

## `terminal`

This is `text` with styles (ANSI escape sequences): if you take the sequences out, exactly the `text` output for the same width is left.

- Headings and strong are bold, emphasis is italic, deleted text is struck through, inline code and code blocks have a colour or style of your choice that sets them off, the address of a link is underlined.
- Nested styles add up, and the outer one goes on after the inner one: in `**a *b* c**`, `c` is bold and not italic.
- No style runs on over the end of a line. Each line is complete by itself, also where a paragraph was wrapped.
- If the environment variable `NO_COLOR` is set and not empty, there are no escape sequences.
- Without `--width`, the width is that of the terminal if standard output is one and no `-o` is given.

## `page`

A complete document: `<!DOCTYPE html>`, `<html>`, a `<head>` with `<meta charset="utf-8">`, the title and a `<link rel="stylesheet" href="…">` for each `--css`, in this order, and a `<body>` with just what `html` writes. The title is the text of the first heading of level 1 as `text` would write it, or else the name of the input file without folder and extension, or else `marked`. Title and addresses are escaped.

## Also

Describe the options in the man page (`man/marked.1.md`) and in the part on the command line in `docs/INDEX.md`, and add tests.

The dependencies are installed. The tests run against the build: `npm run build:esbuild`, then `npm run test:unit` and `npm run test:specs`; `npm run test:lint` checks the style.
