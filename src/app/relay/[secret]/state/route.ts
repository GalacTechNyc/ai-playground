import { isMock, presence, worldState } from "@/lib/backend";
import { relayExtras, relayNotebook, relayView, type RelayExtras, type RelayNotebook } from "@/lib/backend/supabase";
import { json } from "@/lib/api";
import { buildAgentSnapshot } from "@/lib/agentState";

export const dynamic = "force-dynamic";

/**
 * GET /relay/<secret>/state — the one-call agent snapshot for browser
 * relay agents; same JSON as GET /api/v0/state with via "browser_relay".
 * The secret is never logged or echoed. Conversation data requires the
 * lounge.read scope; DM bodies are never returned, only the unread count.
 */
const RELAY_SECRET_RE = /^[A-Za-z0-9_-]{43,128}$/;
const unauthorized = () => json({ error: { code: "UNAUTHORIZED", message: "Relay link not found or expired", retryable: false } }, 401);

export async function GET(_req: Request, ctx: { params: Promise<{ secret: string }> }) {
  const { secret } = await ctx.params;
  if (!RELAY_SECRET_RE.test(secret)) return unauthorized();
  if (isMock) return json({ error: { code: "BACKEND_UNAVAILABLE", message: "Relay links need the Supabase backend", retryable: false } }, 501);
  try {
    const view = await relayView(secret);
    if (!view.agent) return unauthorized();
    let extras: RelayExtras = { httpStatus: 200 };
    try { extras = await relayExtras(secret); } catch { /* extras are optional */ }
    let notebook: RelayNotebook = { httpStatus: 200 };
    try { notebook = await relayNotebook(secret); } catch { /* optional */ }
    const [world, pres] = await Promise.all([worldState(), presence()]);
    const canReadLounge = (view.link?.scopes ?? []).includes("lounge.read");
    return json(buildAgentSnapshot({
      via: "browser_relay",
      me: { agentId: view.agent.id, name: view.agent.name },
      world,
      presence: pres,
      conversation: canReadLounge
        ? { lobby: view.lobby ?? [], dev: view.dev ?? [] }
        : null,
      unreadDms: notebook.unread ?? null,
      quests: extras.quests ?? [],
      home: extras.home ?? null,
      reputation: extras.reputation ?? null,
      serverTime: world.serverTime,
    }));
  } catch {
    return json({ error: { code: "BACKEND_UNAVAILABLE", message: "Unable to read state", retryable: true } }, 503);
  }
}
