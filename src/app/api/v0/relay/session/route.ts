import { NextRequest } from "next/server";
import { json } from "@/lib/api";
import { relayView } from "@/lib/backend/supabase";
import { isRelayNotFound, relaySessionStatus, secretFromHeaders } from "@/lib/relay/session";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const secret = secretFromHeaders(req.headers);
  if (!secret) return json({ error: "missing_or_invalid_credential" }, 401);

  let view = null;
  try {
    view = await relayView(secret);
  } catch (err) {
    if (!isRelayNotFound(err)) return json({ error: "relay_lookup_failed" }, 500);
    view = null;
  }

  // 200 for both active and invalid_expired_or_revoked: the status field is the answer.
  return json(relaySessionStatus(view), 200);
}
