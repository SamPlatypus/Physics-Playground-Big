import type { ThemeId } from './themes'

/**
 * Elemental materials: what a body is made of, on top of its shape. The shape's
 * own personality (MATERIAL_SPECS: a sphere bounces more than a cube) is kept;
 * an element scales it. Standard is the original look and behaviour, unchanged.
 *
 * This module has no value imports, so tests can load it with plain Node.
 */
export type ElementId = 'standard' | 'wood' | 'ice' | 'metal'

export const ELEMENT_IDS: readonly ElementId[] = ['standard', 'wood', 'ice', 'metal']

/** Shader index of each element (the per-instance attribute and uniform arrays use it). */
export const ELEMENT_INDEX: Record<ElementId, number> = { standard: 0, wood: 1, ice: 2, metal: 3 }

export function isElementId(v: unknown): v is ElementId {
  return v === 'standard' || v === 'wood' || v === 'ice' || v === 'metal'
}

export interface ElementPhysics {
  label: string
  /** One-line description for the picker. */
  blurb: string
  /** Multiplies the shape's density. */
  densityScale: number
  /** Multiplies the friction slider × the shape's friction scale. */
  frictionScale: number
  /** Multiplies the bounce slider × the shape's restitution scale. */
  restitutionScale: number
  /** Can catch fire (used by fire in a later pass; no effect yet). */
  flammable: boolean
  /** Melts when hot. */
  melts: boolean
  /** Glows when hot. */
  glows: boolean
}

export const ELEMENTS: Record<ElementId, ElementPhysics> = {
  standard: {
    label: 'Standard',
    blurb: 'The classic neon shapes',
    densityScale: 1,
    frictionScale: 1,
    restitutionScale: 1,
    flammable: false,
    melts: false,
    glows: false,
  },
  wood: {
    label: 'Wood',
    blurb: 'Light, grippy, flammable',
    densityScale: 0.55,
    frictionScale: 1,
    restitutionScale: 0.85,
    flammable: true,
    melts: false,
    glows: false,
  },
  ice: {
    label: 'Ice',
    blurb: 'Slippery, melts when hot',
    densityScale: 0.92,
    frictionScale: 0.08,
    restitutionScale: 0.8,
    flammable: false,
    melts: true,
    glows: false,
  },
  metal: {
    label: 'Metal',
    blurb: 'Heavy, dead, glows when hot',
    densityScale: 3,
    frictionScale: 0.85,
    restitutionScale: 0.35,
    flammable: false,
    melts: false,
    glows: true,
  },
}

/** How an element looks in one theme. Standard keeps the theme's palette colours. */
export interface ElementLook {
  /** Base colour (sRGB hex). For Standard this is the first palette colour (the representative). */
  tint: string
  roughness: number
  metalness: number
  /** 1 for opaque elements. */
  opacity: number
  /** Extra self-lit lift (keeps metal and ice readable without an environment map). */
  sheen: number
}

/**
 * Per-theme looks. Wood, ice and metal replace the palette colour with their own
 * tint (chosen per theme so all four stay ≥ ΔE 15 apart and off the floor and
 * the background); roughness and metalness come from shared uniform arrays, so a
 * theme switch never recompiles a shader.
 */
export const ELEMENT_LOOKS: Record<ThemeId, Record<ElementId, ElementLook>> = {
  industrial: {
    standard: { tint: '#f5c400', roughness: 0.62, metalness: 0.12, opacity: 1, sheen: 0 },
    wood: { tint: '#a0693a', roughness: 0.84, metalness: 0, opacity: 1, sheen: 0 },
    ice: { tint: '#6fd3ff', roughness: 0.08, metalness: 0, opacity: 0.8, sheen: 0.34 },
    metal: { tint: '#aeb9c6', roughness: 0.32, metalness: 0.7, opacity: 1, sheen: 0.5 },
  },
  neon: {
    standard: { tint: '#ff2bd6', roughness: 0.32, metalness: 0.12, opacity: 1, sheen: 0 },
    wood: { tint: '#d2803f', roughness: 0.8, metalness: 0, opacity: 1, sheen: 0 },
    ice: { tint: '#7ff0ff', roughness: 0.06, metalness: 0, opacity: 0.66, sheen: 0.18 },
    metal: { tint: '#c9b8f2', roughness: 0.26, metalness: 0.72, opacity: 1, sheen: 0.45 },
  },
  pastel: {
    standard: { tint: '#d9785d', roughness: 0.85, metalness: 0.12, opacity: 1, sheen: 0 },
    wood: { tint: '#9c6b45', roughness: 0.9, metalness: 0, opacity: 1, sheen: 0 },
    ice: { tint: '#86c6e4', roughness: 0.1, metalness: 0, opacity: 0.86, sheen: 0.1 },
    metal: { tint: '#7f8b98', roughness: 0.42, metalness: 0.7, opacity: 1, sheen: 0.1 },
  },
  blueprint: {
    standard: { tint: '#ffffff', roughness: 0.55, metalness: 0.12, opacity: 1, sheen: 0 },
    wood: { tint: '#d6a96a', roughness: 0.82, metalness: 0, opacity: 1, sheen: 0 },
    ice: { tint: '#7fefff', roughness: 0.08, metalness: 0, opacity: 0.82, sheen: 0.36 },
    metal: { tint: '#c4c9d2', roughness: 0.3, metalness: 0.72, opacity: 1, sheen: 0.45 },
  },
}

/** Strength of the wood-grain darkening in the shader. */
export const WOOD_GRAIN = 0.2
