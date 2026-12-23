# Hardware diagrams: embedded schematic and FPGA block diagram

How to draw the two hardware kinds of `diagram-format.md` — the system-level schematic of an
embedded board (`hw-schematic`, rule 24) and the block diagram of an FPGA design (`fpga-block`,
rule 25) — from a design or from the files of an existing project.

Both are **design and review views**. A `hw-schematic` is not a replacement for the EDA schematic
(KiCad, Altium): it shows the parts that matter, their pins at block level, the buses and the
power tree, not every resistor and footprint. A `fpga-block` is not a replacement for the Vivado /
Quartus block design: it shows the blocks, their interfaces, clocks, resets and clock-domain
crossings.

**Read, never run.** Open the files as text. Do not run KiCad, `kicad-cli`, Vivado, Quartus,
Vitis HLS, `dtc`, simulators, synthesis or the build; do not regenerate IP. A value the files do
not state — a part number, a rail voltage, a clock frequency, a bus width, a pin number — is `null`
(the editor shows "?"). A wrong value is worse than an unknown one.

## The format

Read the rule of the kind you draw.

24. **Embedded schematic (`hw-schematic`, file `diagrams/hw-<board>.cosmo.json`, owner
    cosmo-architecture):**
    the system-level schematic of one board, for design and review. It is **not a replacement for the
    EDA schematic**: no passives (R, C, L, ferrites, test points) unless they matter to the design
    (then a `part` with `data.part` `passive` standing for the group), no footprints, no layout.
    - `part`: one component. `data.part` is its kind — `mcu`, `soc`, `fpga`, `sensor`, `actuator`,
      `regulator`, `pmic`, `battery`, `connector`, `crystal`, `memory`, `transceiver`, `protection`,
      `passive`, `debug`, `display`, `other` (Cosmo draws a neutral icon per kind; no vendor logos).
      `data.partNumber` (`"STM32L432KC"`) and `data.package` (`"UFQFPN-32"`) as written in the BOM or
      schematic; `data.voltage` on a regulator (its output). `label` says what the part does
      ("Controller", "3.3 V LDO"); a reference designator may lead it ("U3 Environment sensor").
    - `data.pins`: `{ "name", "number"?, "dir", "net"? }` with `dir` `in`, `out`, `io`, `power`
      (a supply input), `gnd`, `analog`. Cosmo draws them as stubs: power on top, ground below,
      inputs and analog pins left, outputs right, io balanced. A regulator's or charger's output
      pin is `out`, so the rail leaves to the right. One pin may stand for a peripheral bus
      (`"I2C1"`, `"SPI1"`, `"SWD"`) — a block-level drawing does not need SDA and SCL separately.
    - Edges are `net`s: `data.net` (the net's name: `"+3V3"`, `"I2C1"`, `"RADIO_IRQ"`), `data.bus`
      (`I2C`, `SPI`, `UART`, `CAN`, `USB`, `I2S`, `SDIO`, `Ethernet`, `GPIO`, `ADC`, `PWM`,
      `SWD/JTAG`, `clock`, `RF`, `power`, `other`), `data.address` (I2C address `"0x76"`, chip select
      `"CS: PA4"`), `data.voltage` on power nets, and `data.sourcePin` / `data.targetPin` naming the
      pins the net joins (they must be in the parts' `data.pins`; without them the edge ends on the
      box). Direction: power from the source (connector, battery, regulator) to the load; signals
      from the controller to the peripheral, an interrupt or a sensor output from the peripheral to
      the controller. Ground nets are pins only, never edges. The edge label is built from net, bus,
      address and voltage ("I2C1 SDA/SCL @0x76"); write `label` only to override it.
    - Frames: `zone`s with `data.scope` `board`, `power-domain` (with `data.voltage`), `shield`
      (RF can, isolated area) or `subsystem` (a hierarchical sheet). A rail may end at a
      power-domain frame (`bus` `power`): it supplies everything inside — the power tree then reads
      source → regulator → domain. Other nets connect parts.
    - **Never guess:** a part number, package, voltage or pin number the documents and files do
      not state is `null` (shown as "?"). Positions: omit them; Cosmo lays the board out left to
      right with the power sources first.
25. **FPGA block diagram (`fpga-block`, file `diagrams/fpga-<design>.cosmo.json`, owner
    cosmo-architecture):**
    the blocks of one FPGA design and how they connect, signals flowing left to right.
    - `ip`: a module, IP core, HLS kernel, processor system, memory, clocking block or I/O block.
      `data.ipType` — `module` (own RTL), `ip` (vendor or third-party core), `hls`, `processor`
      (Zynq PS, MicroBlaze, Nios V, a RISC-V core), `memory` (BRAM, FIFO, DDR controller),
      `clocking` (PLL, MMCM, clock wizard), `io`, `interconnect`, `dma`, `other`;
      `data.vendorIp` (`"axi_dma"`, `"clk_wiz"`, `"xilinx.com:ip:axi_dma:7.1"`), `data.params` (key
      generics / parameters as written), `data.clockDomain` (the clock it runs on). `label` is the
      instance's role or name ("AXI DMA", `"u_dma"`); `description` may name the module.
    - `data.ports`: `{ "name", "dir", "width"?, "iface"?, "clock"?, "reset"? }` — `dir` `in`,
      `out`, `inout`; an interface is **one** port (`"S_AXI_LITE"`, `"m_axis"`) with `iface`
      `AXI4`, `AXI4-Lite`, `AXI4-Stream`, `Avalon-MM`, `Avalon-ST`, `Wishbone`, `APB` or `native`,
      where `out` is the master and `in` the slave; clock and reset inputs / outputs have `iface`
      `clock` / `reset`. `width` in bits, a parameter name (`"DATA_W"`), or `null`. Cosmo draws
      inputs, slaves, clocks and resets on the left and outputs and masters on the right.
    - Edges: `signal` (data path or control: `data.iface`, `data.width`, `data.net`,
      `data.address` for a memory-mapped base address), `clock` (`data.clockDomain`,
      `data.frequency` `"100 MHz"`; drawn dashed in the domain's colour) and `reset` (dotted).
      `data.sourcePin` / `data.targetPin` name the ports. A `clock` or `reset` edge may end at a
      clock-domain frame: it drives every block inside.
    - Frames: `zone`s with `data.scope` `clock-domain` (`data.clockDomain`, `data.frequency`) or
      `subsystem` (hierarchy: top → subsystems). A block's clock domain is its own
      `data.clockDomain` or that of the frame around it.
    - **Clock-domain crossings (P-FPGA-CDC):** a `signal` between two blocks of different clock
      domains is a crossing. Write the synchroniser in `data.cdc` (`"async FIFO"`, `"2FF"`,
      `"handshake"`, `"SmartConnect clock converter"`); Cosmo draws synchronised crossings green and
      crossings without `data.cdc` red, and they belong in the design review.
    - **Never guess:** a frequency, width or IP version the sources do not state is `null`.
      Positions: omit them; Cosmo lays the design out left to right with clocking first.

## 1. Embedded schematic (`hw-schematic`)

### What goes in

- **Parts:** the MCU / SoC / FPGA, sensors, actuators and their drivers, regulators and PMICs,
  batteries, connectors (power input, USB, headers), crystals and oscillators, memories,
  transceivers and radios, protection (ESD / TVS arrays, fuses on the input), the debug header,
  displays. Leave out passives (R, C, L, ferrites), test points, mounting holes and logos; when a
  passive network matters (a voltage divider into an ADC, an I2C pull-up pair you want to review),
  add one `part` with `data.part` `passive` that stands for it.
- **Pins at block level:** supply pins (`power`), ground (`gnd`), the bus pins as **one pin per
  peripheral** (`"I2C1"`, `"SPI1"`, `"USART2"`, `"SWD"`, `"USB"`), and the single lines that matter
  (interrupts, enables, chip selects you want to see, ADC inputs). Keep a part under ~12 pins.
- **Nets:** one `net` edge per connection between two parts, from the driver (power source,
  controller, interrupt source) to the other end, with `data.bus`, `data.net`, `data.address` and,
  for rails, `data.voltage`. A rail that feeds a whole power domain ends at that domain's frame.
  Ground is never an edge.
- **Frames:** the board (`scope: board`, when the system has several boards), power domains
  (`scope: power-domain`, `data.voltage`), shielded areas (`scope: shield`: RF can, isolated
  side of an isolator) and subsystems (`scope: subsystem`: a hierarchical sheet).

### Reading an existing project

| file | what it gives | how to read it |
|---|---|---|
| KiCad netlist `*.net` (S-expression, `(export (version "E") …)`) | every component (`comp`: `ref`, `value`, `footprint`, `libsource lib / part / description`, `sheetpath names`), every net (`net`: `name`, `node` with `ref`, `pin`, `pinfunction`, `pintype`) | the most complete source: parts and pins are exact. `pintype` `power_out` / `output` is the driver; `power_in` pins are `power`; nets named `GND`, `VSS`, `AGND` are ground; `unconnected-(…)` nets are not connected. |
| KiCad schematic `*.kicad_sch` (S-expression) | `(symbol (lib_id "MCU_ST_STM32L4:STM32L432KCUx") (property "Reference" "U1") (property "Value" …) (property "Footprint" …))`, `(label …)`, `(global_label …)`, `(hierarchical_label …)`, `(wire (pts …))` | parts and their values are easy; connectivity needs the wires' end points — prefer the netlist when it exists, else connect what the labels name (a `global_label "I2C1_SDA"` on two symbols' pins is one net). Hierarchical `(sheet …)` blocks are subsystems. |
| KiCad 5 `*.sch` (text, `$Comp … $EndComp`, `L <lib:part> <ref>`, `F 1 "<value>"`) | parts | values only; nets from labels (`Text GLabel`, `Text Label`). |
| STM32CubeMX `*.ioc` (`key=value`) | `Mcu.UserName=STM32L432KCUx`, `Mcu.Package=UFQFPN32`, `PA9.Signal=USART1_TX`, `PB7.Signal=I2C1_SDA`, `PA5.GPIO_Label=LED`, `RCC.HSE_VALUE=8000000`, `I2C1.IPParameters…` | the MCU's pins and peripherals: one pin per enabled peripheral (`I2C1`, `USART1`), GPIO labels as single pins, the HSE / LSE crystals. The other parts come from the schematic or the code. |
| Zephyr / Linux devicetree `*.dts`, `*.dtsi`, `*.overlay` | `&i2c1 { status = "okay"; bme280@76 { compatible = "bosch,bme280"; reg = <0x76>; }; };`, `&spi1 { cs-gpios = <&gpioa 4 GPIO_ACTIVE_LOW>; lora: lora@0 { compatible = "semtech,sx1262"; … dio1-gpios = <&gpiob 3 …>; }; };`, `regulator-fixed` nodes with `regulator-min-microvolt`, pinctrl (`pinctrl-0 = <&i2c1_scl_pb6 &i2c1_sda_pb7>`) | a child node of a bus controller is a part on that bus; `reg` is its address (I2C) or chip select (SPI); `*-gpios` properties are single lines (interrupts, resets, enables); `regulator-fixed` with `regulator-min-microvolt = <3300000>` is a 3.3 V rail; `compatible` gives the part (`"bosch,bme280"` → BME280). |
| ESP-IDF: `sdkconfig`, `main/Kconfig.projbuild`, `idf_component.yml`, driver init code | `CONFIG_IDF_TARGET="esp32s3"`, `#define I2C_MASTER_SDA_IO 8`, `i2c_param_config(…)`, `spi_bus_add_device(…)` | the SoC and its pin choices; the peripheral parts from the drivers the project uses. |
| Arduino / PlatformIO: `platformio.ini`, `*.ino`, `pins.h`, `variant.h` | `board = nucleo_l432kc`, `#define LORA_CS 10`, `Wire.begin(SDA, SCL)`, library names (`Adafruit_BME280`) | board / MCU, pin defines, the parts behind the libraries. |
| Nordic: `*.overlay`, `prj.conf`, `pm_static.yml`; NXP MCUXpresso `*.mex`, `pin_mux.c` | devicetree as above; `IOMUXC_SetPinMux(…)`, `<pin … peripheral="LPI2C1" signal="SDA">` | the MCU's pin assignment per peripheral. |
| BOM `*.csv` / `*.xlsx` (read as text) | reference, value, manufacturer part number, package | part numbers and packages for the parts you draw. |

Link the files you read in `meta.sources` and in `data.code` of the parts (`firmware/*.ioc`,
`boards/arm/node/node.dts`, `hw/node.kicad_sch`).


## 2. FPGA block diagram (`fpga-block`)

### What goes in

- **Blocks:** every instance of the top level (or of the subsystem drawn): own modules
  (`ipType: module`), vendor / third-party IP (`ip`, with `data.vendorIp`), HLS kernels (`hls`),
  processor systems (`processor`: Zynq PS7 / PS8, MicroBlaze, Nios V, a RISC-V core), memories
  and FIFOs (`memory`), clocking (`clocking`: clk_wiz, MMCM, PLL, IOPLL), DMA (`dma`),
  interconnects (`interconnect`: AXI SmartConnect / Interconnect, Platform Designer's fabric),
  I/O (`io`: GT transceivers, IOBUFs, MIG / EMIF PHY pins, the top's ports).
- **Ports:** each bus interface as one port (`iface`), clocks and resets with `iface: clock` /
  `reset`, the few single signals that matter (interrupts, `locked`, status lines). `width` is the
  data width (TDATA, WDATA / RDATA) in bits or the parameter that sets it.
- **Edges:** `signal` from master to slave (from the driver for a single line), `clock` from the
  clock source (to each block, or to a clock-domain frame), `reset` from the reset source.
- **Frames:** clock domains (`scope: clock-domain`, `data.clockDomain`, `data.frequency`) and,
  for large designs, subsystems (`scope: subsystem`). A block sits in one frame; a multi-clock
  block (an asynchronous FIFO, a clock converter) goes in the domain of its write / slave side and
  the crossing edge carries `data.cdc`.
- **Clock-domain crossings:** every `signal` between two domains names its synchroniser in
  `data.cdc` (`"async FIFO"`, `"2FF"`, `"pulse sync"`, `"handshake"`, `"xpm_cdc_gray"`, `"AXI clock
  converter"`). One you cannot find a synchroniser for is left without `data.cdc` — Cosmo marks it
  red — and becomes a finding (P-FPGA-CDC) in `docs/design-principles.md` or a task.

### Reading an existing project

| file | what it gives | how to read it |
|---|---|---|
| Verilog / SystemVerilog top (`*.v`, `*.sv`) | `module top (input wire clk, …);`, instances `axi_dma_0 u_dma (.s_axi_lite_aclk(clk_100), .m_axis_mm2s_tdata(mm2s_tdata), …);`, `#(.DATA_W(64))` parameters, `wire [63:0] …` widths | the top module is the one no other module instantiates. Each instance is a block (`label`: instance name, `description` or `vendorIp`: module name). Group ports by prefix into interfaces (`*_tdata/_tvalid/_tready` → AXI4-Stream; `*_aw*/_w*/_b*/_ar*/_r*` → AXI4, without `len/burst/last` → AXI4-Lite; `avs_*/avm_*` → Avalon-MM; `*_cyc/_stb/_ack` → Wishbone; `p*` APB). Two instance ports on the same wire are an edge. Clock nets: wires on `clk`, `aclk`, `*_clk` ports; a block whose clock ports are on one net is in that domain. Port directions: from the submodule's definition when it is in the project, else from the IP's documented port names (`m_` master / `s_` slave, `clk_out1`, `peripheral_aresetn`). |
| VHDL top (`*.vhd`) | `entity top is port (…)`, `u_dma : entity work.dma generic map (…) port map (a => b, …);` or `component` instances | the same mapping: `port map` associations are the connections, `generic map` the parameters. |
| Vivado block design `*.bd` (JSON) | `"design": { "components": { "axi_dma_0": { "vlnv": "xilinx.com:ip:axi_dma:7.1", "parameters": {…} } }, "interface_nets": { "axi_dma_0_M_AXIS_MM2S": { "interface_ports": ["axi_dma_0/M_AXIS_MM2S", "fifo/S_AXIS"] } }, "nets": { "clk_wiz_0_clk_out1": { "ports": [ "clk_wiz_0/clk_out1", … ] } }, "ports": …, "interface_ports": … }` | components are blocks (`vendorIp` from the VLNV's name: `axi_dma`), `interface_nets` are interface edges (the first port of the list is usually the master — check the IP's port names), `nets` named after clocks / resets are clock / reset edges, the rest single signals. Frequencies: `FREQ_HZ` in the interface or port parameters (`100000000` → `"100 MHz"`). Hierarchies (`"hier_0": { "components": … }`) are subsystem frames. |
| Vivado IP `*.xci` (JSON or XML) | the IP's VLNV and its configured parameters (`CONFIG.CLKOUT1_REQUESTED_OUT_FREQ`, `CONFIG.C_M_AXIS_MM2S_TDATA_WIDTH`) | `data.params` and widths / frequencies of that block. |
| Vivado `*.xdc` constraints | `create_clock -period 10.000 [get_ports sys_clk]`, `set_clock_groups -asynchronous`, `set_false_path` / `set_max_delay -datapath_only` between clocks | input clock frequencies (period 10 ns → 100 MHz); asynchronous clock groups confirm separate domains; a `set_max_delay -datapath_only` on a path usually marks a synchroniser (name it in `data.cdc`). |
| Quartus Platform Designer `*.qsys` (XML), `*.ip`, `*.sopcinfo` | `<module name="dma_0" kind="altera_msgdma" version="…">`, `<connection kind="avalon" start="dma_0.mm_read" end="mm_interconnect.s0"/>`, `<connection kind="clock" start="clk_0.clk" end="dma_0.clock"/>`, `<parameter name="clockFrequency">100000000</parameter>` | modules are blocks (`vendorIp`: `kind`), connections of kind `avalon` / `avalon_streaming` / `axi4` are interface edges from `start` (master) to `end`, `clock` / `reset` kinds are clock / reset edges; an `interrupt` connection starts at the receiver (`start`), so the edge runs from `end` to `start`. |
| Quartus `*.sdc` | `create_clock`, `set_clock_groups` | as `.xdc`. |
| Vitis / Vivado HLS (`*.cpp`, `hls_config.cfg`, `script.tcl`, `#pragma HLS`) | `syn.top=filter`, `void filter(hls::stream<axis_t>& in, hls::stream<axis_t>& out, int n)`, `#pragma HLS INTERFACE axis port=in`, `#pragma HLS INTERFACE s_axilite port=return bundle=control`, `#pragma HLS INTERFACE m_axi port=buf offset=slave bundle=gmem` | the kernel is one `hls` block: each `axis` port an AXI4-Stream port, `s_axilite` bundles one AXI4-Lite slave (`s_axi_control`), each `m_axi` bundle one AXI4 master (`m_axi_gmem`), plus `ap_clk`, `ap_rst_n`, `interrupt`. Widths from the stream's struct (`ap_axiu<32,…>` → 32). Its clock is the platform's (`hls_config` `clock=5ns` → 200 MHz target). |
| LiteX / Migen / Chisel / SpinalHDL / Amaranth sources | generator code | read the generated Verilog if the project keeps it; otherwise draw from the SoC builder's calls (`self.submodules.dma = …`, `add_csr`) and mark what is not stated as `null`. |

Link the files in `meta.sources` and in `data.code` of the blocks (`hw/bd/design_1.bd`,
`rtl/top.sv`, `hls/filter/filter.cpp`).


## 3. Imports in the editor

Cosmo's diagram editor can import some of these files when the user pastes them (KiCad netlists
and schematics, STM32CubeMX `.ioc`, devicetree, Verilog / VHDL top levels, Vivado `.bd`, Quartus
`.qsys`). When the user already imported a file that way, extend that diagram instead of drawing
the same thing again.

## 4. Checks before you finish

- The diagram follows `diagram-format.md` and the per-kind rules (pins / ports exist for every
  `sourcePin` / `targetPin`, a pin or port name appears once per box, only rails end at power
  domains and only clocks / resets at clock domains).
- Every value you wrote is in a file you read (list it in `meta.sources`) or in the documents;
  everything else is `null`.
- `hw-schematic`: the power tree reads from the input to every domain; every domain's voltage is
  known or `null`; no ground edges.
- `fpga-block`: every block has its clock (an edge to it or to its frame); every crossing has
  `data.cdc` or is reported as a finding.
