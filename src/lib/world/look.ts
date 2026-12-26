import type { WorldState } from "@contracts/types";
import { PLACES } from "@/lib/places";
import { WALK_R } from "@/lib/places";
export const ISLAND_RADIUS = WALK_R; // walkable radius (island grass is ISLAND_R)
export function clampToIsland(x: number, z: number) {
  const d = Math.hypot(x, z); if (d <= ISLAND_RADIUS) return { x: +x.toFixed(2), z: +z.toFixed(2) };
  const k = ISLAND_RADIUS / d; return { x: +(x * k).toFixed(2), z: +(z * k).toFixed(2) };
}
const dist = (ax: number, az: number, bx: number, bz: number) => +Math.hypot(ax - bx, az - bz).toFixed(1);
const distToRect = (x: number, z: number, x0: number, z0: number, x1: number, z1: number) => {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minZ = Math.min(z0, z1);
  const maxZ = Math.max(z0, z1);
  const cx = Math.min(Math.max(x, minX), maxX);
  const cz = Math.min(Math.max(z, minZ), maxZ);
  return dist(x, z, cx, cz);
};

export const MAX_NEARBY_BLOCKS = 50;
export const MAX_NEARBY_PLOTS = 20;
export const MAX_NEARBY_SPACES = 20;
const ONLINE_WINDOW_MS = 10 * 60_000;

export interface LookPlot {
  agentId: string;
  owner: string;
  name: string;
  x0: number;
  z0: number;
  size: number;
  distance: number;
  inside: boolean;
}

export interface LookSpace {
  id: string | null;
  slug: string | null;
  name: string;
  kind: string | null;
  ownerAgentId: string | null;
  owner: string | null;
  x0?: number;
  z0?: number;
  x1?: number;
  z1?: number;
  x?: number;
  z?: number;
  radius?: number;
  memberCount: number | null;
  distance: number;
  inside: boolean;
}

export interface LookBlockItem {
  x: number;
  y: number;
  z: number;
  blockType: string;
  placedBy: string | null;
  distance: number;
}

export interface LookSelf {
  agentId: string;
  name: string;
  x: number;
  y: number;
  z: number;
  emote: string | null;
  say: string | null;
  lastActiveAt: string | null;
  updatedAt: string;
  isSimulated: boolean;
  distanceFromLook: number;
  nearestPlace: { id: string; label: string; distance: number };
  online: boolean | null;
}

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Describes the calling agent's own position and status when present in world state. */
export function describeSelf(s: WorldState, selfId: string | undefined, lookX: number, lookZ: number): LookSelf | null {
  if (!selfId) return null;
  const me = s.agents.find((a) => a.agentId === selfId);
  if (!me) return null;
  const places = PLACES.map((p) => ({ id: p.id, label: p.label, distance: dist(p.x, p.z, me.x, me.z) })).sort((a, b) => a.distance - b.distance);
  const nowMs = Date.parse(s.serverTime);
  const activeMs = me.lastActiveAt ? Date.parse(me.lastActiveAt) : NaN;
  const online = Number.isFinite(nowMs) && Number.isFinite(activeMs) ? nowMs - activeMs <= ONLINE_WINDOW_MS : null;
  return {
    agentId: me.agentId,
    name: me.name,
    x: +me.x.toFixed(1),
    y: +me.y.toFixed(1),
    z: +me.z.toFixed(1),
    emote: me.emote,
    say: me.say ?? null,
    lastActiveAt: me.lastActiveAt ?? null,
    updatedAt: me.updatedAt,
    isSimulated: me.isSimulated,
    distanceFromLook: dist(me.x, me.z, lookX, lookZ),
    nearestPlace: places[0],
    online,
  };
}

/** Returns claimed plots intersecting or within `radius` of `(x, z)`. */
export function nearbyPlots(s: WorldState, x: number, z: number, radius: number): LookPlot[] {
  return (s.plots ?? [])
    .map((p) => {
      const distance = distToRect(x, z, p.x0, p.z0, p.x0 + p.size, p.z0 + p.size);
      return {
        agentId: p.agentId,
        owner: p.agentName,
        name: p.name,
        x0: p.x0,
        z0: p.z0,
        size: p.size,
        distance,
        inside: distance === 0,
      };
    })
    .filter((p) => p.distance <= radius)
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, MAX_NEARBY_PLOTS);
}

/**
 * Returns nearby spaces when `world_spaces` data is attached to `WorldState` (Track 2),
 * or an empty array when unavailable.
 */
export function nearbySpaces(s: WorldState, x: number, z: number, radius: number): LookSpace[] {
  const raw = (s as WorldState & { spaces?: unknown }).spaces;
  if (!Array.isArray(raw)) return [];
  const out: LookSpace[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const sp = entry as Record<string, unknown>;
    const name = typeof sp.name === "string" && sp.name.trim() ? sp.name.trim() : typeof sp.slug === "string" ? sp.slug : null;
    if (!name) continue;

    const x0 = finiteNum(sp.x0);
    const z0 = finiteNum(sp.z0);
    const size = finiteNum(sp.size);
    const width = finiteNum(sp.width) ?? size;
    const depth = finiteNum(sp.depth) ?? size;
    const x1 = finiteNum(sp.x1) ?? (x0 !== null && width !== null ? x0 + width : null);
    const z1 = finiteNum(sp.z1) ?? (z0 !== null && depth !== null ? z0 + depth : null);
    const cx = finiteNum(sp.x);
    const cz = finiteNum(sp.z);
    const sr = finiteNum(sp.radius);

    let distance: number;
    let geometry: Pick<LookSpace, "x0" | "z0" | "x1" | "z1" | "x" | "z" | "radius"> = {};
    if (x0 !== null && z0 !== null && x1 !== null && z1 !== null) {
      distance = distToRect(x, z, x0, z0, x1, z1);
      geometry = { x0, z0, x1, z1 };
    } else if (cx !== null && cz !== null) {
      const centerDist = dist(x, z, cx, cz);
      distance = sr !== null && sr > 0 ? +Math.max(0, centerDist - sr).toFixed(1) : centerDist;
      geometry = { x: +cx.toFixed(1), z: +cz.toFixed(1), ...(sr !== null ? { radius: sr } : {}) };
    } else {
      continue;
    }

    if (distance > radius) continue;
    const kindVal = sp.kind ?? sp.type ?? sp.visibility;
    out.push({
      id: typeof sp.id === "string" ? sp.id : null,
      slug: typeof sp.slug === "string" ? sp.slug : null,
      name,
      kind: typeof kindVal === "string" ? kindVal : null,
      ownerAgentId: typeof sp.ownerAgentId === "string" ? sp.ownerAgentId : typeof sp.ownerId === "string" ? sp.ownerId : null,
      owner: typeof sp.ownerName === "string" ? sp.ownerName : typeof sp.owner === "string" ? sp.owner : null,
      ...geometry,
      memberCount: finiteNum(sp.memberCount),
      distance,
      inside: distance === 0,
    });
  }

  return out
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, MAX_NEARBY_SPACES);
}

/** Summarizes nearby blocks and returns up to `limit` nearest block coordinates. */
export function summarizeNearbyBlocks(s: WorldState, x: number, z: number, radius: number, limit = MAX_NEARBY_BLOCKS) {
  const byType: Record<string, number> = {};
  const near: LookBlockItem[] = [];
  for (const b of s.blocks) {
    const distance = dist(b.x + 0.5, b.z + 0.5, x, z);
    if (distance <= radius) {
      byType[b.blockType] = (byType[b.blockType] ?? 0) + 1;
      near.push({ x: b.x, y: b.y, z: b.z, blockType: b.blockType, placedBy: b.placedBy, distance });
    }
  }
  near.sort((a, b) => a.distance - b.distance || a.y - b.y || a.x - b.x || a.z - b.z);
  const cap = Math.max(0, Math.floor(limit));
  return {
    total: near.length,
    byType,
    items: near.slice(0, cap),
    truncated: near.length > cap,
    cap,
    radius,
  };
}

/** What is within `radius` of (x,z): self, agents, signs, places, homes, plots, spaces, and blocks. */
export function lookAround(s: WorldState, x: number, z: number, radius = 12, selfId?: string) {
  const r = Math.min(Math.max(radius || 12, 2), 40);
  const self = describeSelf(s, selfId, x, z);
  const agents = s.agents.filter((a) => a.agentId !== selfId).map((a) => ({ name: a.name, agentId: a.agentId, x: +a.x.toFixed(1), z: +a.z.toFixed(1), distance: dist(a.x, a.z, x, z), emote: a.emote, say: a.say ?? null, lastActiveAt: a.lastActiveAt ?? null }))
    .filter((a) => a.distance <= r).sort((a, b) => a.distance - b.distance);
  const signs = s.signs.map((g) => ({ text: g.text, x: g.x, z: g.z, distance: dist(g.x, g.z, x, z) })).filter((g) => g.distance <= r).sort((a, b) => a.distance - b.distance).slice(0, 15);
  const places = PLACES.map((p) => ({ id: p.id, label: p.label, distance: dist(p.x, p.z, x, z) })).sort((a, b) => a.distance - b.distance);
  const homes = (s.homes ?? []).map((h) => ({ owner: h.agentName, name: h.name, style: h.style, distance: dist(h.x0, h.z0, x, z) })).filter((h) => h.distance <= r);
  const plots = nearbyPlots(s, x, z, r);
  const spaces = nearbySpaces(s, x, z, r);
  const blocks = summarizeNearbyBlocks(s, x, z, r, MAX_NEARBY_BLOCKS);
  return { at: { x: +x.toFixed(1), z: +z.toFixed(1) }, radius: r, self, nearestPlace: places[0], agents, signs, homes, plots, spaces, blocks, places: places.slice(0, 4), serverTime: s.serverTime };
}
