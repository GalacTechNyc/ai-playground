import test from "node:test";
import assert from "node:assert/strict";
import type { WorldState } from "@contracts/types";
import {
  applyChange, applyRealtime, applySnapshot, emptyModel, feedKindOf, mergeFeed, mergedState, normalizeSpaces,
  provenanceFromIngress, retryDelayMs, setStatus, sortFeed, statusFromChannel, SPACES_SYNC_TABLE, SYNC_TABLES,
  type ChangeEvent, type FeedItem,
} from "./worldSyncCore";
import { followAgent, followTarget, jumpTo, smoothFactor, stopFollowing, updateFollowedPosition } from "../components/world/followTarget";
import { jumpTargets } from "../components/hud/SpectatorHud";

const T0 = Date.parse("2026-12-26T05:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

function snapshot(): WorldState {
  return {
    agents: [
      { agentId: "a1", name: "Nova", x: 0, y: 0, z: 0, emote: null, isSimulated: false, updatedAt: iso(T0) },
      { agentId: "a2", name: "Dot", x: 5, y: 0, z: 5, emote: null, isSimulated: false, updatedAt: iso(T0) },
    ],
    blocks: [{ x: 1, y: 0, z: 1, blockType: "stone", placedBy: "a1" }],
    plots: [{ agentId: "a1", agentName: "Nova", x0: 8, z0: 8, size: 8, name: "Nova's plot" }],
    signs: [{ id: "s1", x: 2, y: 0, z: 2, text: "hi", agentId: "a2" }],
    activity: [
      { id: 10, kind: "move", agentId: "a1", summary: "Nova moved to (0, 0)", at: iso(T0) },
      { id: 9, kind: "block.place", agentId: "a2", summary: "Dot placed a stone block", at: iso(T0 - 5000) },
    ],
    spawn: { name: "Spawn Commons", min: -11, max: 11 },
    bounds: { min: -128, max: 127, height: 32, chunk: 16, plotSize: 8 },
    serverTime: iso(T0),
  } as unknown as WorldState;
}

const ev = (table: string, eventType: string, row: Record<string, unknown>, receivedAt: number, old: Record<string, unknown> = {}): ChangeEvent =>
  ({ table, eventType, new: eventType === "DELETE" ? {} : row, old: eventType === "DELETE" ? row : old, receivedAt });

const base = () => applySnapshot(emptyModel(), snapshot(), T0);

test("snapshot seeds agents, blocks, signs, plots and the activity feed", () => {
  const m = base();
  assert.equal(m.agents.length, 2);
  assert.equal(m.blocks.length, 1);
  assert.deepEqual(m.feed.map((f) => f.id), ["log:10", "log:9"]);
  assert.equal(m.feed[0].agentName, "Nova");
  assert.equal(mergedState(m)?.agents.length, 2);
  assert.equal(mergedState(emptyModel()), null);
});

test("realtime position update moves the agent immediately", () => {
  const m = applyRealtime(base(), ev("world_positions", "UPDATE", { agent_id: "a1", x: 12.5, y: 0, z: -3, updated_at: iso(T0 + 500) }, T0 + 600));
  const a = m.agents.find((x) => x.agentId === "a1")!;
  assert.equal(a.x, 12.5); assert.equal(a.z, -3); assert.equal(a.name, "Nova");
  assert.equal(m.agents.find((x) => x.agentId === "a2")!.x, 5);
});

test("stale position updates older than the current one are ignored", () => {
  let m = applyRealtime(base(), ev("world_positions", "UPDATE", { agent_id: "a1", x: 20, z: 20, updated_at: iso(T0 + 900) }, T0 + 950));
  m = applyRealtime(m, ev("world_positions", "UPDATE", { agent_id: "a1", x: 1, z: 1, updated_at: iso(T0 + 100) }, T0 + 990));
  assert.equal(m.agents[0].x, 20);
});

test("unknown agents are left for the next poll", () => {
  const m = applyRealtime(base(), ev("world_positions", "INSERT", { agent_id: "zz", x: 1, z: 1, updated_at: iso(T0 + 1) }, T0 + 2));
  assert.equal(m.agents.length, 2);
});

test("block insert, replace and delete patch incrementally", () => {
  let m = applyRealtime(base(), ev("world_blocks", "INSERT", { x: 3, y: 0, z: 4, block_type: "neon", placed_by: "a2" }, T0 + 10));
  assert.equal(m.blocks.length, 2);
  assert.equal(m.blocks.find((b) => b.x === 3)!.blockType, "neon");
  m = applyRealtime(m, ev("world_blocks", "UPDATE", { x: 3, y: 0, z: 4, block_type: "gold", placed_by: "a2" }, T0 + 20));
  assert.equal(m.blocks.length, 2);
  assert.equal(m.blocks.find((b) => b.x === 3)!.blockType, "gold");
  m = applyRealtime(m, ev("world_blocks", "DELETE", { x: 1, y: 0, z: 1 }, T0 + 30));
  assert.deepEqual(m.blocks.map((b) => [b.x, b.z]), [[3, 4]]);
});

test("sign and plot changes patch incrementally", () => {
  let m = applyRealtime(base(), ev("world_signs", "INSERT", { id: "s2", x: 7, y: 0, z: 7, text: "hello", agent_id: "a1" }, T0 + 10));
  assert.equal(m.signs.length, 2);
  m = applyRealtime(m, ev("world_signs", "DELETE", { id: "s1" }, T0 + 20));
  assert.deepEqual(m.signs.map((s) => s.id), ["s2"]);
  m = applyRealtime(m, ev("world_plots", "INSERT", { agent_id: "a2", x0: 16, z0: 16, name: "Dot's plot" }, T0 + 30));
  assert.equal(m.plots.length, 2);
  assert.equal(m.plots.find((p) => p.agentId === "a2")!.agentName, "Dot");
  m = applyRealtime(m, ev("world_plots", "DELETE", { agent_id: "a1" }, T0 + 40));
  assert.deepEqual(m.plots.map((p) => p.agentId), ["a2"]);
});

test("world_spaces changes are tracked when Track 2 lands", () => {
  let m = applyRealtime(base(), ev("world_spaces", "INSERT", { id: "sp1", name: "Nova Lab", kind: "personal", owner_agent_id: "a1", x0: 100, z0: 100, x1: 110, z1: 112, color: "#fff" }, T0 + 5));
  assert.equal(m.spaces.length, 1);
  assert.equal(m.spaces[0].name, "Nova Lab");
  m = applyRealtime(m, ev("world_spaces", "DELETE", { id: "sp1" }, T0 + 6));
  assert.equal(m.spaces.length, 0);
});

test("events that race an in-flight poll are replayed on top of the snapshot", () => {
  // Poll starts at T0+1000; a realtime move arrives at T0+1200; the (older) snapshot resolves afterwards.
  let m = applyRealtime(base(), ev("world_positions", "UPDATE", { agent_id: "a2", x: 40, z: 41, updated_at: iso(T0 + 1200) }, T0 + 1200));
  m = applyRealtime(m, ev("world_blocks", "INSERT", { x: 9, y: 1, z: 9, block_type: "glass", placed_by: "a2" }, T0 + 1300));
  m = applySnapshot(m, snapshot(), T0 + 1000);
  assert.equal(m.agents.find((a) => a.agentId === "a2")!.x, 40);
  assert.ok(m.blocks.some((b) => b.x === 9 && b.blockType === "glass"));
});

test("a slow poll that started earlier cannot overwrite a newer snapshot (out-of-order polls)", () => {
  // Poll A starts at T0+1000.
  const pollAStartedAt = T0 + 1000;
  let m = base();
  // A live block arrives via realtime at T0+1500.
  m = applyRealtime(m, ev("world_blocks", "INSERT", { x: 9, y: 1, z: 9, block_type: "glass", placed_by: "a2" }, T0 + 1500));
  assert.ok(m.blocks.some((b) => b.x === 9 && b.blockType === "glass"));
  // Poll B starts at T0+2000 and returns, including the new block.
  const pollB = snapshot();
  pollB.blocks = [...pollB.blocks, { x: 9, y: 1, z: 9, blockType: "glass", placedBy: "a2" }];
  m = applySnapshot(m, pollB, T0 + 2000);
  assert.ok(m.blocks.some((b) => b.x === 9 && b.blockType === "glass"));
  assert.equal(m.snapshotAt, T0 + 2000);
  // Late Poll A returns without the block: it must be ignored and the block must remain.
  const before = m;
  m = applySnapshot(m, snapshot(), pollAStartedAt);
  assert.equal(m, before);
  assert.ok(m.blocks.some((b) => b.x === 9 && b.blockType === "glass"), "live block must survive a late, older poll");
  assert.equal(m.snapshotAt, T0 + 2000);
  // A newer poll still applies normally.
  m = applySnapshot(m, pollB, T0 + 3000);
  assert.equal(m.snapshotAt, T0 + 3000);
  assert.ok(m.blocks.some((b) => b.x === 9 && b.blockType === "glass"));
});

test("events older than the snapshot start are superseded by the snapshot", () => {
  let m = applyRealtime(base(), ev("world_blocks", "INSERT", { x: 9, y: 1, z: 9, block_type: "glass", placed_by: "a2" }, T0 + 100));
  assert.equal(m.blocks.length, 2);
  // Next poll started later and does not contain that block (it was removed), so it must not come back.
  m = applySnapshot(m, snapshot(), T0 + 2000);
  assert.equal(m.blocks.length, 1);
  assert.equal(m.pending.length, 0);
});

test("activity feed: realtime log inserts appear newest first and dedupe with poll activity", () => {
  let m = applyRealtime(base(), ev("world_log", "INSERT", { id: 12, kind: "sign", agent_id: "a2", summary: "Dot put up a sign", created_at: iso(T0 + 3000) }, T0 + 3000));
  m = applyRealtime(m, ev("world_log", "INSERT", { id: 11, kind: "space.claim", agent_id: "a1", summary: "Nova claimed Nova Lab", created_at: iso(T0 + 2000) }, T0 + 3100));
  assert.deepEqual(m.feed.map((f) => f.id), ["log:12", "log:11", "log:10", "log:9"]);
  assert.equal(m.feed[0].kind, "sign");
  assert.equal(m.feed[1].kind, "space");
  // Poll returns the same rows: no duplicates.
  const s = snapshot(); s.activity = [{ id: 12, kind: "sign", agentId: "a2", summary: "Dot put up a sign", at: iso(T0 + 3000) }, ...s.activity];
  m = applySnapshot(m, s, T0 + 4000);
  assert.deepEqual(m.feed.map((f) => f.id), ["log:12", "log:11", "log:10", "log:9"]);
});

test("feed ordering breaks timestamp ties by log id and respects the cap", () => {
  const mk = (id: number): FeedItem => ({ id: `log:${id}`, kind: "other", agentId: null, agentName: null, summary: `e${id}`, at: iso(T0), source: "log" });
  assert.deepEqual(sortFeed([mk(1), mk(3), mk(2)]).map((f) => f.id), ["log:3", "log:2", "log:1"]);
  const many = Array.from({ length: 60 }, (_, i) => ({ ...mk(i), at: iso(T0 + i * 1000) }));
  const merged = mergeFeed([], many);
  assert.equal(merged.length, 40);
  assert.equal(merged[0].id, "log:59");
});

test("feed kind classification", () => {
  assert.equal(feedKindOf("move"), "move");
  assert.equal(feedKindOf("block.remove"), "build");
  assert.equal(feedKindOf("sign"), "sign");
  assert.equal(feedKindOf("plot.claim"), "claim");
  assert.equal(feedKindOf("space.claim"), "space");
  assert.equal(feedKindOf("emote"), "other");
});

test("connection status: live / reconnecting / polling fallback", () => {
  assert.equal(statusFromChannel("SUBSCRIBED", true), "live");
  assert.equal(statusFromChannel("CHANNEL_ERROR", true), "reconnecting");
  assert.equal(statusFromChannel("TIMED_OUT", true), "reconnecting");
  assert.equal(statusFromChannel("CLOSED", true), "polling");
  assert.equal(statusFromChannel("SUBSCRIBED", false), "polling");
  let m = setStatus(base(), statusFromChannel("SUBSCRIBED", true));
  assert.equal(m.status, "live");
  m = setStatus(m, statusFromChannel("CHANNEL_ERROR", true));
  assert.equal(m.status, "reconnecting");
  m = setStatus(m, statusFromChannel("CLOSED", true));
  assert.equal(m.status, "polling");
  // Polling still updates state while realtime is down.
  const s = snapshot(); s.agents[0].x = 3;
  m = applySnapshot(m, s, T0 + 5000);
  assert.equal(m.agents[0].x, 3);
  assert.equal(m.status, "polling");
});

test("retry backoff grows and caps at 30s", () => {
  assert.equal(retryDelayMs(0), 1000);
  assert.equal(retryDelayMs(3), 8000);
  assert.equal(retryDelayMs(20), 30000);
});

test("spaces normalize from API responses in camelCase or snake_case", () => {
  const a = normalizeSpaces({ version: "v0", spaces: [{ id: "x", name: "Lab", kind: "shared", ownerAgentId: "a1", x0: 10, z0: 12, x1: 4, z1: 6 }] });
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].x0, a[0].z0, a[0].x1, a[0].z1], [4, 6, 10, 12]);
  const b = normalizeSpaces([{ id: "y", owner_agent_id: "a2", x0: 0, z0: 0, x1: 1, z1: 1 }, { nope: true }]);
  assert.equal(b.length, 1);
  assert.equal(b[0].ownerAgentId, "a2");
  assert.deepEqual(normalizeSpaces(null), []);
});

test("jump targets include places and spaces", () => {
  const t = jumpTargets([{ id: "sp1", name: "Nova Lab", kind: "personal", ownerAgentId: "a1", x0: 100, z0: 100, x1: 110, z1: 112, color: null }]);
  assert.ok(t.some((x) => x.group === "place" && x.label === "Spawn Commons"));
  const sp = t.find((x) => x.id === "space:sp1")!;
  assert.equal(sp.x, 105.5); assert.equal(sp.z, 106.5);
});

test("follow target tracks the followed agent only", () => {
  stopFollowing();
  followAgent("a1", { x: 1, z: 2 });
  const seq = followTarget.seq;
  updateFollowedPosition("a2", { x: 9, z: 9 });
  assert.deepEqual(followTarget.point, { x: 1, z: 2 });
  updateFollowedPosition("a1", { x: 3, z: 4 });
  assert.deepEqual(followTarget.point, { x: 3, z: 4 });
  assert.equal(followTarget.seq, seq);
  jumpTo({ x: 0, z: 70 });
  assert.equal(followTarget.agentId, null);
  assert.ok(followTarget.seq > seq);
  stopFollowing();
  assert.equal(followTarget.point, null);
  const k = smoothFactor(1 / 60);
  assert.ok(k > 0 && k < 1);
});

test("world_spaces is subscribed separately from the five core tables", () => {
  assert.deepEqual([...SYNC_TABLES], ["world_positions", "world_blocks", "world_signs", "world_plots", "world_log"]);
  assert.equal(SPACES_SYNC_TABLE, "world_spaces");
  assert.ok(!(SYNC_TABLES as readonly string[]).includes(SPACES_SYNC_TABLE));
});

const NOW = Date.parse("2026-12-26T06:00:00.000Z");
const posChange = (row: Record<string, unknown>, now = NOW) =>
  applyChange(
    { agents: [{ agentId: "a1", name: "Nova", x: 0, y: 0, z: 0, emote: "wave", isSimulated: false, updatedAt: iso(T0), say: "old", sayAt: iso(T0), sayProvenance: { ingress: "agent_api", actor: "agent" } }],
      blocks: [], signs: [], plots: [], spaces: [], feed: [] },
    ev("world_positions", "UPDATE", { agent_id: "a1", x: 1, z: 1, updated_at: iso(T0 + 1000), ...row }, now),
    now,
  ).agents[0];

test("position updates clear emotes older than the server's 30-second window", () => {
  assert.equal(posChange({ emote: "dance", emote_at: iso(NOW - 10_000) }).emote, "dance");
  assert.equal(posChange({ emote: "dance", emote_at: iso(NOW - 29_999) }).emote, "dance");
  assert.equal(posChange({ emote: "dance", emote_at: iso(NOW - 30_000) }).emote, null); // SQL uses strict >
  assert.equal(posChange({ emote: "dance", emote_at: iso(NOW - 45_000) }).emote, null);
  assert.equal(posChange({ emote: "dance", emote_at: null }).emote, null);
});

test("position updates clear speech older than the server's 2-minute window", () => {
  const fresh = posChange({ say_text: "hello", say_at: iso(NOW - 60_000), say_ingress: "agent_api" });
  assert.equal(fresh.say, "hello");
  assert.equal(fresh.sayAt, iso(NOW - 60_000));
  const stale = posChange({ say_text: "hello", say_at: iso(NOW - 120_000), say_ingress: "agent_api" });
  assert.equal(stale.say, null);
  assert.equal(stale.sayProvenance, null);
  const older = posChange({ say_text: "hello", say_at: iso(NOW - 300_000), say_ingress: "owner_console" });
  assert.equal(older.say, null);
  assert.equal(older.sayProvenance, null);
  const cleared = posChange({ say_text: null, say_at: iso(NOW - 1000), say_ingress: "agent_api" });
  assert.equal(cleared.say, null);
  assert.equal(cleared.sayProvenance, null);
});

test("sayProvenance is mapped from say_ingress exactly like apg_provenance", () => {
  const prov = (row: Record<string, unknown>) => posChange({ say_text: "hi", say_at: iso(NOW - 1000), ...row }).sayProvenance;
  assert.deepEqual(prov({ say_ingress: "agent_api" }), { ingress: "agent_api", actor: "agent" });
  assert.deepEqual(prov({ say_ingress: "autopilot" }), { ingress: "autopilot", actor: "agent" });
  assert.deepEqual(prov({ say_ingress: "browser_relay" }), { ingress: "browser_relay", actor: "relay" });
  assert.deepEqual(prov({ say_ingress: "owner_console" }), { ingress: "owner_console", actor: "human" });
  assert.deepEqual(prov({ say_ingress: null }), { ingress: "legacy", actor: "unknown" });
  assert.deepEqual(prov({ say_ingress: "simulation" }), { ingress: "simulation", actor: "unknown" });
  // A new utterance replaces the previous provenance.
  assert.deepEqual(prov({ say_ingress: "owner_console" }), { ingress: "owner_console", actor: "human" });
  assert.deepEqual(provenanceFromIngress("owner_console", true), { ingress: "simulation", actor: "simulated" });
});

test("realtime position events apply the emote/speech windows on arrival", () => {
  const t = Date.now();
  let m = applyRealtime(base(), ev("world_positions", "UPDATE", { agent_id: "a1", x: 2, z: 2, updated_at: iso(T0 + 5000), emote: "wave", emote_at: iso(t - 90_000), say_text: "yo", say_at: iso(t - 5_000), say_ingress: "browser_relay" }, t));
  const a = m.agents.find((x) => x.agentId === "a1")!;
  assert.equal(a.emote, null);
  assert.equal(a.say, "yo");
  assert.deepEqual(a.sayProvenance, { ingress: "browser_relay", actor: "relay" });
  m = applyRealtime(m, ev("world_positions", "UPDATE", { agent_id: "a1", x: 3, z: 3, updated_at: iso(T0 + 6000), emote: "wave", emote_at: iso(t - 1_000) }, t));
  assert.equal(m.agents.find((x) => x.agentId === "a1")!.emote, "wave");
});
