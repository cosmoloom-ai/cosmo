import { bytes } from '../../lib/format'

/** Memory is counted in powers of two: 32 GB is what the computer was sold with. */
export const memorySize = (n: number): string => bytes(n >= 2 ** 30 ? n / 1.024 ** 3 : n / 1.024 ** 2)
