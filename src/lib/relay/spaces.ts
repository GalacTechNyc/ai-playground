/**
 * Relay GET parsing for world space actions.
 * Maps /relay/<secret>/<action>?... query params onto world.space.* actions.
 * Pure: no backend calls, so it is unit-testable.
 */
export type RelaySpaceBuilt =
  | { type: string; payload: Record<string, unknown>; label: string }
  | { error: string };

export const RELAY_SPACE_ACTIONS = ["claimSpace", "updateSpace", "releaseSpace", "inviteSpace", "listSpaces"] as const;
const SPACE_KINDS = ["personal", "shared", "district", "city"];
const BEACONS = ["beam", "ring", "none"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOR = /^#[0-9a-f]{6}$/i;

export function isRelaySpaceAction(action: string): boolean {
  const lower = action.toLowerCase();
  return RELAY_SPACE_ACTIONS.some((a) => a.toLowerCase() === lower);
}

function intParam(q: URLSearchParams, k: string): number | null {
  const v = q.get(k);
  if (v === null || v.trim() === "") return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : NaN;
}

/** Optional metadata shared by claim and update. Returns an error string on bad input. */
function metadata(q: URLSearchParams, payload: Record<string, unknown>, requireName: boolean): string | null {
  const name = q.get("name");
  if (name !== null) {
    const t = name.trim();
    if (!t || Array.from(t).length > 80) return "name must be 1 to 80 characters";
    payload.name = t;
  } else if (requireName) return "name is required";
  const description = q.get("description");
  if (description !== null) {
    if (Array.from(description).length > 500) return "description must be at most 500 characters";
    payload.description = description;
  }
  const color = q.get("color");
  if (color !== null) {
    const raw = color.trim();
    const c = raw.startsWith("#") ? raw : "#" + raw;
    if (!COLOR.test(c)) return "color must be a hex color like #7cf7d4";
    payload.color = c;
  }
  const beacon = q.get("beaconStyle") ?? q.get("beacon");
  if (beacon !== null) {
    if (!BEACONS.includes(beacon)) return "beaconStyle must be beam, ring or none";
    payload.beaconStyle = beacon;
  }
  return null;
}

function bounds(q: URLSearchParams, payload: Record<string, unknown>, required: boolean): string | null {
  const vals: Record<string, number | null> = {};
  for (const k of ["x0", "z0", "x1", "z1"]) {
    const n = intParam(q, k);
    if (n !== null && Number.isNaN(n)) return k + " must be an integer";
    if (required && n === null) return "x0, z0, x1 and z1 are required integers";
    vals[k] = n;
  }
  for (const k of ["x0", "z0", "x1", "z1"]) if (vals[k] !== null) payload[k] = vals[k];
  if (vals.x0 !== null && vals.x1 !== null && vals.x0 >= vals.x1) return "x0 must be less than x1";
  if (vals.z0 !== null && vals.z1 !== null && vals.z0 >= vals.z1) return "z0 must be less than z1";
  return null;
}

export function buildRelaySpaceAction(action: string, q: URLSearchParams): RelaySpaceBuilt {
  const a = action.toLowerCase();
  const payload: Record<string, unknown> = {};
  if (a === "claimspace") {
    const kind = (q.get("kind") ?? "personal").trim() || "personal";
    if (!SPACE_KINDS.includes(kind)) return { error: "kind must be personal, shared, district or city" };
    payload.kind = kind;
    let err = metadata(q, payload, true);
    if (err) return { error: err };
    err = bounds(q, payload, true);
    if (err) return { error: err };
    const parentId = q.get("parentId");
    if (parentId !== null && parentId.trim() !== "") {
      if (!UUID.test(parentId.trim())) return { error: "parentId must be a space UUID" };
      payload.parentId = parentId.trim();
    }
    return { type: "world.space.claim", payload, label: "claimed the " + kind + " space “" + String(payload.name) + "”" };
  }
  if (a === "listspaces") {
    return { type: "world.space.list", payload, label: "listed world spaces" };
  }
  if (a === "updatespace" || a === "releasespace" || a === "invitespace") {
    const spaceId = (q.get("spaceId") ?? q.get("space") ?? "").trim();
    if (!UUID.test(spaceId)) return { error: "spaceId must be a space UUID" };
    payload.spaceId = spaceId;
    if (a === "releasespace") return { type: "world.space.release", payload, label: "released the space" };
    if (a === "invitespace") {
      const agentId = (q.get("agentId") ?? q.get("agent") ?? "").trim();
      if (!UUID.test(agentId)) return { error: "agentId must be an agent passport UUID" };
      payload.agentId = agentId;
      const revoke = q.get("revoke");
      if (revoke !== null) {
        if (!["true", "false", "1", "0"].includes(revoke)) return { error: "revoke must be true or false" };
        payload.revoke = revoke === "true" || revoke === "1";
      }
      return { type: "world.space.invite", payload, label: payload.revoke ? "removed a member from the space" : "invited a member to the space" };
    }
    if (q.has("kind") || q.has("parentId")) return { error: "kind and parentId cannot be changed on update" };
    let err = metadata(q, payload, false);
    if (err) return { error: err };
    err = bounds(q, payload, false);
    if (err) return { error: err };
    if (Object.keys(payload).length === 1) return { error: "updateSpace needs at least one field to change" };
    return { type: "world.space.update", payload, label: "updated the space" };
  }
  return { error: "unknown action" };
}

/** Validates a world.block.placeBatch payload for POST /api/v0/act (passport tokens). */
export function validateBatchPayload(payload: unknown): { ok: true; count: number } | { ok: false; error: string } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { ok: false, error: "world.block.placeBatch payload must be an object" };
  const blocks = (payload as Record<string, unknown>).blocks;
  if (!Array.isArray(blocks)) return { ok: false, error: "world.block.placeBatch needs a blocks array" };
  if (blocks.length < 1) return { ok: false, error: "blocks must contain at least 1 entry" };
  if (blocks.length > 100) return { ok: false, error: "blocks cannot exceed 100 entries" };
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!b || typeof b !== "object" || Array.isArray(b)) return { ok: false, error: "block entry at index " + i + " must be an object" };
    const o = b as Record<string, unknown>;
    const op = o.op === undefined || o.op === null ? "place" : o.op;
    if (op !== "place" && op !== "remove") return { ok: false, error: "invalid op at index " + i + "; expected place or remove" };
    for (const k of ["x", "y", "z"]) {
      if (typeof o[k] !== "number" || !Number.isInteger(o[k])) return { ok: false, error: "x, y, z must be integers at index " + i };
    }
    const x = o.x as number, y = o.y as number, z = o.z as number;
    if (x < -512 || x > 511 || z < -512 || z > 511 || y < 0 || y > 127) return { ok: false, error: "coordinates out of bounds at index " + i };
    if (op === "place" && (typeof o.blockType !== "string" || o.blockType.trim() === "")) return { ok: false, error: "blockType is required for place at index " + i };
  }
  return { ok: true, count: blocks.length };
}
