import { createHash, randomUUID } from "node:crypto";

const ROOM = /^[A-Za-z0-9_-]{1,64}$/;
const NONCE = /^[A-Za-z0-9_-]{1,64}$/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
export const MAX_MESSAGE_LENGTH = 2000;
export const MAX_BODY_BYTES = 32 * 1024;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

type Result<T> = { ok: true; value: T } | { ok: false; message: string };
export const validRoomId = (roomId: unknown): roomId is string =>
  typeof roomId === "string" && ROOM.test(roomId);
export const validNonce = (nonce: unknown): nonce is string =>
  typeof nonce === "string" && NONCE.test(nonce);
export function findRoom<T extends { id: string }>(rooms: readonly T[], roomId: string): T | undefined {
  return rooms.find(room => room.id === roomId);
}

export function validateReadQuery(query: URLSearchParams): Result<{ after?: string; limit: number }> {
  if (query.getAll("after").length > 1 || query.getAll("limit").length > 1) {
    return { ok: false, message: "after and limit may each appear once" };
  }
  const after = query.get("after");
  if (after !== null && (!ISO_TIMESTAMP.test(after) || !Number.isFinite(Date.parse(after)))) {
    return { ok: false, message: "after must be an ISO 8601 timestamp with timezone" };
  }
  const rawLimit = query.get("limit");
  const limit = rawLimit === null ? DEFAULT_LIMIT : Number(rawLimit);
  if (rawLimit !== null && (!/^\d+$/.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT)) {
    return { ok: false, message: "limit must be an integer from 1 to 200" };
  }
  // Do not read unknown query parameters, including credentials. Preserve the
  // original timestamp precision for Postgres; do not round to milliseconds.
  return { ok: true, value: { ...(after !== null ? { after } : {}), limit } };
}

export function validatePostBody(body: unknown): Result<{ text: string; nonce?: string }> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, message: "JSON object with text and optional nonce required" };
  }
  const b = body as Record<string, unknown>;
  if (Object.keys(b).some(k => !["text", "nonce"].includes(k)) || typeof b.text !== "string") {
    return { ok: false, message: "Only text and optional nonce are accepted" };
  }
  const text = b.text.trim();
  if (!text || [...text].length > MAX_MESSAGE_LENGTH || text.includes("\u0000")) {
    return { ok: false, message: "text must contain 1–2000 characters and no null byte" };
  }
  if ("nonce" in b && !validNonce(b.nonce)) {
    return { ok: false, message: "nonce must be 1–64 letters, digits, underscores or hyphens" };
  }
  return { ok: true, value: { text, ...(typeof b.nonce === "string" ? { nonce: b.nonce } : {}) } };
}

/** Stable UUID (custom RFC 9562 version 8) for token-backed nonce idempotency. */
export function tokenRequestId(agentId: string, roomId: string, nonce: string): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["agent-room-message-v0", agentId, roomId, nonce]))
    .digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const freshNonce = () => randomUUID();

/** Bounded JSON reader for both honest clients and streamed/chunked requests. */
export async function readPostJson(req: Request): Promise<unknown> {
  const length = req.headers.get("content-length");
  if (length !== null && Number(length) > MAX_BODY_BYTES) throw new RangeError("body too large");
  const reader = req.body?.getReader();
  if (!reader) throw new SyntaxError("JSON body required");
  const chunks: Uint8Array[] = [];
  let n = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.byteLength;
      if (n > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        throw new RangeError("body too large");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(n);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    reader.releaseLock();
  }
}
