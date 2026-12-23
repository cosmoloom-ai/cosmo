/** A phone or tablet of the emulator dialog, running or not. */
export interface EmulatorDevice {
  /** The same whether it runs or not. */
  key: string
  name: string
  platform: 'android' | 'ios'
  /** `iOS 18.2`; empty when it does not say. */
  version: string
  /** `blocked`: a real device whose owner has not allowed this computer yet. */
  state: 'off' | 'starting' | 'running' | 'stopping' | 'blocked' | 'offline'
  /** False for a real device, connected by cable or network. */
  virtual: boolean
}

export interface EmulatorList {
  devices: EmulatorDevice[]
  /** Android's tools are there: `adb`, and `emulator` for virtual devices. */
  android: { adb: boolean; emulator: boolean }
  /** Xcode's simulators can be used; null where there is no Xcode. */
  ios: boolean | null
  /** The one the agents that work in the folder asked for use. */
  attached: string | null
}

/** What the dialog sends to a device. Positions are fractions of the screen. */
export type EmulatorTouch =
  | { name: 'tap'; x: number; y: number }
  | { name: 'swipe'; x1: number; y1: number; x2: number; y2: number; duration: number }
  | { name: 'type'; text: string }
  | { name: 'key'; key: string }
  | { name: 'rotate'; orientation: 'portrait' | 'landscape_left' }

/** Its screen as PNG, or why there is none at the moment. */
export type EmulatorScreen = { picture: Uint8Array } | { error: string }

/** The size a PNG says it has. */
export function pngSize(png: Uint8Array): [width: number, height: number] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  return [view.getUint32(16), view.getUint32(20)]
}
