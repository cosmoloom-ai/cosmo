import { describe, expect, it } from 'vitest'
import type { Draft } from '../../src/core/diagrams/import/types'
import { parseVerilog } from '../../src/core/diagrams/import/verilog'
import { parseVhdl } from '../../src/core/diagrams/import/vhdl'
import type { Edge, Node, Port } from '../../src/core/diagrams/model'
import { turnsDuring } from './util/turns'
import { within } from '../limits'

const labels = { inputs: 'Inputs', outputs: 'Outputs', unknown_device: (bus: string) => bus }

const verilog = async (text: string): Promise<Draft> => (await parseVerilog(text, labels))!
const vhdl = async (text: string): Promise<Draft> => (await parseVhdl(text, labels))!
const blocks = (d: Draft): string[] => d.diagram.nodes.filter((n) => n.type === 'ip').map((n) => n.id)
const node = (d: Draft, id: string): Node => d.diagram.nodes.find((n) => n.id === id)!
const port = (d: Draft, id: string, name: string): Port => node(d, id).data.ports!.find((p) => p.name === name)!
const wires = (d: Draft, type?: string): string[] => d.diagram.edges.filter((e) => !type || e.type === type).map((e) => `${e.source}.${e.data.sourcePin} > ${e.target}.${e.data.targetPin}`)
const wire = (d: Draft, source: string, target: string, type = 'signal'): Edge => d.diagram.edges.find((e) => e.source === source && e.target === target && e.type === type)!

describe('Verilog', () => {
  it('joins the signals of a bus and frames clock domains', async () => {
    const d = await verilog(`
      module fifo #(parameter W = 64) (input wire s_axis_aclk, input wire [W-1:0] s_axis_tdata, input wire s_axis_tvalid, output wire s_axis_tready,
                   input wire m_axis_aclk, output wire [W-1:0] m_axis_tdata, output wire m_axis_tvalid, input wire m_axis_tready);
      endmodule
      module src (input wire clk, output wire [63:0] m_axis_tdata, output wire m_axis_tvalid, input wire m_axis_tready); endmodule
      module sink (input wire clk, input wire [63:0] s_axis_tdata, input wire s_axis_tvalid, output wire s_axis_tready); endmodule
      module top (input wire clk_a, input wire clk_b);
        wire [63:0] d; wire v, r; wire [63:0] d2; wire v2, r2;
        src u_src (.clk(clk_a), .m_axis_tdata(d), .m_axis_tvalid(v), .m_axis_tready(r));
        fifo #(.W(64)) u_fifo (.s_axis_aclk(clk_a), .s_axis_tdata(d), .s_axis_tvalid(v), .s_axis_tready(r),
                      .m_axis_aclk(clk_b), .m_axis_tdata(d2), .m_axis_tvalid(v2), .m_axis_tready(r2));
        sink u_sink (.clk(clk_b), .s_axis_tdata(d2), .s_axis_tvalid(v2), .s_axis_tready(r2));
      endmodule`)
    expect([d.name, d.items]).toEqual(['top', 3])
    expect(wires(d, 'signal')).toEqual(['u_src.m_axis > u_fifo.s_axis', 'u_fifo.m_axis > u_sink.s_axis'])
    expect(wire(d, 'u_src', 'u_fifo').data).toMatchObject({ iface: 'AXI4-Stream', width: 64 })
    expect(node(d, 'u_src').data.clockDomain).toBe('clk_a')
    expect(node(d, 'u_fifo').data.clockDomain).toBeUndefined()
    expect(d.diagram.nodes.filter((n) => n.type === 'zone').map((n) => [n.label, n.data.contains])).toEqual([['clk_a', ['u_src']], ['clk_b', ['u_sink']]])
  })

  it('reads AXI4-Lite by the burst signals that are missing', async () => {
    const lite = (extra: string): string => `module m(output m_axi_awvalid, output [31:0] m_axi_wdata${extra && ', output [7:0] m_axi_awlen'}); endmodule
      module s(input s_axi_awvalid, input [31:0] s_axi_wdata${extra && ', input [7:0] s_axi_awlen'}); endmodule
      module top; wire a; wire [31:0] w; wire [7:0] l;
      m u_m(.m_axi_awvalid(a), .m_axi_wdata(w)${extra && ', .m_axi_awlen(l)'}); s u_s(.s_axi_awvalid(a), .s_axi_wdata(w)${extra && ', .s_axi_awlen(l)'}); endmodule`
    expect(wire(await verilog(lite('')), 'u_m', 'u_s').data.iface).toBe('AXI4-Lite')
    expect(wire(await verilog(lite('burst')), 'u_m', 'u_s').data.iface).toBe('AXI4')
  })

  it('keeps the code between two `always @(*)` blocks', async () => {
    const d = await verilog(`module a(output x); endmodule module b(input x); endmodule
      module top; reg r; wire w;
        always @(*) r = 1;
        (* keep = "true" *) a u_a (.x(w));
        b u_b (.x(w));
        always @(*) r = 0;
      endmodule`)
    expect(wires(d)).toEqual(['u_a.x > u_b.x'])
  })

  it('finds instances after functions, in generate blocks, in lists and after macros', async () => {
    const d = await verilog(`module leaf(input a); endmodule
      module top(input clk);
        function f; input a; f = a; endfunction
        leaf u1 (.a(clk));
        case (1) default: begin : x leaf u2 (clk); end endcase
        leaf u3 (.a(clk)), u4 (.a(clk));
        \`CHECK(clk)
        leaf u5 [3:0] (.a(clk));
        generate if (W > 1) begin : g leaf u6 (.a(clk)); end else begin leaf u7 (.a(clk)); end endgenerate
        for (genvar i = 0; i < 4; i++) begin leaf u8 (.a(clk)); end
      endmodule`)
    expect(blocks(d)).toEqual(['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'top_in'])
  })

  it('reads on after a module it cannot read', async () => {
    const d = await verilog('module broken #(parameter A = (1 (input a; endmodule module x(input a); endmodule module top(input a); x u_x(a); endmodule')
    expect(d.name).toBe('top')
    expect(wires(d)).toEqual(['top_in.a > u_x.a'])
  })

  it.each([
    ['parameter W = 8', '', '[W-1:0]', 8],
    ['parameter W = 8', '#(.W(16))', '[W-1:0]', 16],
    ['parameter W = 8, D = 2', '#(16, 4)', '[W/D-1:0]', 4],
    ['parameter W = 8, localparam N = W * 2', '#(.W(16))', '[0:N-1]', 32],
    ["parameter W = 8'd32", '', '[W-1:0]', 32],
    ['parameter W = 9', '', '[$clog2(W)-1:0]', 4],
    ['parameter W', '', '[W-1:0]', 'W'],
    ['parameter W = 8', '#(.W(UNKNOWN))', '[W-1:0]', 'W'],
    ['parameter W = 8', '', '[`WIDTH-1:0]', '`WIDTH'],
    ['parameter W = 8', '', '[3:0][W-1:0]', 32],
    ['parameter W = 8', '', '', 1],
  ])('%s, instance %s, port %s is %s wide', async (params, set, range, width) => {
    const d = await verilog(`module x #(${params}) (input logic ${range} data_i); endmodule module top(input a); x ${set} u (.data_i(a)); endmodule`)
    expect(port(d, 'u', 'data_i').width).toBe(width)
  })

  it('reads old port declarations, types of the user and connections without names', async () => {
    const d = await verilog(`
      module old(clk, d, q); input clk; input [7:0] d; output reg [7:0] q; endmodule
      module typed(input clk, input pkg::req_t req, output integer n); endmodule
      module top(input clk); logic [7:0] d, q; old u_old(.*); typed u_typed(.clk, .req(q), .n()); endmodule`)
    expect(node(d, 'u_old').data.ports).toEqual([
      { name: 'clk', dir: 'in', width: 1, iface: 'clock' },
      { name: 'd', dir: 'in', width: 8 },
      { name: 'q', dir: 'out', width: 8 },
    ])
    expect(port(d, 'u_typed', 'req').width).toBe(8)
    expect(port(d, 'u_typed', 'n').width).toBe(32)
    expect(wire(d, 'u_old', 'u_typed').data).toMatchObject({ net: 'q', width: 8 })
  })

  it('takes only signals out of an expression', async () => {
    const d = await verilog(`module x(input [7:0] a, output b); endmodule
      module top(input p, input q, input i, input data); x u(.a({p, f(q), bus.data[i], 4'hF, "text"}), .b(\\esc[1] )); endmodule`)
    expect(wires(d)).toEqual(['top_in.p > u.a', 'top_in.q > u.a'])
  })

  it('shows parameters as written', async () => {
    const d = await verilog('module top(input clk); vendor_ram #(.DEPTH(1024), .INIT("0010"), .MASK(16\'hFF), .BIG(123456789012345678901)) u (.clk(clk)); endmodule')
    expect(node(d, 'u').data).toMatchObject({ ipType: 'memory', vendorIp: 'vendor_ram', params: { DEPTH: 1024, INIT: '0010', MASK: "16'hFF", BIG: '123456789012345678901' } })
  })

  it('gives null without instances', async () => {
    expect(await parseVerilog('module a(input x); endmodule', labels)).toBeNull()
    expect(await parseVerilog('module', labels)).toBeNull()
  })
})

describe('VHDL', () => {
  const counter = 'entity counter is generic (W : integer := 8); port (clk : in std_logic; q : out std_logic_vector(W-1 downto 0)); end entity;'

  it('draws the instances of the top level', async () => {
    const d = await vhdl(`${counter}
      entity top is port (clk : in std_logic; led : out std_logic_vector(7 downto 0)); end entity;
      architecture rtl of top is
        signal count : std_logic_vector(7 downto 0);
      begin
        u_cnt : entity work.counter generic map (W => 8) port map (clk => CLK, q => count);
        u_led : led_driver port map (clk => clk, value_i => count, led_o => led);
      end architecture;`)
    expect([d.name, d.items]).toEqual(['top', 2])
    expect(node(d, 'u_cnt').data).toMatchObject({ ipType: 'module', params: { W: 8 } })
    expect(wires(d)).toEqual(['top_in.clk > u_cnt.clk', 'top_in.clk > u_led.clk', 'u_cnt.q > u_led.value_i', 'u_led.led_o > top_out.led'])
    expect(wire(d, 'u_cnt', 'u_led').data.width).toBe(8)
  })

  it.each([
    ['', 8],
    ['generic map (W => 16)', 16],
    ['generic map (16)', 16],
    ['generic map (W => DATA_W * 2)', 64],
    ['generic map (W => width)', 'W'],
  ])('works out widths with %s', async (map, width) => {
    const d = await vhdl(`package p is constant DATA_W : natural := 32; end p; ${counter}
      entity top is port (clk : in std_logic); end; architecture a of top is signal q : bits; begin u : entity work.counter ${map} port map (clk, q); end;`)
    expect(port(d, 'u', 'q').width).toBe(width)
  })

  it('tells characters, attributes and literals from names', async () => {
    const d = await vhdl(`component x port (a, b, c, d : in std_logic); end component;
      entity top is port (x, q, i : in std_logic); end;
      architecture a of top is begin
        ch <= '"'; ok <= clk'event and typ'('1');
        u : x port map (a => x"00", b => to_slv(q), c => open, d => '"');
        v : x port map (a => i);
      end;`)
    expect(blocks(d)).toEqual(['u', 'v', 'top_in'])
    expect(wires(d)).toEqual(['top_in.q > u.b', 'top_in.i > v.a'])
  })

  it('keeps every part of a port connected in parts', async () => {
    const d = await vhdl(`entity top is port (lo, hi : in std_logic_vector(3 downto 0)); end;
      architecture a of top is begin u : sink port map (d(3 downto 0) => lo, d(7 downto 4) => hi); end;`)
    expect(wires(d)).toEqual(['top_in.lo > u.d', 'top_in.hi > u.d'])
  })

  it('reads ports written with the word signal, and comments', async () => {
    const d = await vhdl(`entity x is port (signal a : in std_logic; -- b : in bit;
      /* c : in bit; */ signal d : inout std_logic); end x;
      entity top is end; architecture r of top is signal s : std_logic; begin u : entity work.x(rtl) port map (s, s); end;`)
    expect(node(d, 'u').data.ports!.map((p) => [p.name, p.dir])).toEqual([['a', 'in'], ['d', 'inout']])
  })

  it('gives null without instances', async () => {
    expect(await parseVhdl('entity top is end; architecture a of top is begin end;', labels)).toBeNull()
  })
})

describe('big and broken texts', () => {
  it('lets other work run while a big netlist is read', async () => {
    const cells = Array.from({ length: 20_000 }, (_, i) => `  NAND2 g${i} (.A(n${i}), .B(n${i + 1}), .Y(n${i + 2}));`).join('\n')
    const text = `module top(input n0, output n20001);\n${cells}\nendmodule`
    let d: Draft | null = null
    const turns = await turnsDuring(async () => (d = await parseVerilog(text, labels)))
    expect(d!.items).toBe(20_000)
    expect(turns).toBeGreaterThan(3)
  })

  it.each([
    ['open brackets', 'module top(input a); ' + 'x u(('.repeat(100_000)],
    ['open comments', 'module top(input a); ' + '/* '.repeat(200_000)],
    ['open strings', 'module top(input a); ' + 'x "\n'.repeat(100_000)],
    ['unary signs', `module x #(parameter W = ${'-'.repeat(100_000)}1)(input [W-1:0] a); endmodule module top(input a); x u(a); endmodule`],
    ['a long name', `module top(input a); x u(.${'axi_'.repeat(50_000)}(a)); endmodule`],
  ])('is done quickly with %s', async (_, text) => {
    const start = performance.now()
    await parseVerilog(text, labels)
    await parseVhdl(text, labels)
    expect(performance.now() - start).toBeLessThan(within(3000))
  })
})
