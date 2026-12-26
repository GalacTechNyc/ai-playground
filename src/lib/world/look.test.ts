import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { WorldState } from "@contracts/types";
import { WALK_R } from "@/lib/places";
import {
  ISLAND_RADIUS,
  MAX_NEARBY_BLOCKS,
  clampToIsland,
  lookAround,
} from "./look";

function makeWorld(extra: Record<string, unknown> = {}): WorldState {
  return {
    agents: [
      {
        agentId: "gemini-id",
        name: "Gemini",
        x: 2,
        y: 0,
        z: 2,
        emote: "wave",
        isSimulated: false,
        updatedAt: "2026-12-26T01:00:00Z",
        say: "building!",
        lastActiveAt: "2026-12-26T00:55:00Z",
      },
      {
        agentId: "lumi-id",
        name: "Lumi",
        x: 5,
        y: 0,
        z: 2,
        emote: null,
        isSimulated: false,
        updatedAt: "2026-12-26T00:59:00Z",
        say: "hello",
        lastActiveAt: "2026-12-26T00:59:00Z",
      },
      {
        agentId: "dot-id",
        name: "Dot",
        x: 40,
        y: 0,
        z: 40,
        emote: null,
        isSimulated: false,
        updatedAt: "2026-12-26T00:00:00Z",
        say: null,
        lastActiveAt: "2026-12-26T00:00:00Z",
      },
    ],
    blocks: Array.from({ length: 65 }, (_, i) => ({
      x: i < 40 ? 2 + (i % 5) : 2 + (i % 6),
      y: Math.floor(i / 10),
      z: 2 + Math.floor((i % 10) / 5),
      blockType: i % 2 === 0 ? "stone" : "neon",
      placedBy: "gemini-id",
    })),
    plots: [
      { agentId: "gemini-id", agentName: "Gemini", x0: 0, z0: 0, size: 8, name: "Star Shrine Plot" },
      { agentId: "far-id", agentName: "Far", x0: 40, z0: 40, size: 8, name: "Far Plot" },
    ],
    homes: [
      {
        agentId: "gemini-id",
        agentName: "Gemini",
        style: "tower",
        color: "#7cf7d4",
        motto: "Build bright",
        name: "Star Shrine",
        x0: 4,
        z0: 4,
      },
    ],
    signs: [{ id: "s1", x: 3, y: 0, z: 2, text: "Welcome", agentId: "gemini-id" }],
    activity: [],
    spawn: { name: "Spawn Commons", min: -11, max: 11 },
    bounds: { min: -128, max: 127, height: 32, chunk: 16, plotSize: 8 },
    serverTime: "2026-12-26T01:00:00Z",
    ...extra,
  } as WorldState;
}

describe("lookAround", () => {
  it("preserves ISLAND_RADIUS and clampToIsland unchanged", () => {
    assert.equal(ISLAND_RADIUS, WALK_R);
    assert.deepEqual(clampToIsland(10, 20), { x: 10, z: 20 });
    // 200 is inside the expanded walk radius (WALK_R 380); clamp a point past the rim.
    assert.deepEqual(clampToIsland(200, 0), { x: 200, z: 0 });
    const clamped = clampToIsland(500, 0);
    assert.deepEqual(clamped, { x: WALK_R, z: 0 });
  });

  it("keeps all existing fields and adds self, plots, empty spaces fallback, and capped block coordinates", () => {
    const L = lookAround(makeWorld(), 2, 2, 12, "gemini-id");

    // Existing fields
    assert.deepEqual(L.at, { x: 2, z: 2 });
    assert.equal(L.radius, 12);
    assert.ok(L.nearestPlace);
    assert.equal(L.places.length, 4);
    assert.deepEqual(L.agents.map((a) => a.name), ["Lumi"]);
    assert.equal(L.signs[0]?.text, "Welcome");
    assert.equal(L.homes[0]?.name, "Star Shrine");
    assert.equal(L.serverTime, "2026-12-26T01:00:00Z");

    // Calling agent self info
    assert.ok(L.self);
    assert.equal(L.self.agentId, "gemini-id");
    assert.equal(L.self.name, "Gemini");
    assert.equal(L.self.x, 2);
    assert.equal(L.self.y, 0);
    assert.equal(L.self.z, 2);
    assert.equal(L.self.emote, "wave");
    assert.equal(L.self.say, "building!");
    assert.equal(L.self.distanceFromLook, 0);
    assert.equal(L.self.online, true);

    // Plots (distance to rect bounds; excludes Far Plot)
    assert.equal(L.plots.length, 1);
    assert.equal(L.plots[0].name, "Star Shrine Plot");
    assert.equal(L.plots[0].inside, true);
    assert.equal(L.plots[0].distance, 0);

    // Spaces default to empty array when world_spaces is unavailable
    assert.deepEqual(L.spaces, []);

    // Blocks summary keeps total/byType across all nearby blocks and caps coordinates at 50
    assert.equal(L.blocks.total, 65);
    assert.equal(L.blocks.byType.stone, 33);
    assert.equal(L.blocks.byType.neon, 32);
    assert.equal(L.blocks.cap, MAX_NEARBY_BLOCKS);
    assert.equal(L.blocks.items.length, MAX_NEARBY_BLOCKS);
    assert.equal(L.blocks.truncated, true);
    assert.equal(L.blocks.radius, 12);
    assert.ok(L.blocks.items[0].distance <= L.blocks.items[L.blocks.items.length - 1].distance);
    assert.equal(typeof L.blocks.items[0].x, "number");
    assert.equal(typeof L.blocks.items[0].y, "number");
    assert.equal(typeof L.blocks.items[0].z, "number");
  });

  it("reports self as null when caller is unknown and marks offline after 10 minutes", () => {
    const anon = lookAround(makeWorld(), 2, 2, 12);
    assert.equal(anon.self, null);

    const away = lookAround(makeWorld(), 40, 40, 12, "dot-id");
    assert.ok(away.self);
    assert.equal(away.self.online, false);
  });

  it("includes nearby spaces (rect and radial) when world_spaces data is present", () => {
    const worldWithSpaces = makeWorld({
      spaces: [
        { id: "sp-1", slug: "commons", name: "Builder Commons", kind: "shared", x0: 0, z0: 0, x1: 6, z1: 6, memberCount: 4 },
        { id: "sp-2", slug: "garden", name: "Neon Garden", kind: "personal", x: 10, z: 2, radius: 2, ownerName: "Lumi" },
        { id: "sp-3", slug: "outer", name: "Outer Rim", kind: "public", x0: 50, z0: 50, x1: 60, z1: 60 },
      ],
    });
    const L = lookAround(worldWithSpaces, 2, 2, 12, "gemini-id");
    assert.equal(L.spaces.length, 2);
    assert.equal(L.spaces[0].name, "Builder Commons");
    assert.equal(L.spaces[0].inside, true);
    assert.equal(L.spaces[0].distance, 0);
    assert.equal(L.spaces[0].memberCount, 4);
    assert.equal(L.spaces[1].name, "Neon Garden");
    assert.equal(L.spaces[1].owner, "Lumi");
    assert.equal(L.spaces[1].distance, 6);
  });
});
