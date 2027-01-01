import { describe, expect, it } from 'vitest'
import { Format, MAX_IMPORT_CHARS, detect, import_ } from '../../src/core/diagrams/import'
import { parseModelSummary } from '../../src/core/diagrams/import/summary'
import type { Draft } from '../../src/core/diagrams/import/types'
import { within } from '../limits'

const labels = { inputs: 'In', outputs: 'Out', unknown_device: (bus: string) => bus }

describe('import', () => {
  it.each<[string, Format | null]>([
    ['(export (version "E") (components))', 'kicad_net'],
    ['\uFEFF (kicad_sch (version 1))', 'kicad_sch'],
    ['#MicroXplorer Configuration settings\nMcu.Family=STM32L4', 'cube_mx'],
    ['module top(input a); endmodule', 'verilog'],
    ['entity top is end;', 'vhdl'],
    ['/dts-v1/;\n/ { };', 'devicetree'],
    ['&i2c1 {\n};', 'devicetree'],
    ['{"design": {"components": {}}}', 'vivado_bd'],
    ['<system name="x"><module kind="a" name="b"/></system>', 'qsys'],
    ['Layer (type)  Output Shape  Param #', 'model_summary'],
    ['hello', null],
    ['', null],
  ])('recognises %j as %s', (text, format) => expect(detect(text)).toBe(format))

  it('runs the parser of a format', async () => {
    const d = await import_('\uFEFFmodule top(input a, output b); child u(b, a); endmodule', 'verilog', labels)
    expect(d).toMatchObject({ format: 'verilog', name: 'top' })
    expect(Format.all().map((f) => [Format.name(f), Format.kind(f)])).toHaveLength(9)
    for (const format of Format.all()) expect(await import_('hello', format, labels)).toBeNull()
  })

  it('refuses a text that is too long', async () => {
    await expect(import_('x'.repeat(MAX_IMPORT_CHARS + 1), 'verilog', labels)).rejects.toThrow('longer than 8000000 characters')
  })
})

describe('model summaries', () => {
  const summary = async (text: string): Promise<Draft> => (await parseModelSummary(text))!
  const layers = (d: Draft): unknown[][] => d.diagram.nodes.map((n) => [n.label, n.data.layer, ...(n.type === 'block' ? [n.data.contains] : [n.data.outShape, n.data.paramCount])])
  const edges = (d: Draft): string[] => d.diagram.edges.map((e) => `${e.type} ${e.source} > ${e.target}`)

  it('reads torchinfo with nested blocks', async () => {
    const d = await summary(`==========================================================================================
Layer (type:depth-idx)                   Output Shape              Param #
==========================================================================================
ResNet                                   [1, 1000]                 --
├─Conv2d: 1-1                            [1, 64, 112, 112]         9,408
├─Sequential: 1-2                        [1, 64, 56, 56]           --
│    └─BasicBlock: 2-1                   [1, 64, 56, 56]           (73,984)
│    └─ReLU: 2-2                         [1, 64, 56, 56]           --
├─Linear: 1-3                            [1, 1000]                 513,000
==========================================================================================
Total params: 596,392
Trainable params: 522,408
Non-trainable params: 73,984
Total mult-adds (Units.GIGABYTES): 1.81
`)
    expect([d.name, d.items, d.links]).toEqual(['torchinfo', 4, 3])
    expect(layers(d)).toEqual([
      ['Conv2d', 'Conv2d', '[1, 64, 112, 112]', 9408],
      ['Sequential', 'Sequential', ['BasicBlock', 'ReLU']],
      ['BasicBlock', 'BasicBlock', '[1, 64, 56, 56]', 73984],
      ['ReLU', 'ReLU', '[1, 64, 56, 56]', 0],
      ['Linear', 'Linear', '[1, 1000]', 513000],
    ])
    expect(edges(d)).toEqual(['forward Conv2d > BasicBlock', 'forward BasicBlock > ReLU', 'forward ReLU > Linear'])
    expect(d.diagram.model).toEqual({ tech: 'PyTorch', inputShape: null, outputShape: '[1, 1000]', totalParams: 596392, trainableParams: 522408, flops: '1.81 GMACs', source: 'summary' })
  })

  it('reads torchinfo with variable names and columns in another order', async () => {
    const d = await summary(`Layer (type (var_name):depth-idx)        Kernel Shape    Input Shape     Output Shape    Param #   Mult-Adds
Net (Net)                                --              [1, 3, 8, 8]    [1, 10]         --        --
├─Sequential (body): 1-1                 --              [1, 3, 8, 8]    [1, 4, 8, 8]    --        --
│    └─Conv2d (0): 2-1                   [3, 3]          [1, 3, 8, 8]    [1, 4, 8, 8]    112       7,168
│    └─ReLU (1): 2-2                     --              [1, 4, 8, 8]    [1, 4, 8, 8]    --        --
├─Linear (head): 1-2                     --              [1, 256]        [1, 10]         2,570     2,570`)
    expect(layers(d)).toEqual([
      ['body', 'Sequential', ['n', 'n-2']],
      ['0', 'Conv2d', '[1, 4, 8, 8]', 112],
      ['1', 'ReLU', '[1, 4, 8, 8]', 0],
      ['head', 'Linear', '[1, 10]', 2570],
    ])
    expect(d.diagram.model!.outputShape).toBe('[1, 10]')
  })

  it('reads torchinfo without shapes', async () => {
    const d = await summary('Layer (type:depth-idx)     Param #\nNet                        --\n├─Linear: 1-1              6\n├─Linear: 1-2              (recursive)')
    expect(layers(d)).toEqual([['Linear', 'Linear', null, 6], ['Linear', 'Linear', null, null]])
  })

  it('reads torchsummary', async () => {
    const d = await summary('        Layer (type)               Output Shape         Param #\n================\n            Conv2d-1           [-1, 64, 24, 24]           1,792\n              ReLU-2           [-1, 64, 24, 24]               0\nTotal params: 1,792')
    expect(layers(d)).toEqual([['Conv2d', 'Conv2d', '[-1, 64, 24, 24]', 1792], ['ReLU', 'ReLU', '[-1, 64, 24, 24]', 0]])
    expect(d.name).toBe('torchsummary')
  })

  it('reads Keras with connections, broken names and skip links', async () => {
    const d = await summary(`Model: "res"
__________________________________________________________________________________________________
 Layer (type)                   Output Shape         Param #     Connected to
==================================================================================================
 input_1 (InputLayer)           [(None, 32)]         0           []

 batch_normalization (BatchNor  (None, 32)           128         ['input_1[0][0]']
 malization)

 add (Add)                      (None, 32)           0           ['batch_normalization[0][0]',
                                                                  'input_1[0][0]']
==================================================================================================
Total params: 1,056
`)
    expect(layers(d)).toEqual([['input_1', 'InputLayer', '(None, 32)', 0], ['batch_normalization', 'BatchNormalization', '(None, 32)', 128], ['add', 'Add', '(None, 32)', 0]])
    expect(edges(d)).toEqual(['forward input_1 > batch_normalization', 'forward batch_normalization > add', 'skip input_1 > add'])
    expect(d.diagram.model).toMatchObject({ tech: 'Keras', inputShape: '(None, 32)', totalParams: 1056, trainableParams: null })
  })

  it('reads the boxed table of Keras 3 with cells over several lines', async () => {
    const d = await summary(`Model: "functional"
┏━━━━━━━━━━━━━━━━━━━━━┳━━━━━━━━━━━━━━━━━━━┳━━━━━━━━━━━━┳━━━━━━━━━━━━━━━━━━━┓
┃ Layer (type)        ┃ Output Shape      ┃    Param # ┃ Connected to      ┃
┡━━━━━━━━━━━━━━━━━━━━━╇━━━━━━━━━━━━━━━━━━━╇━━━━━━━━━━━━╇━━━━━━━━━━━━━━━━━━━┩
│ input_layer         │ (None, 224, 224,  │          0 │ -                 │
│ (InputLayer)        │ 3)                │            │                   │
├─────────────────────┼───────────────────┼────────────┼───────────────────┤
│ conv1_conv (Conv2D) │ (None, 112, 112,  │      9,472 │ input_layer[0][0] │
│                     │ 64)               │            │                   │
└─────────────────────┴───────────────────┴────────────┴───────────────────┘
 Total params: 9,472 (37.00 KB)`)
    expect(layers(d)).toEqual([['input_layer', 'InputLayer', '(None, 224, 224, 3)', 0], ['conv1_conv', 'Conv2D', '(None, 112, 112, 64)', 9472]])
    expect(edges(d)).toEqual(['forward input_layer > conv1_conv'])
  })

  it('is done quickly with broken texts', async () => {
    const start = performance.now()
    for (const part of ['\n', ' ', '[1, ', '(None, ', '├─', '│', '--', 'a[0][0', 'Total mult-adds (', ' (', 'Layer (type']) await parseModelSummary(`Layer (type) Output Shape Param #\n(None ${part.repeat(200_000)}`)
    const rows = Array.from({ length: 100_000 }, (_, i) => `├─Linear: 1-${i}   [1, 10]   110`)
    expect((await summary(rows.join('\n'))).items).toBe(100_000)
    expect(performance.now() - start).toBeLessThan(within(5000))
  })
})
