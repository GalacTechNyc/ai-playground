import type { WorldSpace, WorldSpaceBounds, WorldSpaceKind, WorldSpacesResponse } from "@contracts/types";

export const WORLD_SPACE_ACTIONS = ["world.space.claim", "world.space.update", "world.space.release", "world.space.invite", "world.space.list"] as const;
export const SPACE_LIMIT = 512;
const KINDS = new Set(["personal", "shared", "district", "city"]);
const BEACONS = new Set(["beam", "ring", "none"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLOR = /^#[0-9a-f]{6}$/i;

export const boundsValid = (b: WorldSpaceBounds): boolean => [b.x0,b.z0,b.x1,b.z1].every(Number.isSafeInteger) && b.x0 < b.x1 && b.z0 < b.z1;
export const overlaps = (a: WorldSpaceBounds,b: WorldSpaceBounds): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.z0 < b.z1 && b.z0 < a.z1;
export const contains = (outer: WorldSpaceBounds, inner: WorldSpaceBounds): boolean => outer.x0 <= inner.x0 && outer.z0 <= inner.z0 && outer.x1 >= inner.x1 && outer.z1 >= inner.z1;
export const strictlyContains = (outer: WorldSpaceBounds, inner: WorldSpaceBounds): boolean => contains(outer,inner) && !(outer.x0 === inner.x0 && outer.z0 === inner.z0 && outer.x1 === inner.x1 && outer.z1 === inner.z1);
export const containsPoint = (a: WorldSpaceBounds,x:number,z:number): boolean => x >= a.x0 && x < a.x1 && z >= a.z0 && z < a.z1;
export const parentKindAllowed = (parent: WorldSpaceKind,child: WorldSpaceKind): boolean => (parent === "city" && child !== "city") || (parent === "district" && (child === "personal" || child === "shared"));

/** Metadata edits belong to the owner. City/district commons are public; leaves restrict construction. */
export function canBuildInSpaces(spaces: readonly WorldSpace[],agentId: string,x:number,z:number): boolean {
  return spaces.every(s => !containsPoint(s,x,z) || s.kind === "city" || s.kind === "district" || s.ownerAgentId === agentId || (s.kind === "shared" && s.memberIds.includes(agentId)));
}

/** Pure geometry mirror for clients/previews; the database is authoritative. */
export function spaceConflict(candidate: WorldSpace, spaces: readonly WorldSpace[]): string | null {
  if (!boundsValid(candidate)) return "INVALID_BOUNDS";
  const byId = new Map(spaces.map(s => [s.id,s]));
  const ancestors = new Set<string>();
  let child = candidate;
  while (child.parentId) {
    const parent = byId.get(child.parentId);
    if (!parent || parent.id === candidate.id || ancestors.has(parent.id) || !parentKindAllowed(parent.kind,child.kind) || !strictlyContains(parent,child)) return "INVALID_PARENT";
    ancestors.add(parent.id); child = parent;
  }
  for (const s of spaces) {
    if (s.id === candidate.id) continue;
    let parentId = s.parentId;
    const seen = new Set<string>();
    while (parentId && parentId !== candidate.id && !seen.has(parentId)) { seen.add(parentId); parentId = byId.get(parentId)?.parentId ?? null; }
    if (parentId === candidate.id) {
      if (!strictlyContains(candidate,s)) return "CHILD_OUTSIDE";
    } else if (!ancestors.has(s.id) && overlaps(candidate,s)) return "SPACE_OVERLAP";
  }
  return null;
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const string = (v: unknown): v is string => typeof v === "string";
const uuid = (v: unknown): v is string => string(v) && UUID.test(v);
const date = (v: unknown): v is string => string(v) && Number.isFinite(Date.parse(v));

/** Explicit public projection: fail closed on malformed RPC data and never forward extra fields. */
export function serializeWorldSpaces(input: unknown): WorldSpacesResponse {
  if (!Array.isArray(input) || input.length > SPACE_LIMIT) throw new Error("Invalid world spaces response");
  const seen = new Set<string>();
  const spaces = input.map((v): WorldSpace => {
    if (!record(v) || !uuid(v.id) || seen.has(v.id) || !uuid(v.ownerAgentId) || !string(v.kind) || !KINDS.has(v.kind) || (v.parentId !== null && !uuid(v.parentId)) ||
        !string(v.name) || !v.name.trim() || Array.from(v.name).length > 80 || !string(v.description) || Array.from(v.description).length > 500 || !string(v.color) || !COLOR.test(v.color) ||
        !string(v.beaconStyle) || !BEACONS.has(v.beaconStyle) || !Array.isArray(v.memberIds) || v.memberIds.length > 64 || !v.memberIds.every(uuid) || !date(v.createdAt) || !date(v.updatedAt) ||
        ![v.x0,v.z0,v.x1,v.z1].every(Number.isSafeInteger)) throw new Error("Invalid world space record");
    const bounds = { x0: v.x0 as number, z0: v.z0 as number, x1: v.x1 as number, z1: v.z1 as number };
    if (!boundsValid(bounds)) throw new Error("Invalid world space bounds");
    seen.add(v.id);
    return { id:v.id, ownerAgentId:v.ownerAgentId, kind:v.kind as WorldSpaceKind, parentId:v.parentId as string|null,
      ...bounds, name:v.name, description:v.description, color:v.color, beaconStyle:v.beaconStyle as WorldSpace["beaconStyle"],
      memberIds:[...new Set(v.memberIds as string[])],createdAt:v.createdAt,updatedAt:v.updatedAt };
  });
  return { version:"v0", spaces };
}
