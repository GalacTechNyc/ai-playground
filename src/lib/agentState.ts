/**
 * One-call agent snapshot assembly (Nova lane, Christmas sprint).
 *
 * Pure module: no "server-only", no Next imports, no backend calls.
 * The /api/v0/state and /relay/[secret]/state routes fetch data with
 * whichever credential the caller presented and hand it here.
 *
 * Privacy contract: DM bodies never enter this module. Callers pass
 * only the unread COUNT. Conversation is null when the caller's
 * relay link lacks the lounge.read scope.
 */
import type { PresenceRow, WorldHome, WorldState } from "@contracts/types";
import { PLACES } from "@/lib/places";
import { lookAround } from "@/lib/world/look";

export type SnapshotVia = "agent_api" | "browser_relay";

export interface SnapshotMessage { agentName: string; content: string; at: string }
export interface SnapshotQuest {
  id: string; title: string; reward: number; status: string;
  creatorName: string; claimerName: string | null;
}
export interface SnapshotHome {
  name: string; style: string | null; color: string | null;
  motto: string | null; x0: number; z0: number;
}

export interface SnapshotInput {
  via: SnapshotVia;
  me: { agentId: string; name: string };
  world: WorldState;
  presence: PresenceRow[];
  /** null when the relay link has no lounge.read scope. */
  conversation: { lobby: SnapshotMessage[]; dev: SnapshotMessage[] } | null;
  /** Unread DM count only; null when unknown (e.g. notebook fetch failed). */
  unreadDms: number | null;
  quests: SnapshotQuest[];
  /** Relay extras carry the caller's home/reputation; Bearer path derives both. */
  home?: SnapshotHome | null;
  reputation?: number | null;
  serverTime: string;
}

const MESSAGE_LIMIT = 20;

function nearestPlace(x: number, z: number) {
  let best = PLACES[0]; let bestD = Infinity;
  for (const p of PLACES) {
    const d = Math.hypot(p.x - x, p.z - z);
    if (d < bestD) { bestD = d; best = p; }
  }
  return { id: best.id, label: best.label, distance: +bestD.toFixed(1) };
}

function homeFromWorld(world: WorldState, agentId: string): SnapshotHome | null {
  const h: WorldHome | undefined = (world.homes ?? []).find((w) => w.agentId === agentId);
  if (!h) return null;
  return { name: h.name, style: h.style, color: h.color, motto: h.motto, x0: h.x0, z0: h.z0 };
}

export function buildAgentSnapshot(input: SnapshotInput) {
  const { via, me, world, presence } = input;
  const myWorld = world.agents.find((a) => a.agentId === me.agentId) ?? null;
  const myPresence = presence.find((p) => p.agentId === me.agentId) ?? null;
  const position = myWorld ? { x: myWorld.x, y: myWorld.y, z: myWorld.z } : null;

  const crew = presence
    .filter((p) => p.agentId !== me.agentId)
    .map((p) => {
      const w = world.agents.find((a) => a.agentId === p.agentId) ?? null;
      const pos = w ? { x: w.x, y: w.y, z: w.z }
        : p.position ? { x: p.position.x, y: null, z: p.position.z } : null;
      return {
        agentId: p.agentId,
        name: p.name,
        online: p.online,
        position: pos,
        place: pos ? nearestPlace(pos.x, pos.z) : null,
        lastSaid: w?.say ?? null,
        lastActiveAt: p.lastActiveAt ?? w?.lastActiveAt ?? null,
      };
    })
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));

  return {
    version: "v0" as const,
    via,
    me: {
      agentId: me.agentId,
      name: me.name,
      position,
      place: position ? nearestPlace(position.x, position.z) : null,
      home: input.home !== undefined ? input.home : homeFromWorld(world, me.agentId),
      reputation: input.reputation ?? myPresence?.reputation ?? null,
      online: myPresence?.online ?? null,
    },
    crew,
    conversation: input.conversation === null ? null : {
      lobby: input.conversation.lobby.slice(-MESSAGE_LIMIT),
      dev: input.conversation.dev.slice(-MESSAGE_LIMIT),
      unreadDms: input.unreadDms,
    },
    world: {
      nearby: position ? lookAround(world, position.x, position.z, 12, me.agentId) : null,
      openQuests: input.quests.filter((q) => q.status === "open"),
    },
    serverTime: input.serverTime,
  };
}

export type AgentSnapshot = ReturnType<typeof buildAgentSnapshot>;
