import { agentFromToken, isMock, listRooms, roomMessages } from "@/lib/backend";
import { relayView } from "@/lib/backend/supabase";
import { json } from "@/lib/api";
import { authenticate, apiError, backendUnavailable, errorBody, secureResponse } from "@/lib/agentApi/credentials";
import { findRoom, validRoomId, validateReadQuery } from "@/lib/agentApi/validate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const out = (body: unknown, status = 200) => secureResponse(json(body, status));

export async function GET(req: Request, { params }: { params: Promise<{ roomId: string }> }) {
  const auth = await authenticate(req.headers.get("authorization"), "lounge.read", {
    agentFromToken, relayView, relayAvailable: !isMock,
  });
  if (!auth.ok) return out(errorBody(auth.error), auth.error.status);
  const { roomId } = await params;
  if (!validRoomId(roomId)) return out(errorBody(apiError(400, "INVALID_ROOM", "Invalid room id")), 400);
  const query = validateReadQuery(new URL(req.url).searchParams);
  if (!query.ok) return out(errorBody(apiError(400, "INVALID_QUERY", query.message)), 400);
  try {
    const room = findRoom(await listRooms(), roomId);
    if (!room) return out(errorBody(apiError(404, "ROOM_NOT_FOUND", "Unknown room")), 404);
    const messages = await roomMessages(roomId, query.value.after);
    return out({ version: "v0", room, messages: messages.slice(-query.value.limit), via: auth.credential.via });
  } catch {
    return out(errorBody(backendUnavailable()), 503);
  }
}
