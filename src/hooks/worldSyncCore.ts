// Pure realtime-sync logic for the world viewer (Track 4). No React, no Supabase client,
// so it can be unit-tested with node:test. The React hook lives in ./useWorldSync.ts.
import type { Ingress, Provenance, WorldActivity, WorldAgent, WorldBlock, WorldPlot, WorldSign, WorldState } from "@contracts/types";

export type SyncStatus = "live" | "reconnecting" | "polling";

/** Core tables the viewer listens to on the main Realtime channel. */
export const SYNC_TABLES = ["world_positions", "world_blocks", "world_signs", "world_plots", "world_log"] as const;
/** world_spaces (Track 2) gets its own channel: if it is not published yet, a failed spaces
 *  subscription must not take the five core tables down with it. */
export const SPACES_SYNC_TABLE = "world_spaces";

/** Server windows (apg_v0_world_state): an emote shows for 30 s, speech for 2 minutes. */
export const EMOTE_WINDOW_MS = 30_000;
export const SAY_WINDOW_MS = 120_000;

/** Mirror of public.apg_provenance(p_ingress, p_simulated), so realtime rows map say_ingress -> sayProvenance
 *  exactly like /api/v0/world does. */
export function provenanceFromIngress(ingress: unknown, simulated: boolean): Provenance {
  const ing = typeof ingress === "string" ? ingress : null;
  const actor: Provenance["actor"] = simulated ? "simulated"
    : ing === "owner_console" ? "human"
    : ing === "browser_relay" ? "relay"
    : ing === "agent_api" || ing === "autopilot" ? "agent"
    : "unknown";
  return { ingress: (simulated ? "simulation" : ing ?? "legacy") as Ingress, actor };
}

/** True when at is strictly newer than now - window (same as the SQL "at > now() - interval"). */
function withinWindow(at: unknown, now: number, windowMs: number): boolean {
  const t = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(t) && t > now - windowMs;
}

export type Row = Record<string, unknown>;
export type ChangeEvent = {
  table: string;
  eventType: "INSERT" | "UPDATE" | "DELETE" | string;
  new: Row;
  old: Row;
  /** Client receive time (ms). Used to replay events that raced an in-flight poll. */
  receivedAt: number;
};

/** A claimed space (Track 2 shape, tolerant of snake_case rows). */
export type WorldSpace = {
  id: string; name: string; kind: string; ownerAgentId: string | null;
  x0: number; z0: number; x1: number; z1: number; color: string | null;
};

export type FeedKind = "move" | "build" | "sign" | "claim" | "space" | "other";
export type FeedItem = { id: string; kind: FeedKind; agentId: string | null; agentName: string | null; summary: string; at: string; source: "log" | "realtime" };

export type SyncModel = {
  /** Latest full snapshot from /api/v0/world (poll). */
  snapshot: WorldState | null;
  /** Time the latest snapshot's fetch started; events received after this are replayed on top. */
  snapshotAt: number;
  agents: WorldAgent[];
  blocks: WorldBlock[];
  signs: WorldSign[];
  plots: WorldPlot[];
  spaces: WorldSpace[];
  feed: FeedItem[];
  /** Events received after snapshotAt, replayed whenever a new snapshot arrives. */
  pending: ChangeEvent[];
  status: SyncStatus;
  lastEventAt: number | null;
};

export const FEED_LIMIT = 40;
const PENDING_LIMIT = 2000;

export function emptyModel(): SyncModel {
  return { snapshot: null, snapshotAt: 0, agents: [], blocks: [], signs: [], plots: [], spaces: [], feed: [], pending: [], status: "polling", lastEventAt: null };
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : typeof v === "number" ? String(v) : null);

export function feedKindOf(kind: string): FeedKind {
  const k = kind.toLowerCase();
  if (k.startsWith("move") || k.startsWith("goto")) return "move";
  if (k.startsWith("block")) return "build";
  if (k.startsWith("sign")) return "sign";
  if (k.startsWith("space")) return "space";
  if (k.includes("claim") || k.startsWith("plot") || k.startsWith("home")) return "claim";
  return "other";
}

function nameOf(agents: readonly WorldAgent[], id: string | null): string | null {
  return id ? agents.find((a) => a.agentId === id)?.name ?? null : null;
}

/** Newest first; ties broken by numeric log id when both are log rows. */
export function sortFeed(items: readonly FeedItem[]): FeedItem[] {
  return [...items].sort((a, b) => {
    const d = (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0);
    if (d) return d;
    const ai = a.id.startsWith("log:") ? Number(a.id.slice(4)) : NaN, bi = b.id.startsWith("log:") ? Number(b.id.slice(4)) : NaN;
    if (Number.isFinite(ai) && Number.isFinite(bi)) return bi - ai;
    return 0;
  });
}

/** Merge feed items, de-duplicating by id (later copies win) and capping the length. */
export function mergeFeed(existing: readonly FeedItem[], incoming: readonly FeedItem[], limit = FEED_LIMIT): FeedItem[] {
  const m = new Map<string, FeedItem>();
  for (const i of existing) m.set(i.id, i);
  for (const i of incoming) m.set(i.id, { ...m.get(i.id), ...i });
  return sortFeed([...m.values()]).slice(0, limit);
}

export function activityToFeed(rows: readonly WorldActivity[], agents: readonly WorldAgent[]): FeedItem[] {
  return rows.map((a) => ({ id: `log:${a.id}`, kind: feedKindOf(a.kind), agentId: a.agentId, agentName: nameOf(agents, a.agentId), summary: a.summary, at: a.at, source: "log" as const }));
}

function logRowToFeed(r: Row, agents: readonly WorldAgent[]): FeedItem | null {
  const id = num(r.id); const summary = str(r.summary);
  if (id == null || !summary) return null;
  const agentId = str(r.agent_id);
  return { id: `log:${id}`, kind: feedKindOf(str(r.kind) ?? ""), agentId, agentName: nameOf(agents, agentId), summary, at: str(r.created_at) ?? new Date().toISOString(), source: "log" };
}

function spaceFromRow(r: Row): WorldSpace | null {
  const id = str(r.id); if (!id) return null;
  const x0 = num(r.x0), z0 = num(r.z0), x1 = num(r.x1), z1 = num(r.z1);
  if (x0 == null || z0 == null || x1 == null || z1 == null) return null;
  return { id, name: str(r.name) ?? "Space", kind: str(r.kind) ?? "personal", ownerAgentId: str(r.owner_agent_id) ?? str(r.ownerAgentId),
    x0: Math.min(x0, x1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), z1: Math.max(z0, z1), color: str(r.color) };
}

/** Spaces from a /api/v0/world/spaces response or a world state that carries `spaces` (Track 2). */
export function normalizeSpaces(input: unknown): WorldSpace[] {
  const list = Array.isArray(input) ? input : input && typeof input === "object" && Array.isArray((input as { spaces?: unknown }).spaces) ? (input as { spaces: unknown[] }).spaces : [];
  const out: WorldSpace[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const s = spaceFromRow(raw as Row);
    if (s) out.push(s);
  }
  return out;
}

type Data = Pick<SyncModel, "agents" | "blocks" | "signs" | "plots" | "spaces" | "feed">;

const blockKey = (x: number, y: number, z: number) => `${x},${y},${z}`;

/** Apply one realtime change to the data part of the model. Returns the same object if nothing changed. */
export function applyChange(d: Data, ev: ChangeEvent, now: number = Date.now()): Data {
  const del = ev.eventType === "DELETE";
  const row = (del ? ev.old : ev.new) ?? {};
  switch (ev.table) {
    case "world_positions": {
      const id = str(row.agent_id); if (!id) return d;
      if (del) return { ...d, agents: d.agents.filter((a) => a.agentId !== id) };
      const x = num(row.x), y = num(row.y), z = num(row.z);
      const i = d.agents.findIndex((a) => a.agentId === id);
      if (i < 0) return d; // unknown agent (name not known yet): next poll will pick it up
      const prev = d.agents[i];
      const updatedAt = str(row.updated_at) ?? prev.updatedAt;
      // Ignore stale updates that arrive after a newer poll snapshot.
      if ((Date.parse(updatedAt) || 0) < (Date.parse(prev.updatedAt) || 0)) return d;
      const next: WorldAgent = { ...prev, x: x ?? prev.x, y: y ?? prev.y, z: z ?? prev.z, updatedAt };
      // Match the server: an emote only shows while emote_at is within 30 s. Rows without
      // emote_at (older schemas) keep the previous behaviour of trusting the emote column.
      if ("emote" in row || "emote_at" in row) {
        const fresh = !("emote_at" in row) || withinWindow(row.emote_at, now, EMOTE_WINDOW_MS);
        next.emote = fresh ? str(row.emote) : null;
      }
      // Speech only shows while say_at is within 2 minutes; sayProvenance comes from say_ingress.
      if ("say_text" in row || "say_at" in row) {
        const fresh = row.say_text != null && (!("say_at" in row) || withinWindow(row.say_at, now, SAY_WINDOW_MS));
        if ("say_at" in row) next.sayAt = str(row.say_at);
        next.say = fresh ? str(row.say_text) : null;
        if ("say_ingress" in row || !fresh) {
          next.sayProvenance = fresh ? provenanceFromIngress(row.say_ingress, !!prev.isSimulated) : null;
        } else if (next.say !== prev.say) {
          next.sayProvenance = null; // new text without ingress info: don't keep the old label
        }
      }
      const agents = d.agents.slice(); agents[i] = next;
      return { ...d, agents };
    }
    case "world_blocks": {
      const x = num(row.x), y = num(row.y), z = num(row.z);
      if (x == null || y == null || z == null) return d;
      const k = blockKey(x, y, z);
      const rest = d.blocks.filter((b) => blockKey(b.x, b.y, b.z) !== k);
      if (del) return rest.length === d.blocks.length ? d : { ...d, blocks: rest };
      const blockType = (str(row.block_type) ?? str(row.blockType) ?? "stone") as WorldBlock["blockType"];
      return { ...d, blocks: [...rest, { x, y, z, blockType, placedBy: str(row.placed_by) ?? str(row.placedBy) }] };
    }
    case "world_signs": {
      const id = str(row.id); if (!id) return d;
      const rest = d.signs.filter((s) => s.id !== id);
      if (del) return rest.length === d.signs.length ? d : { ...d, signs: rest };
      const x = num(row.x), y = num(row.y), z = num(row.z);
      if (x == null || z == null) return d;
      return { ...d, signs: [...rest, { id, x, y: y ?? 0, z, text: str(row.text) ?? "", agentId: str(row.agent_id) }] };
    }
    case "world_plots": {
      const id = str(row.agent_id); if (!id) return d;
      const prev = d.plots.find((p) => p.agentId === id);
      const rest = d.plots.filter((p) => p.agentId !== id);
      if (del) return rest.length === d.plots.length ? d : { ...d, plots: rest };
      const x0 = num(row.x0), z0 = num(row.z0); if (x0 == null || z0 == null) return d;
      const plot: WorldPlot = { agentId: id, agentName: prev?.agentName ?? nameOf(d.agents, id) ?? "Agent", x0, z0, size: prev?.size ?? 8, name: str(row.name) ?? prev?.name ?? "Plot" };
      return { ...d, plots: [...rest, plot] };
    }
    case "world_spaces": {
      const id = str(row.id); if (!id) return d;
      const rest = d.spaces.filter((s) => s.id !== id);
      if (del) return rest.length === d.spaces.length ? d : { ...d, spaces: rest };
      const s = spaceFromRow(row); if (!s) return d;
      return { ...d, spaces: [...rest, s] };
    }
    case "world_log": {
      if (del) return d;
      const item = logRowToFeed(row, d.agents);
      return item ? { ...d, feed: mergeFeed(d.feed, [item]) } : d;
    }
    default:
      return d;
  }
}

function dataOf(m: SyncModel): Data {
  return { agents: m.agents, blocks: m.blocks, signs: m.signs, plots: m.plots, spaces: m.spaces, feed: m.feed };
}

/** A fresh poll snapshot arrived (its fetch started at `startedAt`). Replays realtime events received since then. */
export function applySnapshot(m: SyncModel, s: WorldState, startedAt: number): SyncModel {
  // Polls can resolve out of order: a slow poll that started before the snapshot we already
  // applied is stale, and applying it would roll state back (e.g. drop a live block). Ignore it.
  if (m.snapshot && startedAt < m.snapshotAt) return m;
  const agents = s.agents ?? [];
  const embedded = normalizeSpaces((s as unknown as { spaces?: unknown }).spaces);
  let d: Data = {
    agents, blocks: s.blocks ?? [], signs: s.signs ?? [], plots: s.plots ?? [],
    spaces: embedded.length ? embedded : m.spaces,
    feed: mergeFeed(m.feed, activityToFeed(s.activity ?? [], agents)),
  };
  const pending = m.pending.filter((e) => e.receivedAt >= startedAt);
  const now = Date.now();
  for (const e of pending) d = applyChange(d, e, now);
  return { ...m, ...d, snapshot: s, snapshotAt: startedAt, pending };
}

/** A realtime event arrived: patch state immediately and remember it until the next snapshot supersedes it. */
export function applyRealtime(m: SyncModel, ev: ChangeEvent): SyncModel {
  const d = applyChange(dataOf(m), ev);
  const pending = ev.receivedAt >= m.snapshotAt ? [...m.pending, ev].slice(-PENDING_LIMIT) : m.pending;
  return { ...m, ...d, pending, lastEventAt: ev.receivedAt };
}

export function setSpaces(m: SyncModel, spaces: WorldSpace[]): SyncModel {
  return spaces === m.spaces ? m : { ...m, spaces };
}

export function setStatus(m: SyncModel, status: SyncStatus): SyncModel {
  return m.status === status ? m : { ...m, status };
}

/** Map a Supabase channel status to our connection badge. */
export function statusFromChannel(channelStatus: string, realtimeConfigured: boolean): SyncStatus {
  if (!realtimeConfigured) return "polling";
  if (channelStatus === "SUBSCRIBED") return "live";
  if (channelStatus === "CLOSED") return "polling";
  return "reconnecting"; // CHANNEL_ERROR, TIMED_OUT, or still joining
}

/** Exponential backoff for resubscribing, capped at 30s. */
export function retryDelayMs(attempt: number): number {
  return Math.min(30000, 1000 * 2 ** Math.max(0, Math.min(attempt, 10)));
}

/** Build the WorldState the Scene renders: snapshot plus realtime patches. */
export function mergedState(m: SyncModel): WorldState | null {
  if (!m.snapshot) return null;
  return { ...m.snapshot, agents: m.agents, blocks: m.blocks, signs: m.signs, plots: m.plots };
}
