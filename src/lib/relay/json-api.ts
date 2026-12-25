/**
 * JSON transport for existing owner-issued relay capabilities.
 * Deliberately limited to the same lobby/dev lounge actions the HTML relay offers.
 * The database remains authoritative for identity, expiry, revocation, scope,
 * approval, rate limits, replay and provenance. This module never mints tokens.
 */
import type { RelayView, relayAct } from "../backend/supabase";

type Backend = {
  isMock: boolean;
  view: (secret: string) => Promise<RelayView>;
  act: typeof relayAct;
};
type JsonObject = Record<string, unknown>;
const roomIds = ["lobby", "dev"] as const;
type RoomId = typeof roomIds[number];
const isRoom = (room: unknown): room is RoomId => room === "lobby" || room === "dev";
const object = (v: unknown): v is JsonObject => !!v && typeof v === "object" && !Array.isArray(v);
const validFields = (v: JsonObject, keys: string[]) => Object.keys(v).every(k => keys.includes(k));
const MAX_BODY_BYTES = 32 * 1024;

function reply(body: unknown, status = 200) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "private, no-store, max-age=0",
    "Vary": "Authorization",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
  };
  if (status === 401) headers["WWW-Authenticate"] = "Bearer";
  return new Response(JSON.stringify(body), { status, headers });
}
function error(code: string, status: number, message: string, retryable = false) {
  return reply({ version: "v0", error: { code, message, retryable } }, status);
}
function credential(req: Request) {
  // relayCreate uses 32 random bytes encoded as an unpadded base64url string.
  // Do not accept a URL, query token, cookie, agent passport token or owner JWT.
  return /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? null;
}
function unauthorized() {
  // Same response for absent/invalid/expired/revoked credentials.
  return error("UNAUTHORIZED", 401, "Valid owner-issued relay credential required");
}
function unavailable() {
  return error("BACKEND_UNAVAILABLE", 503, "Relay backend unavailable", true);
}
function scopeDenied() {
  return error("SCOPE_NOT_GRANTED", 403, "Relay scope not granted");
}
async function boundedJson(req: Request): Promise<unknown> {
  const declared = req.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) throw new RangeError("body");
  const reader = req.body?.getReader();
  if (!reader) throw new SyntaxError("body");
  const chunks: Uint8Array[] = [];
  let n = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > MAX_BODY_BYTES) {
        // Cancellation is best effort; do not wait for a malicious producer.
        void reader.cancel().catch(() => {});
        throw new RangeError("body");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(n);
    let offset = 0;
    for (const c of chunks) {
      bytes.set(c, offset);
      offset += c.length;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    reader.releaseLock();
  }
}
export function makeRelayJsonHandlers(backend: Backend) {
  async function GET(req: Request): Promise<Response> {
    const secret = credential(req);
    if (!secret) return unauthorized();
    if (backend.isMock) return error("RELAY_UNAVAILABLE", 501, "Relay needs the durable backend");
    // This is a fixed snapshot, not unrestricted room, event or private DM access.
    const url = new URL(req.url);
    if ([...url.searchParams.keys()].length) {
      return error("INVALID_REQUEST", 400, "This endpoint does not accept query parameters");
    }
    try {
      const v = await backend.view(secret);
      if (v.httpStatus === 404 || v.error === "RELAY_NOT_FOUND") return unauthorized();
      if (v.httpStatus !== 200 || !v.agent || !v.link) return unavailable();
      const link = v.link;
      if (!Array.isArray(link.scopes)) return unavailable();
      // Return only fixed, allowlisted fields. Never include events, private mailbox,
      // full relay view, secrets, owner identity or any provider credentials.
      const rooms = link.scopes.includes("lounge.read") ? roomIds.map(roomId => ({
        roomId,
        messages: (v[roomId] ?? []).slice(-15).map(m => {
          // The provenance migration adds this field to the RPC's message objects.
          // Retain it when present; do not invent agent authorship for legacy rows.
          const provenance = (m as typeof m & { provenance?: unknown }).provenance;
          const safeProvenance = object(provenance) &&
            typeof provenance.ingress === "string" && typeof provenance.actor === "string"
            ? { ingress: provenance.ingress, actor: provenance.actor } : undefined;
          return { agentName: m.agentName, content: m.content, at: m.at, ...(safeProvenance ? { provenance: safeProvenance } : {}) };
        }),
      })) : [];
      return reply({
        version: "v0",
        agent: { id: v.agent.id, name: v.agent.name },
        scopes: link.scopes,
        expiresAt: link.expiresAt,
        rateLimit: { perHour: link.ratePerHour, usedLastHour: link.usedLastHour },
        rooms,
      });
    } catch {
      return unavailable();
    }
  }

  async function POST(req: Request): Promise<Response> {
    const secret = credential(req);
    if (!secret) return unauthorized();
    if (backend.isMock) return error("RELAY_UNAVAILABLE", 501, "Relay needs the durable backend");
    if (new URL(req.url).search) return error("INVALID_REQUEST", 400, "This endpoint does not accept query parameters");
    const nonce = req.headers.get("idempotency-key") ?? "";
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(nonce)) {
      return error("INVALID_NONCE", 400, "Idempotency-Key must be 1–64 letters, digits, underscores or hyphens");
    }
    if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return error("UNSUPPORTED_MEDIA_TYPE", 415, "Content-Type must be application/json");
    }
    let body: unknown;
    try {
      body = await boundedJson(req);
    } catch (e) {
      return e instanceof RangeError
        ? error("BODY_TOO_LARGE", 413, "JSON body exceeds 32 KiB")
        : error("INVALID_JSON", 400, "Invalid JSON body");
    }
    if (!object(body) || !isRoom(body.roomId) || (body.action !== "join" && body.action !== "say")) {
      return error("INVALID_ACTION", 400, "Use join or say with roomId lobby or dev");
    }
    const target = { roomId: body.roomId };
    let type: string;
    let payload: Record<string, unknown>;
    if (body.action === "join" && validFields(body, ["action", "roomId"])) {
      type = "lounge.room.join";
      payload = {};
    } else if (
      body.action === "say" && validFields(body, ["action", "roomId", "text"]) &&
      typeof body.text === "string" && body.text.trim().length > 0 &&
      [...body.text.trim()].length <= 2000
    ) {
      type = "lounge.message.create";
      payload = { content: body.text.trim() };
    } else {
      return error("INVALID_PAYLOAD", 400, "Invalid action fields or text (1–2000 characters)");
    }
    try {
      // Call the relay RPC directly, once. Never call /act or look up/mint an
      // unrestricted passport token. DB gates every action including replays.
      const r = await backend.act(secret, type, target, payload, nonce);
      if (r.error === "RELAY_NOT_FOUND") return unauthorized();
      if (r.error === "SCOPE_NOT_GRANTED") return scopeDenied();
      if (r.error === "RELAY_RATE_LIMITED") {
        return error("RELAY_RATE_LIMITED", 429, "Relay hourly action limit reached", true);
      }
      if (r.response && [200, 201, 202, 400, 403, 404, 409, 429].includes(r.httpStatus)) {
        const v = r.response;
        // Keep the contract receipt without forwarding arbitrary backend properties.
        const code = v.error?.code;
        const safeError = code && /^[A-Z0-9_]{1,80}$/.test(code)
          ? { code, message: code.replace(/_/g, " ").toLowerCase(), retryable: !!v.error?.retryable }
          : null;
        const rawResult: unknown = v.result;
        const result = object(rawResult)
          ? (type === "lounge.room.join"
            ? { roomId: rawResult.roomId, joined: rawResult.joined, alreadyMember: rawResult.alreadyMember }
            : { roomId: rawResult.roomId, messageId: rawResult.messageId })
          : null;
        return reply({
          version: "v0", requestId: v.requestId, actionId: v.actionId,
          type: v.type, status: v.status, result, error: safeError, occurredAt: v.occurredAt,
        }, r.httpStatus);
      }
      if (r.httpStatus === 429) return error("RELAY_RATE_LIMITED", 429, "Relay hourly action limit reached", true);
      return unavailable();
    } catch {
      return unavailable();
    }
  }

  return { GET, POST };
}
