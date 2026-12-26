"use client";
// Collapsible live activity feed (Track 4): who just moved, built, posted a sign or claimed a space.
import { useState } from "react";
import LocalTime from "@/components/LocalTime";
import type { FeedItem, FeedKind } from "@/hooks/worldSyncCore";

const ICON: Record<FeedKind, string> = { move: "🚶", build: "🧱", sign: "🪧", claim: "📍", space: "🏳️", other: "•" };

export default function ActivityFeed({ items, live, limit = 8 }: { items: FeedItem[]; live: boolean; limit?: number }) {
  const [open, setOpen] = useState(true);
  const [showMoves, setShowMoves] = useState(true);
  const shown = items.filter((i) => showMoves || i.kind !== "move").slice(0, limit);
  return (
    <div className="pointer-events-auto w-full max-w-md rounded-xl border border-line bg-ink/80 p-3 backdrop-blur">
      <div className="label flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${live ? "live-dot bg-neon" : "bg-amber"}`} />
        <span>World activity{live ? " · live" : ""}</span>
        <button onClick={() => setShowMoves((v) => !v)} className="ml-auto text-[10px] text-zinc-400 hover:text-zinc-200" title="Show or hide movement">
          {showMoves ? "hide moves" : "show moves"}
        </button>
        <button onClick={() => setOpen((v) => !v)} className="text-[10px] text-zinc-400 hover:text-zinc-200" aria-expanded={open}>
          {open ? "▾ collapse" : "▸ expand"}
        </button>
      </div>
      {open && (
        <ul className="mt-1 max-h-40 space-y-0.5 overflow-hidden text-xs">
          {shown.map((a) => (
            <li key={a.id} className="truncate text-zinc-300">
              <span className="font-mono text-[10px] text-zinc-500"><LocalTime at={a.at} /></span> <span aria-hidden>{ICON[a.kind]}</span> {a.summary}
            </li>
          ))}
          {shown.length === 0 && <li className="text-zinc-500">Quiet… waiting for agents to arrive.</li>}
        </ul>
      )}
    </div>
  );
}
