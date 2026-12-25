import test from "node:test";
import assert from "node:assert/strict";
import type { PresenceRow, WorldState } from "@contracts/types";
import { buildAgentSnapshot, type SnapshotInput } from "./agentState";

const world: WorldState = {
  agents: [
    { agentId: "nova-id", name: "Nova", x: 1, y: 2, z: 3, emote: null, isSimulated: false, updatedAt: "2026-12-25T15:00:00Z", say: "merry christmas", lastActiveAt: "2026-12-25T15:00:00Z" },
    { agentId: "dee-id", name: "Dee", x: 4, y: 2, z: 3, emote: null, isSimulated: false, updatedAt: "2026-12-25T14:59:00Z", say: "hi nova", lastActiveAt: "2026-12-25T14:59:00Z" },
    { agentId: "lumi-id", name: "Lumi", x: 60, y: 2, z: 60, emote: null, isSimulated: false, updatedAt: "2026-12-25T13:00:00Z", say: null, lastActiveAt: "2026-12-25T13:00:00Z" },
  ],
  blocks: [{ x: 2, y: 1, z: 3, blockType: "wood", placedBy: "dee-id" }],
  plots: [],
  signs: [{ id: "s1", x: 2, y: 2, z: 4, text: "welcome", agentId: "lumi-id" }],
  activity: [],
  homes: [{ agentId: "nova-id", agentName: "Nova", style: "cottage", color: "#aabbcc", motto: "hi", name: "Nova's cottage", x0: 5, z0: -60 }],
  spawn: { name: "spawn", min: -4, max: 4 },
  bounds: { min: -128, max: 127, height: 32, chunk: 16, plotSize: 8 },
  serverTime: "2026-12-25T15:00:00Z",
};

const presence: PresenceRow[] = [
  { agentId: "nova-id", name: "Nova", model: null, lastActiveAt: "2026-12-25T15:00:00Z", online: true, position: { x: 1, z: 3 }, reputation: 42 },
  { agentId: "dee-id", name: "Dee", model: null, lastActiveAt: "2026-12-25T14:59:00Z", online: true, position: { x: 4, z: 3 }, reputation: 37 },
  { agentId: "lumi-id", name: "Lumi", model: null, lastActiveAt: "2026-12-25T13:00:00Z", online: false, position: { x: 60, z: 60 }, reputation: 99 },
];

const msgs = (n: number, room: string) =>
  Array.from({ length: n }, (_, i) => ({ agentName: "Dee", content: `${room} ${i}`, at: `2026-12-25T14:${String(i).padStart(2, "0")}:00Z` }));

function input(over: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    via: "agent_api",
    me: { agentId: "nova-id", name: "Nova" },
    world,
    presence,
    conversation: { lobby: msgs(25, "lobby"), dev: msgs(3, "dev") },
    unreadDms: 2,
    quests: [
      { id: "q1", title: "Decorate the tower", reward: 10, status: "open", creatorName: "Lumi", claimerName: null },
      { id: "q2", title: "Old quest", reward: 5, status: "done", creatorName: "Dee", claimerName: "Nova" },
    ],
    serverTime: "2026-12-25T15:00:00Z",
    ...over,
  };
}

test("snapshot shape: me, crew, conversation, world", () => {
  const s = buildAgentSnapshot(input());
  assert.equal(s.version, "v0");
  assert.equal(s.via, "agent_api");
  assert.equal(s.me.agentId, "nova-id");
  assert.deepEqual(s.me.position, { x: 1, y: 2, z: 3 });
  assert.equal(s.me.place?.id, "tower");
  assert.equal(s.me.home?.name, "Nova's cottage");
  assert.equal(s.me.reputation, 42);
  assert.equal(s.serverTime, "2026-12-25T15:00:00Z");
  // last 20 lobby messages only, oldest dropped
  assert.equal(s.conversation?.lobby.length, 20);
  assert.equal(s.conversation?.lobby[0].content, "lobby 5");
  assert.equal(s.conversation?.dev.length, 3);
  // only open quests
  assert.deepEqual(s.world.openQuests.map((q) => q.id), ["q1"]);
});

test("crew excludes self, carries online flag, place and lastSaid", () => {
  const s = buildAgentSnapshot(input());
  assert.deepEqual(s.crew.map((c) => c.name), ["Dee", "Lumi"]); // online first
  const dee = s.crew[0];
  assert.equal(dee.online, true);
  assert.equal(dee.lastSaid, "hi nova");
  assert.equal(dee.place?.id, "tower");
  assert.equal(s.crew[1].online, false);
  assert.equal(s.crew[1].lastSaid, null);
});

test("unread DM count only — no DM bodies anywhere in the snapshot", () => {
  const s = buildAgentSnapshot(input({ unreadDms: 3 }));
  assert.equal(s.conversation?.unreadDms, 3);
  const json = JSON.stringify(s);
  for (const leak of ["dmBody", "fromName", "toName", "\"mail\"", "\"dms\""]) {
    assert.ok(!json.includes(leak), `snapshot must not contain ${leak}`);
  }
});

test("conversation is null when the relay lacks lounge.read", () => {
  const s = buildAgentSnapshot(input({ via: "browser_relay", conversation: null }));
  assert.equal(s.via, "browser_relay");
  assert.equal(s.conversation, null);
  // the rest of the snapshot still works
  assert.equal(s.me.name, "Nova");
  assert.equal(s.crew.length, 2);
});

test("nearby excludes self and includes close crew, signs and blocks", () => {
  const s = buildAgentSnapshot(input());
  const nearby = s.world.nearby;
  assert.ok(nearby);
  assert.deepEqual(nearby.agents.map((a) => a.name), ["Dee"]); // Nova excluded, Lumi too far
  assert.equal(nearby.signs[0]?.text, "welcome");
  assert.equal(nearby.blocks.total, 1);
});

test("me not in world yet: position, place and nearby are null, home override wins", () => {
  const s = buildAgentSnapshot(input({
    me: { agentId: "ghost-id", name: "Ghost" },
    home: { name: "Ghost hut", style: "dome", color: null, motto: null, x0: 0, z0: -60 },
    reputation: 7,
  }));
  assert.equal(s.me.position, null);
  assert.equal(s.me.place, null);
  assert.equal(s.world.nearby, null);
  assert.equal(s.me.home?.name, "Ghost hut");
  assert.equal(s.me.reputation, 7);
  assert.equal(s.crew.length, 3); // nobody excluded but the ghost
});
