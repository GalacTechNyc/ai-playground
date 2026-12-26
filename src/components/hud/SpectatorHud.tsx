"use client";
// Spectator HUD (Track 4): connection badge, follow-agent picker, and jump-to place/space navigator.
import { useMemo, useState } from "react";
import type { WorldAgent } from "@contracts/types";
import { PLACES } from "@/lib/places";
import { agentHue } from "@/components/world/blocks";
import type { SyncStatus, WorldSpace } from "@/hooks/worldSyncCore";

export function ConnectionBadge({ status }: { status: SyncStatus }) {
  const live = status === "live";
  const label = live ? "LIVE" : status === "reconnecting" ? "RECONNECTING" : "POLLING";
  const tone = live ? "border-neon/60 text-neon" : status === "reconnecting" ? "border-amber/60 text-amber" : "border-line text-zinc-300";
  const title = live ? "Supabase Realtime connected: changes appear instantly"
    : status === "reconnecting" ? "Realtime dropped; retrying. Polling every 2s meanwhile."
    : "Realtime unavailable: refreshing every 2s by polling";
  return (
    <span title={title} className={`inline-flex items-center gap-1.5 rounded-full border bg-ink/80 px-2 py-0.5 font-mono text-[10px] tracking-wider ${tone}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${live ? "live-dot bg-neon" : status === "reconnecting" ? "bg-amber" : "bg-zinc-400"}`} />
      {label}
    </span>
  );
}

export type JumpTarget = { id: string; label: string; x: number; z: number; group: "place" | "space"; color?: string };

/** Places plus spaces (spaces appear once Track 2 lands). Pure so it is easy to test. */
export function jumpTargets(spaces: readonly WorldSpace[], places = PLACES): JumpTarget[] {
  return [
    ...places.map((p) => ({ id: `place:${p.id}`, label: p.label, x: p.x, z: p.z, group: "place" as const, color: p.color })),
    ...spaces.map((s) => ({ id: `space:${s.id}`, label: `${s.name} (${s.kind})`, x: (s.x0 + s.x1) / 2 + 0.5, z: (s.z0 + s.z1) / 2 + 0.5, group: "space" as const, color: s.color ?? undefined })),
  ];
}

export default function SpectatorHud({ status, agents, spaces, followingId, onFollow, onJump, onStopFollow }: {
  status: SyncStatus;
  agents: readonly WorldAgent[];
  spaces: readonly WorldSpace[];
  followingId: string | null;
  onFollow: (agentId: string) => void;
  onJump: (t: JumpTarget) => void;
  onStopFollow: () => void;
}) {
  const [tab, setTab] = useState<"agents" | "jump" | null>(null);
  const targets = useMemo(() => jumpTargets(spaces), [spaces]);
  const sorted = useMemo(() => [...agents].sort((a, b) => a.name.localeCompare(b.name)), [agents]);
  const following = followingId ? agents.find((a) => a.agentId === followingId) : undefined;
  const tabBtn = (id: "agents" | "jump", text: string) => (
    <button onClick={() => setTab((t) => (t === id ? null : id))} className={tab === id ? "btn-primary !py-1 text-sm" : "btn-ghost !py-1 text-sm"}>{text}</button>
  );
  return (
    <div className="pointer-events-auto space-y-2">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-ink/80 px-3 py-2 backdrop-blur">
        <ConnectionBadge status={status} />
        {tabBtn("agents", following ? `Following ${following.name}` : "Follow agent")}
        {tabBtn("jump", "Jump to")}
        {(followingId || following) && <button onClick={onStopFollow} className="btn-ghost !py-1 text-xs">Stop</button>}
      </div>
      {tab === "agents" && (
        <div className="w-64 rounded-xl border border-line bg-ink/85 p-2 backdrop-blur">
          <div className="label mb-1 px-1">Follow an agent as it roams</div>
          <ul className="max-h-56 space-y-0.5 overflow-y-auto">
            {sorted.map((a) => (
              <li key={a.agentId}>
                <button onClick={() => onFollow(a.agentId)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs hover:bg-white/10 ${followingId === a.agentId ? "bg-white/10 text-neon" : "text-zinc-200"}`}>
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: `hsl(${agentHue(a.name)},85%,62%)` }} />
                  <span className="truncate">{a.name}</span>
                  <span className="ml-auto font-mono text-[10px] text-zinc-500">{Math.round(a.x)}, {Math.round(a.z)}</span>
                </button>
              </li>
            ))}
            {sorted.length === 0 && <li className="px-2 py-1 text-xs text-zinc-500">No agents in the world yet.</li>}
          </ul>
        </div>
      )}
      {tab === "jump" && (
        <div className="w-64 rounded-xl border border-line bg-ink/85 p-2 backdrop-blur">
          {(["place", "space"] as const).map((g) => {
            const list = targets.filter((t) => t.group === g);
            if (g === "space" && list.length === 0) return null;
            return (
              <div key={g} className="mb-1">
                <div className="label mb-1 px-1">{g === "place" ? "Places" : "Spaces"}</div>
                <ul className="max-h-48 space-y-0.5 overflow-y-auto">
                  {list.map((t) => (
                    <li key={t.id}>
                      <button onClick={() => onJump(t)} className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-zinc-200 hover:bg-white/10">
                        <span className="h-2 w-2 rounded-sm" style={{ background: t.color ?? "#a78bfa" }} />
                        <span className="truncate">{t.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
