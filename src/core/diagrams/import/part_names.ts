/** What the names in a schematic say: what a part is, the bus of a net, the direction of a pin. */

import { isGroundNet, isPowerNet } from '../hw'

type Rules<T extends string> = readonly (readonly [T, RegExp])[]

const first = <T extends string>(rules: Rules<T>, text: string): T | null => rules.find(([, r]) => r.test(text))?.[0] ?? null

/** Resistors, capacitors, test points …: counted, not drawn in a block-level drawing. */
export const isPassive = (reference: string): boolean => /^(R|RN|RV|C|CP|L|FB|TP|JP|NT|MH|H|FID|SJ|G|LOGO)\d/i.test(reference)

const BY_REFERENCE: Rules<string> = [
  ['connector', /^(J|P|CN|CON|USB)\d/i],
  ['crystal', /^(Y|X|XTAL|OSC)\d/i],
  ['battery', /^BT\d/i],
  ['protection', /^F\d/i],
  ['actuator', /^(M|MOT|K|LS|BZ)\d/i],
  ['display', /^(DS|LCD|DISP)\d/i],
  ['diode', /^D\d/i],
]

const BY_LIBRARY: Rules<string> = [
  ['mcu', /^(MCU|MPU)_/i],
  ['fpga', /^(FPGA|CPLD)_/i],
  ['sensor', /^Sensor/i],
  ['memory', /^Memory/i],
  ['regulator', /^Regulator/i],
  ['pmic', /^(Power|Battery)_Management/i],
  ['protection', /^Power_Protection/i],
  ['transceiver', /^(Interface|RF)/i],
  ['crystal', /^(Oscillator|Device:Crystal)/i],
  ['display', /^Display/i],
  ['actuator', /^(Driver_Motor|Motor|Relay)/i],
  ['battery', /^(Device:)?Battery/i],
  ['connector', /^Connector/i],
]

const BY_TEXT: Rules<string> = [
  ['fpga', /fpga|ice40|ecp5|xc7[asckz]|artix|spartan|cyclone|max10|gowin|efinix/i],
  ['mcu', /stm32|esp32|esp8266|atmega|attiny|nrf5\d|rp2040|rp2350|samd|same5|pic1\d|pic3\d|msp430|efr32|cc26\d\d|lpc\d|gd32|ch32|mcu|microcontroller/i],
  ['pmic', /pmic|axp\d|bq2\d|mcp738|tp4056|charger|power management/i],
  ['regulator', /regulator|ldo|buck|boost|ams1117|lm1117|ap2112|ap7361|mcp1700|xc6206|tps6\d|tps7\d|lm2596|mp1584|ht73\d\d|tlv7\d|ncp1117|rt9080|sy8089/i],
  ['sensor', /sensor|bme\d|bmp\d|bmi\d|bno\d|mpu-?\d|lis3|lsm\d|sht\d|hdc\d|tmp1\d|ina2\d|max3010|vl53|apds|hts\d|lps\d|icm-?\d/i],
  ['memory', /flash|eeprom|sram|psram|fram|w25q|at24|24lc|is62|mx25|gd25|memory/i],
  ['transceiver', /transceiver|rs485|max3485|sn65|tja1|mcp25\d\d|lora|sx12\d|rfm\d|cc1101|nrf24|lan87|w5500|enc28|cp210|ch340|ft232|wifi|radio/i],
  ['protection', /esd|tvs|usblc|prtr|pesd|smbj|smaj/i],
  ['display', /oled|lcd|ssd1306|st7789|ili9|display/i],
  ['actuator', /drv8|a4988|tmc2\d|l298|uln2003|motor driver/i],
]

/** What a part is, from its reference, else its library, else what is written about it; `other` when nothing says. */
export function partKind(reference: string, library: string, text: string): string {
  const kind = first(BY_REFERENCE, reference) ?? first(BY_LIBRARY, library) ?? first(BY_TEXT, text) ?? 'other'
  if (kind === 'connector' && /swd|jtag|debug|tag-?connect|cortex/i.test(text)) return 'debug'
  if (kind === 'diode') return /tvs|esd|pesd|smbj|smaj|usblc|prtr|zener/i.test(text) ? 'protection' : 'other'
  return kind
}

/** `LQFP-48` of the footprint `Package_QFP:LQFP-48_7x7mm_P0.5mm`. */
export function packageOf(footprint: string | null): string | null {
  const words = footprint?.split(':').at(-1)!.split('_') ?? []
  return (/\d/.test(words[0] ?? '') ? words[0]! : words.slice(0, 2).join('_')) || null
}

/** A value that names a part (`STM32F103C8Tx`, `AMS1117-3.3`), not a generic one (`Conn_01x04`, `8MHz`). */
export const partNumberOf = (text: string): string | null => (/[a-z]/i.test(text) && /\d/.test(text) && !/^(conn|~|dnp|nc\b)|hz$/i.test(text) ? text : null)

const BUSES: Rules<string> = [
  ['SWD/JTAG', /SWD|SWCLK|SWO|JTAG|\bTMS\b|\bTCK\b|\bTDI\b|\bTDO\b|TRST/],
  ['I2C', /I2C|\bSDA\b|\bSCL\b|_SDA$|_SCL$|^SDA|^SCL/],
  ['I2S', /I2S|\bLRCK\b|\bBCLK\b|\bWS\b|MCLK/],
  ['SPI', /SPI|MOSI|MISO|SCLK|\bSCK\b|_SCK$|\bNSS\b|\bCS\b|_CS\d?$|CS_N/],
  ['SDIO', /SDIO|SDMMC|SD_CMD|SD_D\d|SD_CLK/],
  ['USB', /USB|\bD[+-]$|_D[PM]$|^D[PM]$|VBUS/],
  ['CAN', /CAN(_?[HL])?$|CANH|CANL|CAN_/],
  ['UART', /UART|USART|\bTXD?\b|\bRXD?\b|_TXD?$|_RXD?$|\bRTS\b|\bCTS\b/],
  ['Ethernet', /ETH|RMII|MDIO|MDC|PHY/],
  ['RF', /ANT|RF_/],
  ['clock', /OSC|XTAL|HSE|LSE|CLK/],
  ['ADC', /ADC|AIN|ANALOG|VSENSE|_SENSE$/],
  ['PWM', /PWM/],
  ['GPIO', /GPIO|INT|IRQ|LED|BTN|BUTTON|EN$|RESET|NRST|BOOT/],
]

/** The bus a net belongs to, from its name; `other` when the name does not say. */
export const busOfNet = (name: string): string => (isPowerNet(name) ? 'power' : (first(BUSES, name.toUpperCase()) ?? 'other'))

export type PinDir = 'in' | 'out' | 'io' | 'power' | 'gnd' | 'analog'

/** A pin's direction from its electrical type in KiCad and its net; null for a pin that is not to be connected. */
export function pinDir(type: string | null, net: string, name: string): PinDir | null {
  const electrical = type?.toLowerCase().split('+')[0] ?? ''
  if (electrical === 'no_connect') return null
  if (isGroundNet(net) || /^(gnd|vss)/i.test(name)) return 'gnd'
  if (electrical.startsWith('power') || (electrical === 'passive' && isPowerNet(net))) return 'power'
  if (electrical === 'input') return /^(adc|ain|vref|a\d+$)/i.test(name) ? 'analog' : 'in'
  return electrical === 'output' ? 'out' : 'io'
}
