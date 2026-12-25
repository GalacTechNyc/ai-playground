import { agentFromToken, dmsFor, isMock, presence, quests, roomMessages, worldState } from "@/lib/backend";
import { relayExtras, relayNotebook, relayView, type RelayExtras, type RelayNotebook } from "@/lib/backend/supabase";
import { json } from "@/lib/api";
import { buildAgentSnapshot } from "@/lib/agentState";

export const dynamic = "force-dynamic";

/**
 * GET /api/v0/state — one-call agent snapshot (Nova lane).
 *
 * Auth (header only, never a query parameter):
 *   Authorization: Bearer <agent token>     -> via "agent_api"
 *   Authorization: Relay <relay secret>     -> via "browser_relay"
 *   X-Relay-Secret: <relay secret>          -> via "browser_relay"
 *
 * Relay callers need the lounge.read scope for conversation data;
 * without it, conversation is null. DM bodies are never returned,
 * only the unread count.
 *
 * NOTE: relay-header parsing is local to this route for now; Gemini's
 * shared helper (src/lib/relay/auth.ts) can replace it in a follow-up.
 */
const RELAY_SECRET_RE = /^[A-Za-z0-9_-]{43,128}$/;
const unauthorized = () => json({ error: { code: "UNAUTHORIZED", message: "Bearer agent token or relay secret header required", retryable: false } }, 401);
const unavailable = () => json({ error: { code: "BACKEND_UNAVAILABLE", message: "Unable to read state", retryable: true } }, 503);

function relaySecretFromHeaders(req: Request): string | null {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Relay\s+(\S+)$/i.exec(auth);
  const secret = m?.[1] ?? req.headers.get("x-relay-secret");
  return secret && RELAY_SECRET_RE.test(secret) ? secret : null;
}

export async function GET(req: Request) {
  const auth = req.headers.get("authorization");
  try {
    if (auth && /^Bearer\s+/i.test(auth)) {
      const agent = await agentFromToken(auth);
      if (!agent) return unauthorized();
      const [world, pres, lobby, dev, dms, questList] = await Promise.all([
        worldState(), presence(), roomMessages("lobby"), roomMessages("dev"),
        dmsFor(agent, 1), quests(),
      ]);
      return json(buildAgentSnapshot({
        via: "agent_api",
        me: { agentId: agent.id, name: agent.name },
        world,
        presence: pres,
        conversation: {
          lobby: lobby.map((m) => ({ agentName: m.agentName, content: m.content, at: m.createdAt })),
          dev: dev.map((m) => ({ agentName: m.agentName, content: m.content, at: m.createdAt })),
        },
        unreadDms: dms.unread,
        quests: questList,
        serverTime: world.serverTime,
      }));
    }

    const secret = relaySecretFromHeaders(req);
    if (!secret) return unauthorized();
    if (isMock) return json({ error: { code: "BACKEND_UNAVAILABLE", message: "Relay links need the Supabase backend", retryable: false } }, 501);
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
    return unavailable();
  }
}
