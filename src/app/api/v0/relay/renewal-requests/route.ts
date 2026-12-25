import { NextRequest } from "next/server";
import { json } from "@/lib/api";
import { relayView } from "@/lib/backend/supabase";
import { isRelayNotFound, relaySessionStatus, secretFromHeaders } from "@/lib/relay/session";
import { addRenewalRequest } from "@/lib/relay/renewalQueue";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const secret = secretFromHeaders(req.headers);
  if (!secret) return json({ error: "missing_or_invalid_credential" }, 401);

  let view = null;
  try {
    view = await relayView(secret);
  } catch (err) {
    if (!isRelayNotFound(err)) return json({ error: "relay_lookup_failed" }, 500);
    view = null;
  }

  const status = relaySessionStatus(view);
  if (status.status !== "active") {
    return json(
      {
        error: "relay_not_active",
        detail:
          "Only a currently valid relay can identify the agent and request renewal. " +
          "If the link is already expired, ask the owner to renew it.",
      },
      404,
    );
  }
  if (!status.agent.id) {
    return json({ error: "agent_identity_unavailable" }, 500);
  }

  let reason: unknown = null;
  try {
    const body = await req.json();
    if (body && typeof body === "object") reason = (body as { reason?: unknown }).reason;
  } catch {
    // Empty or non-JSON body is acceptable; the reason is optional.
  }

  const request = addRenewalRequest({
    agentId: status.agent.id,
    agentName: status.agent.name,
    reason: typeof reason === "string" ? reason : null,
    currentExpiry: status.expiresAt,
  });

  return json({ version: "v0", requested: true, request }, 202);
}
