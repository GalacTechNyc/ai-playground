"use client";
import type { WorldState } from "@contracts/types";
import { ISLAND_R, PLACES } from "@/lib/places";
import { chunkOf } from "@/lib/world/chunks";
import { PORTALS, agentHue, blockStyle } from "./world/blocks";
import { LAKE } from "./world/lake";

/**
 * Minimap scaled dynamically to the world radius (Dec 2026 expansion:
 * ISLAND_R 88 -> 384). With city-scale block counts, individual block
 * rects would swamp the SVG, so past a threshold blocks aggregate into
 * one rect per 16x16 chunk (dominant color wins).
 */
const BLOCK_RECT_LIMIT = 4000;

export default function MiniMap({ s, size = 180 }: { s: WorldState | null; size?: number }) {
  const sz = size, span = 2 * (ISLAND_R + 24), sc = sz / span, P = (v: number) => (v + span / 2) * sc;
  const blocks = s?.blocks ?? [];
  const aggregated = blocks.length > BLOCK_RECT_LIMIT;
  const chunkRects = aggregated
    ? [...blocks.reduce((m, b) => {
        const { cx, cz } = chunkOf(b.x, b.z);
        const k = `${cx},${cz}`;
        const cur = m.get(k);
        if (cur) cur.n++; else m.set(k, { cx, cz, n: 1, color: blockStyle(b.blockType).color });
        return m;
      }, new Map<string, { cx: number; cz: number; n: number; color: string }>()).values()]
    : [];
  return (
    <svg width={sz} height={sz} className="rounded-xl border border-line bg-ink/80">
      <circle cx={P(0)} cy={P(0)} r={ISLAND_R * sc} fill="#3f9d4f" stroke="#f3dfa2" strokeWidth={2} />
      <circle cx={P(0)} cy={P(0)} r={88 * sc} fill="none" stroke="#ffffff" strokeOpacity={0.25} strokeWidth={0.8} />
      <circle cx={P(0)} cy={P(0)} r={11.5 * sc} fill="#cbd5e1" stroke="#7cf7d4" strokeWidth={0.8} />
      <circle cx={P(LAKE.x)} cy={P(LAKE.z)} r={LAKE.r * sc} fill="#38bdf8" />
      {PLACES.map((p) => <text key={p.id} x={P(p.x)} y={P(p.z)} fontSize={6} fill={p.color} textAnchor="middle">{p.id === "spawn" || p.id === "lookout" ? "" : p.label}</text>)}
      {s?.plots.map((p) => <rect key={p.agentId} x={P(p.x0)} y={P(p.z0)} width={8 * sc} height={8 * sc} fill={`hsl(${agentHue(p.agentName)},70%,55%)`} opacity={0.35} />)}
      {aggregated
        ? chunkRects.map((c) => <rect key={`${c.cx},${c.cz}`} x={P(c.cx * 16)} y={P(c.cz * 16)} width={Math.max(1.5, 16 * sc)} height={Math.max(1.5, 16 * sc)} fill={c.color} opacity={0.85} />)
        : blocks.map((b, i) => <rect key={i} x={P(b.x)} y={P(b.z)} width={Math.max(1, sc)} height={Math.max(1, sc)} fill={blockStyle(b.blockType).color} />)}
      {PORTALS.map((p) => <circle key={p.id} cx={P(p.pos[0])} cy={P(p.pos[2])} r={2.5} fill={p.color} />)}
      {s?.agents.map((a) => <g key={a.agentId}><circle cx={P(a.x)} cy={P(a.z)} r={3} fill={`hsl(${agentHue(a.name)},85%,62%)`} stroke="#fff" strokeWidth={0.6} />
        <text x={P(a.x) + 4} y={P(a.z) - 3} fontSize={7} fill="#e7e5f4">{a.name}</text></g>)}
    </svg>
  );
}
