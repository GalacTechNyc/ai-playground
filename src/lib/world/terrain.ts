/**
 * World terrain heightfield (Dec 2026 city/world expansion, Nova lane).
 *
 * Pure and deterministic: same (x,z) always yields the same height, on
 * client, relay and tests. Design rules from the expansion brief:
 *  - r <= 100: perfectly flat at y=0. The original island (r <= 88),
 *    its landmarks, scatter and the Southern Meadow contest row
 *    (x=-26..32, z=48..56) are completely unchanged.
 *  - 100 < r: gentle hills from smooth value noise, amplitude growing
 *    with radius, so outer districts sit on flat plains near the core
 *    and rolling ground farther out.
 *  - Shoreline: land radius varies with angle (coves and headlands)
 *    around ISLAND_R; height eases down to beach level near the edge
 *    so outer beaches ring the island instead of a cliff.
 */
import { CORE_R, ISLAND_R } from "@/lib/places";

/** Radius inside which terrain is guaranteed flat (core + plains ring). */
export const FLAT_R = 100;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Deterministic lattice hash in [0,1). */
function hash(ix: number, iz: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth value noise at world scale `cell` (larger cell = broader hills). */
function noise(x: number, z: number, cell: number): number {
  const gx = x / cell, gz = z / cell;
  const ix = Math.floor(gx), iz = Math.floor(gz);
  const fx = smooth(gx - ix), fz = smooth(gz - iz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

/** Shoreline radius at an angle: coves bite in, headlands push out. */
export function shoreRadius(angle: number): number {
  const wobble = noise(Math.cos(angle) * 3 + 40, Math.sin(angle) * 3 + 40, 1.6) - 0.5;
  return ISLAND_R + wobble * 36; // ±18 around ISLAND_R
}

export function isLand(x: number, z: number): boolean {
  return Math.hypot(x, z) <= shoreRadius(Math.atan2(z, x));
}

/** Terrain height (top of ground). 0 across the flat core/plains. */
export function terrainHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r <= FLAT_R) return 0;
  const shore = shoreRadius(Math.atan2(z, x));
  // Hills fade in past the plains ring, amplitude up to ~7.
  const hillAmp = 7 * smooth(clamp01((r - FLAT_R) / 140));
  const hills = (noise(x, z, 64) * 0.65 + noise(x, z, 26) * 0.35 - 0.5) * 2 * hillAmp;
  // Ease down to beach level (-0.4) across the outer 48 units.
  const beach = smooth(clamp01((shore - r) / 48));
  const h = Math.max(0, hills) * beach - 0.4 * (1 - beach);
  return r > shore ? -1.2 : h;
}

/** Flat, buildable ground: inside the flat ring or on gentle outer plains. */
export function isBuildableFlat(x: number, z: number): boolean {
  if (!isLand(x, z)) return false;
  const r = Math.hypot(x, z);
  if (r <= FLAT_R) return true;
  const e = 2;
  const slope = Math.max(
    Math.abs(terrainHeight(x + e, z) - terrainHeight(x - e, z)),
    Math.abs(terrainHeight(x, z + e) - terrainHeight(x, z - e)),
  ) / (2 * e);
  return slope < 0.08 && terrainHeight(x, z) > -0.2;
}

/** True inside the frozen original island. */
export const inCore = (x: number, z: number) => Math.hypot(x, z) <= CORE_R;
