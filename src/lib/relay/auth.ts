export type RelaySecretSource = "path" | "authorization" | "header";

export interface RelaySecretResolution {
  secret: string | null;
  source: RelaySecretSource | null;
}

/**
 * Matches the database constraint on `apg_private.relay_link`
 * (43-128 URL-safe base64 / alphanumeric characters).
 */
export const RELAY_SECRET_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;

/**
 * Agent API tokens use the `apg_` prefix. Rejecting this prefix on ambiguous
 * `Authorization: Bearer` headers prevents agent tokens from being mistaken
 * for relay secrets, while explicit `Relay`, `X-Relay-Secret`, and path
 * channels pass regex-valid values through to `relayView`.
 */
export const AGENT_TOKEN_PREFIX = "apg_";

export function isValidRelaySecret(value: string | null | undefined): value is string {
  if (typeof value !== "string") return false;
  return RELAY_SECRET_PATTERN.test(value);
}

/**
 * Parses a relay secret from an `Authorization` header value.
 * Accepts `Bearer <secret>` or `Relay <secret>` (case-insensitive scheme).
 * Rejects `apg_*` agent tokens on ambiguous `Bearer` headers and rejects malformed secrets.
 */
export function relaySecretFromAuthorization(value: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  const match = /^(Bearer|Relay)\s+(\S+)$/i.exec(trimmed);
  if (!match) return null;

  const scheme = match[1].toLowerCase();
  const candidate = match[2];
  if (scheme === "bearer" && candidate.startsWith(AGENT_TOKEN_PREFIX)) return null;
  return isValidRelaySecret(candidate) ? candidate : null;
}

/**
 * Resolves a relay secret from a request with strict precedence:
 * 1. Explicit `pathSecret` (preserves existing `/relay/<secret>/...` links)
 * 2. `Authorization: Bearer <secret>` or `Authorization: Relay <secret>`
 * 3. `X-Relay-Secret: <secret>`
 *
 * Never reads secrets from the URL query string and never logs secret values.
 */
export function relaySecretFromRequest(
  req: Request,
  pathSecret?: string | null,
): RelaySecretResolution {
  if (isValidRelaySecret(pathSecret)) {
    return { secret: pathSecret, source: "path" };
  }

  const fromAuth = relaySecretFromAuthorization(req.headers.get("authorization"));
  if (fromAuth) {
    return { secret: fromAuth, source: "authorization" };
  }

  const rawHeader = req.headers.get("x-relay-secret");
  const fromHeader = typeof rawHeader === "string" ? rawHeader.trim() : null;
  if (isValidRelaySecret(fromHeader)) {
    return { secret: fromHeader, source: "header" };
  }

  return { secret: null, source: null };
}
