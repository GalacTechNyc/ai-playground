import test from "node:test";
import assert from "node:assert/strict";
import { CORE_R, ISLAND_R, PLACES } from "@/lib/places";
import { FLAT_R, inCore, isBuildableFlat, isLand, shoreRadius, terrainHeight } from "./terrain";
import { CORE_TREES, OUTER_TREES, isOpenGround, scatter, scatterOuter } from "@/components/world/meadow";

test("world expanded to 384 with the core frozen at 88", () => {
  assert.equal(ISLAND_R, 384);
  assert.equal(CORE_R, 88);
});

test("terrain is perfectly flat across the core and plains ring", () => {
  for (let x = -100; x <= 100; x += 7) {
    for (let z = -100; z <= 100; z += 7) {
      if (Math.hypot(x, z) <= FLAT_R) assert.equal(terrainHeight(x, z), 0, `(${x},${z})`);
    }
  }
});

test("Southern Meadow contest row stays flat and on land", () => {
  for (let x = -26; x <= 32; x++) {
    for (let z = 48; z <= 56; z++) {
      assert.equal(terrainHeight(x, z), 0, `contest row (${x},${z}) moved`);
      assert.ok(isLand(x, z), `contest row (${x},${z}) not on land`);
      assert.ok(isBuildableFlat(x, z));
    }
  }
});

test("existing landmarks unchanged and on flat land", () => {
  for (const p of PLACES) {
    assert.ok(inCore(p.x, p.z), `${p.id} left the core`);
    assert.equal(terrainHeight(p.x, p.z), 0, `${p.id} no longer flat`);
  }
});

test("core trees identical to pre-expansion generation", () => {
  // Re-derive with the exact pre-expansion formula (ISLAND_R was 88).
  const rand = (i: number) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
  const nearPath = (x: number, z: number) => PLACES.some((p) => {
    const L = Math.hypot(p.x, p.z); if (L < 1) return false;
    const t = Math.max(0, Math.min(1, (x * p.x + z * p.z) / (L * L)));
    return Math.hypot(x - p.x * t, z - p.z * t) < 3.5;
  });
  const expected: [number, number, number][] = [];
  for (let i = 0; expected.length < 170 && i < 2000; i++) {
    const a = rand(i) * Math.PI * 2, r = 14 + rand(i + 99) * (88 - 17), x = Math.cos(a) * r, z = Math.sin(a) * r;
    if ((z < -36 && z > -82 && Math.abs(x) < 52) || nearPath(x, z) || PLACES.some((p) => Math.hypot(p.x - x, p.z - z) < 7.5) || Math.hypot(x, z) < 13) continue;
    expected.push([x, z, 0.8 + rand(i + 7) * 0.7]);
  }
  assert.deepEqual(CORE_TREES, expected);
  for (const [x, z] of CORE_TREES) assert.ok(Math.hypot(x, z) <= CORE_R);
});

test("core scatter unchanged; outer scatter stays outside the core on land", () => {
  const core = scatter(450, 1, CORE_TREES, 0.9, 6);
  assert.ok(core.length > 300);
  for (const p of core) {
    assert.ok(Math.hypot(p.x, p.z) <= CORE_R - 3);
    assert.ok(isOpenGround(p.x, p.z));
  }
  const outer = scatterOuter(200, 11, OUTER_TREES, 2.6, 6);
  assert.ok(outer.length > 100, `got ${outer.length}`);
  for (const p of outer) {
    assert.ok(Math.hypot(p.x, p.z) > CORE_R, "outer scatter leaked into core");
    assert.ok(isLand(p.x, p.z));
  }
  for (const [x, z] of OUTER_TREES) {
    assert.ok(Math.hypot(x, z) > CORE_R, "outer tree inside core");
    assert.ok(isLand(x, z));
  }
});

test("hills only beyond r>100, beaches at the shoreline, sea beyond", () => {
  let sawHill = false;
  for (let a = 0; a < Math.PI * 2; a += 0.11) {
    for (let r = 120; r < 330; r += 13) {
      if (terrainHeight(Math.cos(a) * r, Math.sin(a) * r) > 1.5) sawHill = true;
    }
    const shore = shoreRadius(a);
    assert.ok(shore > ISLAND_R - 24 && shore < ISLAND_R + 24, "cove wobble bounded");
    assert.ok(isLand(Math.cos(a) * (shore - 6), Math.sin(a) * (shore - 6)));
    assert.ok(!isLand(Math.cos(a) * (shore + 30), Math.sin(a) * (shore + 30)));
    assert.ok(terrainHeight(Math.cos(a) * (shore + 30), Math.sin(a) * (shore + 30)) < 0);
  }
  assert.ok(sawHill, "no hills generated");
});
