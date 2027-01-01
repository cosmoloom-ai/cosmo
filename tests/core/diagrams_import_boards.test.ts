import { describe, expect, it } from 'vitest'
import { parseIoc, readProperties, splitSignal } from '../../src/core/diagrams/import/cubemx'
import { parseDevicetree, partNumberOf } from '../../src/core/diagrams/import/devicetree'
import type { Draft } from '../../src/core/diagrams/import/types'
import type { Node, Pin } from '../../src/core/diagrams/model'
import { within } from '../limits'

const labels = { inputs: 'In', outputs: 'Out', unknown_device: (bus: string) => `? (${bus})` }
const nets = (d: Draft): string[] =>
  d.diagram.edges.map((e) => [`${e.data.bus} ${e.data.net}: ${e.source}.${e.data.sourcePin} > ${e.target}.${e.data.targetPin}`, e.data.address, e.data.voltage].filter(Boolean).join(' @'))
const part = (d: Draft, label: string): Node => d.diagram.nodes.find((n) => n.label === label)!
const pins = (node: Node): string[] => (node.data.pins ?? []).map((p: Pin) => `${p.dir} ${p.name}: ${p.net ?? '-'}`)

describe('STM32CubeMX projects', () => {
  const ioc = (...lines: string[]): Draft => parseIoc(['#MicroXplorer Configuration settings', 'Mcu.Family=STM32L4', 'Mcu.UserName=STM32L432KCUx', ...lines].join('\n'), labels)!

  it('draws peripherals, unnamed devices, GPIO and crystals', () => {
    const d = ioc(
      'Mcu.Package=UFQFPN32',
      'PB7.Signal=I2C1_SDA', 'PB6.Signal=I2C1_SCL', 'PB6.GPIO_Label=sensor',
      'PA5.Signal=GPIO_Output', 'PA5.GPIO_Label=LED', 'PA10.Signal=GPIO_Input',
      'PA0-CK_IN.Signal=RCC_OSC_IN', 'PA0-CK_IN.Mode=HSE-External-Oscillator', 'RCC.HSE_VALUE=8000000',
      'PA13\\ (JTMS-SWDIO).Signal=SYS_JTMS-SWDIO',
      'ProjectManager.ProjectName=blink'
    )
    expect([d.name, d.items, d.warnings]).toEqual(['blink', 4, [{ code: 'placeholders', n: 2, name: null }]])
    expect(d.diagram.nodes.map((n) => n.label)).toEqual(['STM32L432KCUx', '? (SWD)', '? (I2C1)', 'HSE 8 MHz'])
    expect(d.diagram.nodes[0]).toMatchObject({ description: 'SYS: JTMS-SWDIO=PA13\nI2C1: SCL=PB6 (sensor), SDA=PB7\nGPIO: LED=PA5', data: { part: 'mcu', package: 'UFQFPN32' } })
    expect(nets(d)).toEqual(['SWD/JTAG SWD: MCU.SWD > dev_SYS.SWD', 'I2C I2C1: MCU.I2C1 > dev_I2C1.I2C', 'clock HSE: HSE.OSC > MCU.HSE'])
    expect(pins(d.diagram.nodes[0]!)).toContain('out PA5: LED')
  })

  it('looks up what a shared signal is used for', () => {
    const d = ioc(
      'PA0.Signal=ADCx_IN5', 'SH.ADCx_IN5.0=ADC1_IN5,IN5-Single-Ended', 'PA15.Signal=S_TIM2_CH1_ETR', 'SH.S_TIM2_CH1_ETR.0=TIM2_CH1,PWM Generation1 CH1',
      'PC13.Signal=GPXTI13', 'PC13.GPIO_Label=B1 [Blue PushButton]'
    )
    expect(d.warnings).toEqual([])
    expect(pins(d.diagram.nodes[0]!)).toEqual(['analog ADC1: ADC1', 'out TIM2: TIM2', 'in PC13: B1 [Blue PushButton]'])
  })

  it('reads the escapes of property files', () => {
    const props = readProperties('a\\ b\\:c=1\\\n  2\r\n! note\n#x=y\nd: C:\\\\tmp\\u00e9\\t.\nempty=\nno value\ne=f=g\\')
    expect([...props]).toEqual([['a b:c', '12'], ['d', 'C:\\tmp\u00e9\t.'], ['empty', ''], ['e', 'f=g']])
  })

  it.each([['USB_OTG_FS_DM', ['USB_OTG_FS', 'DM']], ['I2C1_SDA', ['I2C1', 'SDA']], ['LPUART1_TX', ['LPUART1', 'TX']], ['S_TIM3_CH2', ['TIM3', 'CH2']]])('splits %s', (signal, parts) =>
    expect(splitSignal(signal)).toEqual(parts))

  it('gives null for other property files', () => expect(parseIoc('a=b', labels)).toBeNull())
})

describe('devicetrees', () => {
  const dts = async (text: string): Promise<Draft> => (await parseDevicetree(text))!

  it('draws devices on buses with overlays, lines and supplies', async () => {
    const d = await dts(`/dts-v1/;
      #include <st/l4/stm32l432.dtsi>
      / {
        model = "Demo board";
        compatible = "st,stm32l432kc";
        vdd: regulator { compatible = "regulator-fixed"; regulator-name = "VDD_3V3"; regulator-min-microvolt = <3300000>; regulator-max-microvolt = <3300000>; };
        leds { compatible = "gpio-leds"; green: led_0 { gpios = <&gpiob 3 GPIO_ACTIVE_HIGH>; label = "User LED"; }; };
      };
      &i2c1 {
        status = "okay";
        pinctrl-0 = <&i2c1_scl_pb6 &i2c1_sda_pb7>;
        bme280@76 { compatible = "bosch,bme280"; reg = <0x76>; vdd-supply = <&vdd>; int-gpios = <&gpioa 3 0>; };
      };
      &spi1 {
        cs-gpios = <&gpioa 4 GPIO_ACTIVE_LOW>;
        flash: w25q@0 { compatible = "jedec,spi-nor"; reg = <0>; };
        other@1 { compatible = "acme,x1"; reg = <1>; status = "disabled"; };
      };`)
    expect(d.name).toBe('Demo board')
    expect(nets(d)).toEqual([
      'I2C i2c1: SOC.i2c1 > dev1_bme280.I2C @0x76',
      'SPI spi1: SOC.spi1 > dev2_flash.SPI @CS: gpioa 4',
      'GPIO bme280_int: dev1_bme280.int > SOC.gpioa.3',
      'power VDD_3V3: reg_vdd.OUT > dev1_bme280.vdd @3.3 V',
    ])
    expect(part(d, 'bme280').data.partNumber).toBe('BME280')
    expect(part(d, 'flash').data).toMatchObject({ part: 'memory', partNumber: null })
    expect(part(d, 'STM32L432KC')).toMatchObject({ description: 'Demo board\nst,stm32l432kc\ni2c1: PB6, PB7', data: { part: 'mcu' } })
    expect(pins(part(d, 'STM32L432KC'))).toContain('out gpiob.3: User LED')
    expect(d.warnings).toEqual([
      { code: 'includesSkipped', n: 1, name: null },
      { code: 'labelUnresolved', n: null, name: '&i2c1' },
      { code: 'labelUnresolved', n: null, name: '&spi1' },
    ])
  })

  it('merges overlays in order, deletes nodes and properties by name and label', async () => {
    const d = await dts(`/ { soc { i2c0: i2c@1 { status = "disabled"; a: aa@1 { compatible = "x,aa1"; }; b: bb@2 { compatible = "x,bb2"; }; c: cc@3 { compatible = "x,cc3"; }; }; }; };
      &i2c0 { status = "okay"; /delete-node/ cc@3; d: dd@4 { compatible = "x,dd4"; }; };
      &d { compatible = "x,ee5"; };
      /delete-node/ &a;
      &{/soc/i2c@1/bb@2} { compatible = "x,ff6"; };`)
    expect(d.diagram.nodes.map((n) => [n.label, n.data.partNumber])).toEqual([['SoC', null], ['b', 'FF6'], ['d', 'EE5']])
    expect(d.warnings).toEqual([])
  })

  it('reads pin control macros, casts and names the regulators inside a device', async () => {
    const d = await dts(`/ {
      pinctrl { uart0_default: uart0_default { group1 { psels = <NRF_PSEL(UART_TX, 0, 6)>, <NRF_PSEL(UART_RX, 1, 8)>; }; }; };
      uart0: uart@40002000 { compatible = "nordic,nrf-uarte"; status = "okay"; pinctrl-0 = <&uart0_default &gone>; mask = /bits/ 8 <1 2>; key = [00 11 22]; big = <(1 << 3) (2 + 4)>; };
      i2c1: i2c@2 { pmic@8 { compatible = "x,axp192"; reg = <(0x8)>; regulators { ldo1: LDO1 { regulator-min-microvolt = <1800000>; }; };
        codec@9 { compatible = "x,wm8960"; }; }; amp@a { compatible = "x,max98"; reg = <AMP>; avdd-supply = <&ldo1>; }; };
    };`)
    expect(part(d, 'SoC').description).toBe('uart0: P0.06, P1.08')
    expect(nets(d)).toEqual(['I2C i2c1: SOC.i2c1 > dev1_pmic.I2C @0x8', 'I2C i2c1: SOC.i2c1 > dev2_amp.I2C @AMP', 'power ldo1: dev1_pmic.ldo1 > dev2_amp.avdd @1.8 V'])
    expect(d.warnings).toEqual([{ code: 'pinsUnresolved', n: 1, name: null }])
  })

  it('counts the lines of the source, over continued directives, comments and texts', async () => {
    const d = await dts('#define A(x) \\\n  x\n/* one\n two */\n/ {\n a = "x\n y";\n b = [00\n 11];\n oops oops;\n i2c1 { status = "okay"; };\n};')
    expect(d.warnings).toEqual([{ code: 'syntaxAt', n: 10, name: null }])
    expect(d.items).toBe(1)
  })

  it('does not take properties that start like a directive for one', async () => {
    const d = await dts('/ {\n i2c1: i2c@1 {\n #address-cells = <1>;\n#size-cells = <0>;\n x@1 { compatible = "a,b1"; };\n };\n};')
    expect([d.items, d.warnings]).toEqual([2, []])
  })

  it('stops at deep nesting and is done quickly with big and broken texts', async () => {
    const deep = await dts(`/ { i2c1 { status = "okay"; }; ${'n { '.repeat(200)}${'}; '.repeat(200)}};`)
    expect(deep.warnings).toEqual([{ code: 'tooDeep', n: 1, name: null }])
    const start = performance.now()
    const overlays = Array.from({ length: 20_000 }, (_, i) => `&l${i} { p = <${i}>; l${i + 1}: n${i} { }; };`)
    await parseDevicetree(`/ { l0: x { }; };${overlays.join('\n')}`)
    for (const text of ['{', '/ {', 'a = <', '&a {', '"', '/* ', '&{', '#', '\n#define A \\', '/delete-node/ &a;', 'a:', '(', '/a']) await parseDevicetree(`/ { ${text.repeat(100_000)}`)
    expect(performance.now() - start).toBeLessThan(within(6000))
  })

  it.each([['bosch,bme280', 'BME280'], ['jedec,spi-nor', null], ['nordic,nrf-twim', null], ['fixed-regulator', null], [undefined, null]])('part number of %s is %s', (compatible, number) =>
    expect(partNumberOf(compatible)).toBe(number))

  it('gives null when there is nothing to draw', async () => {
    expect(await parseDevicetree('')).toBeNull()
    expect(await parseDevicetree('/ { };')).toBeNull()
  })
})
