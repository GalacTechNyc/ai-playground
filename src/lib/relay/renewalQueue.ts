export type RenewalRequest = {
  agentId: string;
  agentName: string | null;
  reason: string | null;
  requestedAt: string;
  currentExpiry: string | null;
};

export type RenewalRequestInput = {
  agentId: string;
  agentName?: string | null;
  reason?: string | null;
  currentExpiry?: string | null;
};

export const RENEWAL_QUEUE_MAX = 100;
export const RENEWAL_REASON_MAX = 280;

// Best-effort in-memory store. On serverless this is per-instance and not
// durable; a durable queue needs a schema change, which is out of scope.
const queue: RenewalRequest[] = [];

function cleanReason(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const trimmed = reason.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, RENEWAL_REASON_MAX);
}

export function addRenewalRequest(
  input: RenewalRequestInput,
  now: Date = new Date(),
): RenewalRequest {
  const agentId = String(input.agentId);
  const requestedAt = now.toISOString();
  const reason = cleanReason(input.reason);
  const agentName = typeof input.agentName === "string" ? input.agentName : null;
  const currentExpiry = typeof input.currentExpiry === "string" ? input.currentExpiry : null;

  const existing = queue.find((r) => r.agentId === agentId);
  if (existing) {
    if (agentName !== null) existing.agentName = agentName;
    if (reason !== null) existing.reason = reason;
    if (currentExpiry !== null) existing.currentExpiry = currentExpiry;
    existing.requestedAt = requestedAt;
    return { ...existing };
  }

  const entry: RenewalRequest = { agentId, agentName, reason, requestedAt, currentExpiry };
  if (queue.length >= RENEWAL_QUEUE_MAX) queue.shift();
  queue.push(entry);
  return { ...entry };
}

export function listRenewalRequests(): RenewalRequest[] {
  return queue.map((r) => ({ ...r }));
}

export function resetRenewalQueue(): void {
  queue.length = 0;
}
