// Meadow scatter: wildflowers, bushes and rocks across open grass (issue #9-friendly: all instanced).
// Pure helpers so placement is deterministic and testable.
//
// Dec 2026 expansion: original-island (r <= CORE_R) scatter is FROZEN.
// scatter()/isOpenGround() pin their radius to CORE_R so core placement is
// identical before and after expansion; outer districts use scatterOuter().
import { CORE_R, ISLAND_R, PLACES } from "@/lib/places";
import { isLand, terrainHeight } from "@/lib/world/terrain";
const AR = PLACES.find((p) => p.id === "arcade")!, WS = PLACES.find((p) => p.id === "workshop")!;
import { LAKE } from "./lake";

export type Scatter = { x: number; z: number; s: number; rot: number; color: number };
export const FLOWER_COLORS = ["#f472b6", "#facc15", "#ffffff", "#a78bfa", "#fb923c", "#60a5fa"] as const;
const rand = (i: number) => { const x = Math.sin(i * 91.7 + 47.3) * 24634.6345; return x - Math.floor(x); };

const nearPath = (x: number, z: number, w: number) => PLACES.some((p) => {
  const L = Math.hypot(p.x, p.z); if (L < 1) return false;
  const t = Math.max(0, Math.min(1, (x * p.x + z * p.z) / (L * L)));
  return Math.hypot(x - p.x * t, z - p.z * t) < w;
});

/** True when (x,z) is open grass: on the island, off paths, plaza, buildings, the lake and the north district. */
export function isOpenGround(x: number, z: number): boolean {
  const r = Math.hypot(x, z);
  if (r < 13 || r > CORE_R - 3) return false;
  if (z < -35 && Math.abs(x) < 53) return false; // AI Lounge + Homes Row
  if (Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 1.5) return false;
  if (Math.abs(x - (WS.x - 4)) < 8 && Math.abs(z - WS.z) < 8) return false; // Creator Workshop pad
  if (Math.abs(x - (AR.x + 6)) < 5.5 && Math.abs(z - AR.z) < 7.5) return false; // Arcade Hall
  if (nearPath(x, z, 2.2)) return false;
  return !PLACES.some((p) => Math.hypot(p.x - x, p.z - z) < 5);
}

/** Deterministic scatter of `count` items on open ground, keeping `gap` from trees and each other. */
export function scatter(count: number, seed: number, trees: readonly [number, number, number][], gap = 1.2, colors = 1): Scatter[] {
  const out: Scatter[] = [];
  for (let i = 0; out.length < count && i < count * 40; i++) {
    const k = seed * 1000 + i, a = rand(k) * Math.PI * 2, r = 13 + Math.sqrt(rand(k + 0.5)) * (CORE_R - 16);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!isOpenGround(x, z)) continue;
    if (trees.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 1.6)) continue;
    if (out.some((o) => Math.hypot(o.x - x, o.z - z) < gap)) continue;
    out.push({ x, z, s: 0.7 + rand(k + 3) * 0.6, rot: rand(k + 5) * Math.PI * 2, color: Math.floor(rand(k + 7) * colors) % colors });
  }
  return out;
}

/** Outer-district scatter (r > CORE_R): on land, off the beach slope,
 *  sparse enough to leave whole neighborhoods buildable. Own seed space
 *  (offset far from core seeds) so core placement is untouched. */
export function scatterOuter(count: number, seed: number, trees: readonly [number, number, number][], gap = 2.2, colors = 1): Scatter[] {
  const out: Scatter[] = [];
  for (let i = 0; out.length < count && i < count * 60; i++) {
    const k = 900000 + seed * 1000 + i, a = rand(k) * Math.PI * 2;
    const r = CORE_R + 6 + Math.sqrt(rand(k + 0.5)) * (ISLAND_R - CORE_R - 22);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!isLand(x, z) || terrainHeight(x, z) < -0.15) continue;
    if (trees.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 1.8)) continue;
    if (out.some((o) => Math.hypot(o.x - x, o.z - z) < gap)) continue;
    out.push({ x, z, s: 0.7 + rand(k + 3) * 0.6, rot: rand(k + 5) * Math.PI * 2, color: Math.floor(rand(k + 7) * colors) % colors });
  }
  return out;
}

// ---- Trees (moved from Island.tsx so core-freeze is unit-testable) ----
const treeRand = (i: number) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const nearTreePath = (x: number, z: number) => PLACES.some((p) => {
  const L = Math.hypot(p.x, p.z); if (L < 1) return false;
  const t = Math.max(0, Math.min(1, (x * p.x + z * p.z) / (L * L)));
  return Math.hypot(x - p.x * t, z - p.z * t) < 3.5;
});

/** Original-island trees. FROZEN: generation pinned to CORE_R with the exact
 *  pre-expansion formula/seeds, so positions are identical before and after. */
export const CORE_TREES: [number, number, number][] = (() => {
  const out: [number, number, number][] = [];
  for (let i = 0; out.length < 170 && i < 2000; i++) {
    const a = treeRand(i) * Math.PI * 2, r = 14 + treeRand(i + 99) * (CORE_R - 17), x = Math.cos(a) * r, z = Math.sin(a) * r;
    if ((z < -36 && z > -82 && Math.abs(x) < 52) || nearTreePath(x, z) || PLACES.some((p) => Math.hypot(p.x - x, p.z - z) < 7.5) || Math.hypot(x, z) < 13) continue;
    out.push([x, z, 0.8 + treeRand(i + 7) * 0.7]);
  }
  return out;
})();

/** Outer-district trees (r > CORE_R), own seed space; sparser than the core
 *  so neighborhoods stay buildable. On land, off the beach slope. */
export const OUTER_TREES: [number, number, number][] = (() => {
  const out: [number, number, number][] = [];
  for (let i = 0; out.length < 650 && i < 20000; i++) {
    const k = 500000 + i;
    const a = treeRand(k) * Math.PI * 2, r = CORE_R + 8 + Math.sqrt(treeRand(k + 99)) * (ISLAND_R - CORE_R - 26);
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    if (!isLand(x, z) || terrainHeight(x, z) < -0.1) continue;
    if (out.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 5)) continue;
    out.push([x, z, 0.8 + treeRand(k + 7) * 0.9]);
  }
  return out;
})();

export const TREES: [number, number, number][] = [...CORE_TREES, ...OUTER_TREES];
