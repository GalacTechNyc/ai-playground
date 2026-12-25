export type RelayViewLink = {
  label?: string | null;
  scopes?: string[] | null;
  expiresAt?: string | null;
  ratePerHour?: number | null;
  usedLastHour?: number | null;
  agentId?: string | null;
  agentName?: string | null;
};

export type RelayViewLike =
  | { agent?: { id?: string | null; name?: string | null } | null; link?: RelayViewLink | null }
  | null;

export type RelaySessionStatus = {
  version: "v0";
  agent: { id: string | null; name: string | null };
  status: "active" | "invalid_expired_or_revoked";
  label: string | null;
  scopes: string[];
  expiresAt: string | null;
  remainingSeconds: number;
  ratePerHour: number | null;
  usedLastHour: number | null;
  remainingThisHour: number;
  relayId: null;
  issuedAt: null;
  lastUsedAt: null;
  note: string;
};

const NOT_EXPOSED_NOTE =
  "relayId, issuedAt and lastUsedAt are not exposed by the current relay view without a schema change; " +
  "an expired, revoked or unknown secret is reported as invalid_expired_or_revoked.";

export const RELAY_STATUS_NOTE = NOT_EXPOSED_NOTE;

function toNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || value.length === 0) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** Shape a relay view into the read-only session status. Whitelisted fields only. */
export function relaySessionStatus(
  view: RelayViewLike,
  now: number = Date.now(),
): RelaySessionStatus {
  const link = view && typeof view === "object" ? view.link : null;
  const empty: RelaySessionStatus = {
    version: "v0",
    agent: { id: null, name: null },
    status: "invalid_expired_or_revoked",
    label: null,
    scopes: [],
    expiresAt: null,
    remainingSeconds: 0,
    ratePerHour: null,
    usedLastHour: null,
    remainingThisHour: 0,
    relayId: null,
    issuedAt: null,
    lastUsedAt: null,
    note: NOT_EXPOSED_NOTE,
  };
  if (!link || typeof link !== "object") return empty;

  const agentId = view?.agent?.id ?? link.agentId ?? null;
  const agentName = view?.agent?.name ?? link.agentName ?? null;
  const expiresAt = typeof link.expiresAt === "string" ? link.expiresAt : null;
  const expiresMs = parseIsoMs(expiresAt);
  const ratePerHour = toNumber(link.ratePerHour);
  const usedLastHour = toNumber(link.usedLastHour);

  const expired = expiresMs !== null ? expiresMs <= now : false;
  const remainingSeconds =
    expiresMs !== null ? Math.max(0, Math.floor((expiresMs - now) / 1000)) : 0;
  const remainingThisHour =
    ratePerHour !== null ? Math.max(0, ratePerHour - (usedLastHour ?? 0)) : 0;

  return {
    ...empty,
    agent: {
      id: typeof agentId === "string" && agentId ? agentId : null,
      name: typeof agentName === "string" && agentName ? agentName : null,
    },
    status: expired ? "invalid_expired_or_revoked" : "active",
    label: typeof link.label === "string" ? link.label : null,
    scopes: Array.isArray(link.scopes)
      ? link.scopes.filter((s): s is string => typeof s === "string")
      : [],
    expiresAt,
    remainingSeconds,
    ratePerHour,
    usedLastHour,
    remainingThisHour,
  };
}

/** Extract the relay credential from Authorization headers only (never a query string). */
export function secretFromHeaders(headers: { get(name: string): string | null }): string | null {
  const raw = headers.get("authorization");
  if (!raw) return null;
  const value = raw.trim();

  const relay = /^Relay\s+(.+)$/i.exec(value);
  if (relay) {
    const secret = relay[1].trim();
    return secret.length > 0 ? secret : null;
  }

  const bearer = /^Bearer\s+(.+)$/i.exec(value);
  if (bearer) {
    const secret = bearer[1].trim();
    // Light relay-format check: a single token, long enough to plausibly be a relay secret.
    if (secret.length >= 16 && !/\s/.test(secret)) return secret;
  }
  return null;
}

/** True for the relay lookup's 404 RELAY_NOT_FOUND (invalid, expired or revoked). */
export function isRelayNotFound(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; status?: unknown; message?: unknown };
  if (e.code === "RELAY_NOT_FOUND") return true;
  if (e.status === 404) return true;
  return typeof e.message === "string" && e.message.includes("RELAY_NOT_FOUND");
}
