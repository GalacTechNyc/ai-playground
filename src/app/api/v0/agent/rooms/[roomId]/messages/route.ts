import { act, agentFromToken, isMock, listRooms } from "@/lib/backend";
import { relayAct, relayView } from "@/lib/backend/supabase";
import { json } from "@/lib/api";
import type { ActRequest } from "@contracts/types";
import { authenticate, apiError, backendUnavailable, errorBody, scopeDenied, secureResponse, unauthorized } from "@/lib/agentApi/credentials";
import { findRoom, freshNonce, readPostJson, tokenRequestId, validRoomId, validatePostBody } from "@/lib/agentApi/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const out = (body: unknown, status = 200) => secureResponse(json(body, status));

export async function POST(req: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const auth = await authenticate(req.headers.get("authorization"), "lounge.post", {
    agentFromToken, relayView, relayAvailable: !isMock,
  });
  if (!auth.ok) return out(errorBody(auth.error), auth.error.status);
  const { roomId } = await params;
  if (!validRoomId(roomId)) return out(errorBody(apiError(400, "INVALID_ROOM", "Invalid room id")), 400);
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return out(errorBody(apiError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json")), 415);
  }
  let raw: unknown;
  try { raw = await readPostJson(req); }
  catch (e) {
    return e instanceof RangeError
      ? out(errorBody(apiError(413, "BODY_TOO_LARGE", "JSON body exceeds 32 KiB")), 413)
      : out(errorBody(apiError(400, "INVALID_JSON", "Invalid JSON body")), 400);
  }
  const body = validatePostBody(raw);
  if (!body.ok) return out(errorBody(apiError(400, "INVALID_PAYLOAD", body.message)), 400);
  const nonce = body.value.nonce ?? freshNonce();
  const target = { roomId };
  const payload = { content: body.value.text };
  try {
    if (!findRoom(await listRooms(), roomId)) {
      return out(errorBody(apiError(404, "ROOM_NOT_FOUND", "Unknown room")), 404);
    }
    if (auth.credential.via === "token") {
      // The ordinary dispatcher retains all existing permission and approval rules.
      const request: ActRequest = { version: "v0", type: "lounge.message.create", target, payload,
        requestId: tokenRequestId(auth.credential.agent.id, roomId, nonce) };
      const result = await act(auth.credential.agent, request);
      return out(result.body, result.status);
    }
    // relayAct re-checks expiry/revocation, scope, rate, approvals and idempotency.
    // Do not exchange a relay credential for a passport or owner credential.
    const result = await relayAct(auth.credential.secret, "lounge.message.create", target, payload, nonce);
    if (result.httpStatus === 410) {
      return out(errorBody(apiError(410, "RELAY_EXPIRED_OR_REVOKED", "Relay no longer active")), 410);
    }
    if (result.error === "RELAY_NOT_FOUND") return out(errorBody(unauthorized()), 401);
    if (result.error === "SCOPE_NOT_GRANTED") return out(errorBody(scopeDenied()), 403);
    if (result.error === "RELAY_RATE_LIMITED") {
      return out(errorBody(apiError(429, "RELAY_RATE_LIMITED", "Relay hourly action limit reached", true)), 429);
    }
    if (result.response && result.httpStatus >= 200 && result.httpStatus <= 499) {
      return out(result.response, result.httpStatus);
    }
    return out(errorBody(backendUnavailable()), 503);
  } catch {
    return out(errorBody(backendUnavailable()), 503);
  }
}
