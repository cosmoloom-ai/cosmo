import { describe, expect, it } from 'vitest'
import type { Diagram } from '../../src/core/diagrams/model'
import { parse } from '../../src/core/mermaid_parse'

const nodes = (d: Diagram): string[] => d.nodes.map((n) => `${n.id}:${n.type}:${n.label}`)
const edges = (d: Diagram): string[] => d.edges.map((e) => `${e.source}>${e.target}${e.label ? `|${e.label}` : ''}`)
const flow = (...lines: string[]): Diagram => parse(['flowchart TD', ...lines].join('\n'))!

describe('flowcharts', () => {
  it('reads shapes, labels, chains and groups', () => {
    const d = parse(
      'flowchart LR\n  A([Start]) --> B{Ok?}\n  B -->|yes| C[Done]\n  B -- no --> D(Retry) --> B\n  C & D -.-> E((End))\n  %% comment\n  classDef x fill:#f00\n',
    )!
    expect(nodes(d)).toEqual(['A:start:Start', 'B:decision:Ok?', 'C:action:Done', 'D:action:Retry', 'E:action:End'])
    expect(edges(d)).toEqual(['A>B', 'B>C|yes', 'B>D|no', 'D>B', 'C>E', 'D>E'])
    expect(d.edges.map((e) => e.type)).toEqual(['navigate', 'navigate', 'navigate', 'navigate', 'dependency', 'dependency'])
    expect(d.meta).toEqual({ direction: 'LR' })
  })

  it('turns subgraphs into frames', () => {
    const d = parse('graph TD\nx --> api\nsubgraph api [API]\n  a --> b\n  subgraph Data store\n    c\n  end\nend\nb --> d\n')!
    const frame = d.nodes.find((n) => n.id === 'api')!
    expect([frame.type, frame.label]).toEqual(['zone', 'API'])
    expect(frame.data.contains).toEqual(['a', 'b', 'Data store'])
    expect(d.nodes.find((n) => n.id === 'Data store')?.data.contains).toEqual(['c'])
  })

  it('puts a node named before its subgraph inside it', () => {
    expect(flow('a --> b', 'subgraph g', 'b', 'end').nodes.find((n) => n.id === 'g')?.data.contains).toEqual(['b'])
  })

  it('reads every kind of link', () => {
    const d = flow('a --- b', 'a --x b', 'a --o b', 'a <--> b', 'a ----> b', 'a ==> b', 'a == thick ==> b', 'a -. maybe .-> b', 'a -.- b', 'a--text-->b', 'a e1@--> b', 'a ~~~ b')
    expect(edges(d)).toEqual(['a>b', 'a>b', 'a>b', 'a>b', 'a>b', 'a>b', 'a>b|thick', 'a>b|maybe', 'a>b', 'a>b|text', 'a>b'])
    expect(d.edges.filter((e) => e.type === 'dependency')).toHaveLength(2)
  })

  it('keeps signs that belong to a text', () => {
    const d = flow('a["Q&A: 100%% [draft]; ok"] --> b[R&D]', 'c["x --> y"] -->|"a|b"| d["say #quot;hi#quot;<br/>twice"]')
    expect(nodes(d)).toEqual(['a:action:Q&A: 100%% [draft]; ok', 'b:action:R&D', 'c:action:x --> y', 'd:action:say "hi" twice'])
    expect(edges(d)).toEqual(['a>b', 'c>d|a|b'])
  })

  it('keeps nodes whose names start like a keyword', () => {
    const d = flow('styles --> clicks', 'classroom --> directions', 'my-node --> b', 'click a "https://example.com"', 'style a fill:#fff', 'direction LR')
    expect(edges(d)).toEqual(['styles>clicks', 'classroom>directions', 'my-node>b'])
    expect(d.nodes).toHaveLength(6)
  })

  it('reads one-line diagrams, directives and a title', () => {
    const d = parse('---\ntitle: Orders\n---\n%%{init: {\n "theme": "dark"\n}}%%\ngraph LR; A-->B; B-->C %% why\n')!
    expect([d.title, edges(d)]).toEqual(['Orders', ['A>B', 'B>C']])
  })

  it('reads labels given as attributes', () => {
    expect(nodes(flow('a@{ shape: rect, label: "First step" } --> b'))).toEqual(['a:action:First step', 'b:action:b'])
  })

  it('makes a stadium that only has arrows in an end', () => {
    expect(nodes(flow('a([Go]) --> b([Stop])'))).toEqual(['a:start:Go', 'b:end:Stop'])
  })
})

describe('sequence diagrams', () => {
  it('reads participants, messages and fragments', () => {
    const d = parse('sequenceDiagram\n  participant A as Alice\n  actor B\n  A->>B: hi\n  loop every day\n  B-->>A: hey\n  end\n  A-)B: later\n')!
    expect(d.kind).toBe('uml-sequence')
    expect(nodes(d)).toEqual(['A:participant:Alice', 'B:actor:B'])
    expect(edges(d)).toEqual(['A>B|hi', 'B>A|hey', 'A>B|later'])
    expect(d.edges.map((e) => [e.data.order, e.data.messageType, e.data.fragment ?? null])).toEqual([
      [1, 'sync', null],
      [2, 'reply', 'loop every day'],
      [3, 'async', null],
    ])
  })

  it('goes back to the outer fragment after an inner one', () => {
    const d = parse('sequenceDiagram\nalt paid\nA->>B: 1\nloop each\nA->>B: 2\nend\nA->>B: 3\nelse not paid\nA->>B: 4\nend\npar one\nA->>B: 5\nand two\nA->>B: 6\nend\nA->>B: 7')!
    expect(d.edges.map((e) => e.data.fragment ?? null)).toEqual(['alt paid', 'loop each', 'alt paid', 'else not paid', 'par one', 'and two', null])
  })

  it('reads notes, activations, colours and signs in names and texts', () => {
    const d = parse('sequenceDiagram\nautonumber\nrect rgb(0,0,0)\nmy-xbox->>+B: a -> b: c\nB--x-my-xbox: no\nend\nactivate B\nNote over my-xbox,B: Remember this')!
    expect(edges(d)).toEqual(['my-xbox>B|a -> b: c', 'B>my-xbox|no'])
    expect(d.nodes.at(-1)).toMatchObject({ type: 'note', label: 'Remember this' })
  })
})

it('reads non-ASCII text', () => {
  const d = flow('Başla --> Bitir', 'A:::sınıf --> B[Çıkış]', 'Ölç -- evet ü --> Şu', 'İ -->|ğ| Ö')
  expect(edges(d)).toEqual(['Başla>Bitir', 'A>B', 'Ölç>Şu|evet ü', 'İ>Ö|ğ'])
  expect(d.nodes.find((n) => n.id === 'B')?.label).toBe('Çıkış')
  const seq = parse('sequenceDiagram\n  participant Ş as Şule\n  Ş->>Ü: merhaba dünya\n')!
  expect(nodes(seq)).toEqual(['Ş:participant:Şule', 'Ü:participant:Ü'])
  expect(edges(seq)).toEqual(['Ş>Ü|merhaba dünya'])
})

it('reads a block that is still being written, cut at any place', () => {
  const blocks = [
    'flowchart LR\n  A([Başla]) --> B{Ok?}\n  subgraph s ["Frame"]\n  B -- no --> D("x --> y")\n  B -. maybe .-> E[[z]]\n  end\n  B -->|"yes"| C@{ label: "Done" }\n',
    '---\ntitle: T\n---\nsequenceDiagram\n  participant A as Ayşe\n  alt is ok\n  A->>B: hi\n  else no\n  Note over A: n\n  end\n',
  ]
  for (const text of blocks) {
    for (let end = 0; end <= text.length; end++) {
      const d = parse(text.slice(0, end))
      const ids = new Set(d?.nodes.map((n) => n.id))
      for (const e of d?.edges ?? []) expect(ids.has(e.source) && ids.has(e.target)).toBe(true)
    }
  }
  expect(nodes(flow('A --> B[Not clos'))).toEqual(['A:action:A', 'B:action:Not clos'])
})

it('leaves other notations to someone else', () => {
  expect(parse('pie title x\n"a": 1')).toBeNull()
  expect(parse('')).toBeNull()
  expect(parse('---\ntitle: x')).toBeNull()
})
