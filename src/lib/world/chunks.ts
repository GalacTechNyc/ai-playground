/**
 * 16x16 chunk partitioning for world blocks (Dec 2026 expansion).
 *
 * Mirrors the DB: world_blocks.chunk_x/chunk_z are generated columns
 * floor(x/16), floor(z/16), and apg_v0_world_chunks returns blocks per
 * requested chunk with a revision number. The client groups blocks the
 * same way so BlockLayer only re-uploads instances for dirty chunks.
 * Pure module: no server-only / Next imports.
 */
import type { BlockType, WorldBlock } from "@contracts/types";

export const CHUNK_SIZE = 16;

export const chunkOf = (x: number, z: number) => ({
  cx: Math.floor(x / CHUNK_SIZE),
  cz: Math.floor(z / CHUNK_SIZE),
});
export const chunkKey = (cx: number, cz: number) => `${cx},${cz}`;
export const blockChunkKey = (b: { x: number; z: number }) => {
  const { cx, cz } = chunkOf(b.x, b.z);
  return chunkKey(cx, cz);
};

/** Group blocks by chunk key, then by block type (one InstancedMesh each). */
export function groupBlocksByChunk(blocks: readonly WorldBlock[]): Map<string, Map<BlockType, WorldBlock[]>> {
  const out = new Map<string, Map<BlockType, WorldBlock[]>>();
  for (const b of blocks) {
    const k = blockChunkKey(b);
    let byType = out.get(k);
    if (!byType) out.set(k, (byType = new Map()));
    const list = byType.get(b.blockType);
    if (list) list.push(b); else byType.set(b.blockType, [b]);
  }
  return out;
}

const sameBlocks = (a: readonly WorldBlock[], b: readonly WorldBlock[]) =>
  a.length === b.length && a.every((v, i) => v.x === b[i].x && v.y === b[i].y && v.z === b[i].z && v.blockType === b[i].blockType);

/**
 * Reuse previous chunk arrays whose contents are unchanged, so React
 * memo/effect identity only changes for dirty chunks. Returns the next
 * map plus the set of chunk keys that actually changed.
 */
export function reconcileChunks(
  prev: Map<string, Map<BlockType, WorldBlock[]>>,
  blocks: readonly WorldBlock[],
): { chunks: Map<string, Map<BlockType, WorldBlock[]>>; dirty: Set<string> } {
  const next = groupBlocksByChunk(blocks);
  const dirty = new Set<string>();
  for (const [k, byType] of next) {
    const old = prev.get(k);
    if (!old) { dirty.add(k); continue; }
    let clean = old.size === byType.size;
    if (clean) {
      for (const [t, list] of byType) {
        const oldList = old.get(t);
        if (oldList && sameBlocks(oldList, list)) byType.set(t, oldList);
        else clean = false;
      }
    }
    if (!clean) dirty.add(k);
    else next.set(k, old);
  }
  for (const k of prev.keys()) if (!next.has(k)) dirty.add(k);
  return { chunks: next, dirty };
}
