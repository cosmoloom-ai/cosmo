import type { Size } from '../model'

/** The room a drawing is laid out for; one that is much larger is read zoomed out. */
const SCREEN: Size = { w: 1600, h: 1000 }

/** Zoom at which a drawing fits a screen, at most 1. */
export const fitZoom = ({ w, h }: Size): number => Math.min(1, SCREEN.w / Math.max(1, w), SCREEN.h / Math.max(1, h))

/** Width of a drawing that covers `area` in the shape of a screen. */
export const screenWidth = (area: number): number => Math.max(SCREEN.w, Math.sqrt(area * (SCREEN.w / SCREEN.h)))
