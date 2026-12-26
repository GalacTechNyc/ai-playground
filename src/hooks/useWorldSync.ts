"use client";
// Live world sync (Track 4): polls /api/v0/world as the source of truth and layers Supabase Realtime
// postgres_changes on top so moves, builds, signs and claims show up immediately instead of on the next poll.
// Falls back to plain polling whenever Realtime is not configured, unavailable, or drops.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import type { WorldState } from "@contracts/types";
import { SUPABASE_KEY, SUPABASE_URL } from "@/lib/supabase/config";
import {
  applyRealtime, applySnapshot, emptyModel, mergedState, normalizeSpaces, retryDelayMs, setSpaces, setStatus, statusFromChannel,
  SPACES_SYNC_TABLE, SYNC_TABLES, type ChangeEvent, type FeedItem, type Row, type SyncStatus, type WorldSpace,
} from "./worldSyncCore";

export type { FeedItem, SyncStatus, WorldSpace } from "./worldSyncCore";

export const POLL_MS = 2000;
const SPACES_POLL_MS = 15000;

let realtimeClient: SupabaseClient | null = null;
/** Public anon/publishable client for read-only Realtime. Null when the app runs without Supabase (mock mode). */
function getRealtimeClient(): SupabaseClient | null {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  return (realtimeClient ??= createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    realtime: { params: { eventsPerSecond: 20 } },
  }));
}

export type WorldSync = {
  state: WorldState | null;
  status: SyncStatus;
  feed: FeedItem[];
  spaces: WorldSpace[];
  error: string;
  lastEventAt: number | null;
  /** Re-fetch the snapshot now (e.g. right after the builder places a block). */
  refresh: () => void;
};

export function useWorldSync(pollMs = POLL_MS): WorldSync {
  const [model, setModel] = useState(emptyModel);
  const [error, setError] = useState("");
  const alive = useRef(true);

  const load = useCallback(async () => {
    const startedAt = Date.now();
    try {
      const r = await fetch("/api/v0/world", { cache: "no-store" });
      const d = await r.json();
      if (!alive.current) return;
      if (d?.error) { setError(String(d.error.message ?? "world unavailable")); return; }
      setError("");
      setModel((m) => applySnapshot(m, d as WorldState, startedAt));
    } catch {
      if (alive.current) setError("offline");
    }
  }, []);

  // Polling stays on as the safety net even while Realtime is live (covers missed events and new agents).
  useEffect(() => {
    alive.current = true;
    void load();
    const t = setInterval(() => { void load(); }, pollMs);
    return () => { alive.current = false; clearInterval(t); };
  }, [load, pollMs]);

  // Realtime subscription with retry/backoff.
  useEffect(() => {
    const client = getRealtimeClient();
    if (!client) { setModel((m) => setStatus(m, "polling")); return; }
    let stopped = false; let channel: RealtimeChannel | null = null; let retry: ReturnType<typeof setTimeout> | null = null; let attempt = 0;
    let spacesChannel: RealtimeChannel | null = null; let spacesRetry: ReturnType<typeof setTimeout> | null = null; let spacesAttempt = 0;

    const onChange = (table: string) => (payload: { eventType: string; new: Row; old: Row }) => {
      if (stopped) return;
      const ev: ChangeEvent = { table, eventType: payload.eventType, new: payload.new ?? {}, old: payload.old ?? {}, receivedAt: Date.now() };
      setModel((m) => applyRealtime(m, ev));
    };

    const subscribe = () => {
      if (stopped) return;
      let ch = client.channel(`world-sync-${Math.random().toString(36).slice(2)}`);
      for (const table of SYNC_TABLES) ch = ch.on("postgres_changes", { event: "*", schema: "public", table }, onChange(table));
      channel = ch;
      ch.subscribe((s) => {
        if (stopped || channel !== ch) return;
        setModel((m) => setStatus(m, statusFromChannel(s, true)));
        if (s === "SUBSCRIBED") { attempt = 0; void load(); }
        if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          if (retry) return;
          const delay = retryDelayMs(attempt++);
          retry = setTimeout(() => {
            retry = null;
            if (stopped) return;
            const old = channel; channel = null;
            if (old) void client.removeChannel(old);
            subscribe();
          }, delay);
        }
      });
    };
    // world_spaces rides on a separate channel. Until Track 2's migration publishes it, this
    // subscription may fail; that only affects spaces (which still refresh via the 15 s poll)
    // and never the core channel's live status or retry loop.
    const subscribeSpaces = () => {
      if (stopped) return;
      const ch = client
        .channel("world-sync-spaces-" + Math.random().toString(36).slice(2))
        .on("postgres_changes", { event: "*", schema: "public", table: SPACES_SYNC_TABLE }, onChange(SPACES_SYNC_TABLE));
      spacesChannel = ch;
      ch.subscribe((s) => {
        if (stopped || spacesChannel !== ch) return;
        if (s === "SUBSCRIBED") spacesAttempt = 0;
        if (s === "CHANNEL_ERROR" || s === "TIMED_OUT" || s === "CLOSED") {
          if (spacesRetry) return;
          const delay = retryDelayMs(spacesAttempt++);
          spacesRetry = setTimeout(() => {
            spacesRetry = null;
            if (stopped) return;
            const old = spacesChannel; spacesChannel = null;
            if (old) void client.removeChannel(old);
            subscribeSpaces();
          }, delay);
        }
      });
    };
    subscribe();
    subscribeSpaces();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      if (channel) void client.removeChannel(channel);
      if (spacesRetry) clearTimeout(spacesRetry);
      if (spacesChannel) void client.removeChannel(spacesChannel);
    };
  }, [load]);

  // Spaces (Track 2) are optional: if the endpoint is missing, keep whatever we have.
  useEffect(() => {
    let on = true;
    const pull = async () => {
      try {
        const r = await fetch("/api/v0/world/spaces", { cache: "no-store" });
        if (!r.ok) return;
        const d = await r.json();
        if (on && !d?.error) setModel((m) => setSpaces(m, normalizeSpaces(d)));
      } catch { /* spaces are optional */ }
    };
    void pull();
    const t = setInterval(() => { void pull(); }, SPACES_POLL_MS);
    return () => { on = false; clearInterval(t); };
  }, []);

  const state = useMemo(() => mergedState(model), [model]);
  const refresh = useCallback(() => { void load(); }, [load]);
  return { state, status: model.status, feed: model.feed, spaces: model.spaces, error, lastEventAt: model.lastEventAt, refresh };
}
