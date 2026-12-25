export type TtlStatus = "active" | "expired" | "invalid";

export interface RemainingTtlResult {
  status: TtlStatus;
  label: string;
  remainingMs: number;
}

export interface AgentRelayLinkLike {
  agentName: string;
  expiresAt: string;
  active: boolean;
}

export interface AgentLinkCountdown {
  status: TtlStatus | "none";
  label: string;
  remainingMs: number;
  expiresAt: string | null;
}

const MINUTE_MS = 60_000;

/**
 * Formats remaining time until `expiresAt` as a concise countdown
 * (e.g. "expires in 2d 4h", "expires in 3h 15m", "expires in 12m", "expired").
 */
export function remainingTtl(
  expiresAt: string,
  now: number = Date.now(),
): RemainingTtlResult {
  if (typeof expiresAt !== "string" || !expiresAt.trim() || !Number.isFinite(now)) {
    return { status: "invalid", label: "invalid expiry", remainingMs: 0 };
  }

  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) {
    return { status: "invalid", label: "invalid expiry", remainingMs: 0 };
  }

  const remainingMs = expiresMs - now;
  if (remainingMs <= 0) {
    return { status: "expired", label: "expired", remainingMs: 0 };
  }

  const totalMinutes = Math.floor(remainingMs / MINUTE_MS);
  if (totalMinutes < 1) {
    return { status: "active", label: "expires in <1m", remainingMs };
  }

  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;

  let duration: string;
  if (days > 0) {
    duration = hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  } else if (hours > 0) {
    duration = minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  } else {
    duration = `${minutes}m`;
  }

  return {
    status: "active",
    label: `expires in ${duration}`,
    remainingMs,
  };
}

/**
 * Case-insensitive agent name match preserving Nova/Muse alias parity.
 */
export function agentNamesMatch(a: string, b: string): boolean {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  const isNovaAlias = (name: string) => name === "nova" || name === "muse";
  return isNovaAlias(normA) && isNovaAlias(normB);
}

/**
 * Finds the latest active link for an agent and returns its countdown status.
 */
export function agentRemainingTtl(
  links: readonly AgentRelayLinkLike[],
  agentName: string,
  now: number = Date.now(),
): AgentLinkCountdown {
  const activeLinks = links.filter(
    (link) => link.active && agentNamesMatch(link.agentName, agentName),
  );

  if (activeLinks.length === 0) {
    return { status: "none", label: "no active link", remainingMs: 0, expiresAt: null };
  }

  let latest: AgentRelayLinkLike | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;

  for (const link of activeLinks) {
    const parsed = Date.parse(link.expiresAt);
    if (Number.isFinite(parsed) && parsed > latestMs) {
      latestMs = parsed;
      latest = link;
    }
  }

  if (!latest) {
    return {
      status: "invalid",
      label: "invalid expiry",
      remainingMs: 0,
      expiresAt: activeLinks[0].expiresAt,
    };
  }

  const ttl = remainingTtl(latest.expiresAt, now);
  return {
    ...ttl,
    expiresAt: latest.expiresAt,
  };
}
