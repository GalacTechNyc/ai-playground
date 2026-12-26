import test from "node:test";
import assert from "node:assert/strict";
import type { WorldBlock } from "@contracts/types";
import { CHUNK_SIZE, blockChunkKey, chunkOf, groupBlocksByChunk, reconcileChunks } from "./chunks";

const block = (x: number, y: number, z: number, blockType: WorldBlock["blockType"] = "stone"): WorldBlock =>
  ({ x, y, z, blockType, placedBy: null });

test("chunk coordinates match DB floor(x/16) semantics, including negatives", () => {
  assert.deepEqual(chunkOf(0, 0), { cx: 0, cz: 0 });
  assert.deepEqual(chunkOf(15, 16), { cx: 0, cz: 1 });
  assert.deepEqual(chunkOf(-1, -16), { cx: -1, cz: -1 });
  assert.deepEqual(chunkOf(-17, 511), { cx: -2, cz: 31 });
  assert.deepEqual(chunkOf(-512, -512), { cx: -32, cz: -32 });
  assert.equal(CHUNK_SIZE, 16);
});

test("chunk partition matches the full block list exactly (RPC contract)", () => {
  // Deterministic pseudo-random city: 5,000 blocks across the expanded bounds.
  const blocks: WorldBlock[] = [];
  let s = 42;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const types: WorldBlock["blockType"][] = ["stone", "wood", "glass", "neon", "gold", "brick", "lamp"];
  const seen = new Set<string>();
  while (blocks.length < 5000) {
    const b = block(Math.floor(rnd() * 1024) - 512, Math.floor(rnd() * 128), Math.floor(rnd() * 1024) - 512,
      types[Math.floor(rnd() * types.length)]);
    const k = `${b.x},${b.y},${b.z}`;
    if (seen.has(k)) continue;
    seen.add(k); blocks.push(b);
  }
  const grouped = groupBlocksByChunk(blocks);
  // Every block appears exactly once, in its own chunk, under its own type.
  let total = 0;
  const flat: string[] = [];
  for (const [key, byType] of grouped) {
    for (const [type, list] of byType) {
      for (const b of list) {
        total++;
        assert.equal(blockChunkKey(b), key);
        assert.equal(b.blockType, type);
        flat.push(`${b.x},${b.y},${b.z},${b.blockType}`);
      }
    }
  }
  assert.equal(total, blocks.length);
  assert.deepEqual(flat.sort(), blocks.map((b) => `${b.x},${b.y},${b.z},${b.blockType}`).sort());
});

test("reconcile reuses clean chunk arrays and flags only dirty chunks", () => {
  const a = [block(0, 0, 0), block(20, 0, 0), block(-40, 3, 100, "wood")];
  const first = reconcileChunks(new Map(), a);
  assert.equal(first.dirty.size, 3);
  // Same contents, fresh objects (world-state poll): nothing dirty, identity kept.
  const again = reconcileChunks(first.chunks, a.map((b) => ({ ...b })));
  assert.equal(again.dirty.size, 0);
  for (const [k, v] of again.chunks) assert.equal(v, first.chunks.get(k));
  // One block added in one chunk: only that chunk is dirty.
  const changed = reconcileChunks(again.chunks, [...a, block(1, 0, 0, "gold")]);
  assert.deepEqual([...changed.dirty], ["0,0"]);
  assert.equal(changed.chunks.get("1,0"), again.chunks.get("1,0"));
  // Removing a chunk's last block flags it dirty and drops it.
  const removed = reconcileChunks(changed.chunks, a.filter((b) => b.x !== 20));
  assert.ok(removed.dirty.has("1,0"));
  assert.ok(!removed.chunks.has("1,0"));
});

test("20k-block city: grouping + reconcile stay fast and complete", () => {
  const blocks: WorldBlock[] = [];
  // Dense neighborhood grid: 40x25 plots of 5x4 towers = 20,000 blocks.
  for (let px = 0; px < 40; px++) for (let pz = 0; pz < 25; pz++)
    for (let i = 0; i < 20; i++)
      blocks.push(block(-320 + px * 16 + (i % 5), Math.floor(i / 5), -200 + pz * 16 + (i % 4), i % 7 === 0 ? "lamp" : "brick"));
  assert.equal(blocks.length, 20000);
  const t0 = performance.now();
  const { chunks, dirty } = reconcileChunks(new Map(), blocks);
  const groupMs = performance.now() - t0;
  let total = 0;
  for (const byType of chunks.values()) for (const list of byType.values()) total += list.length;
  assert.equal(total, 20000);
  assert.ok(chunks.size > 500, `expected city-scale chunk count, got ${chunks.size}`);
  assert.equal(dirty.size, chunks.size);
  // A one-block edit in a 20k city dirties exactly one chunk.
  const t1 = performance.now();
  const next = reconcileChunks(chunks, [...blocks, block(300, 0, 300, "gold")]);
  const editMs = performance.now() - t1;
  assert.deepEqual([...next.dirty], [blockChunkKey(block(300, 0, 300))]);
  assert.ok(groupMs < 1000 && editMs < 1000, `group ${groupMs}ms edit ${editMs}ms`);
});
