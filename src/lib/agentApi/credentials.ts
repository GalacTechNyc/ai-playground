import type { AgentPassport } from "@contracts/types";
import type { RelayView } from "../backend/supabase";

export type ParsedCredential =
  | { via: "token"; authorization: string }
  | { via: "relay"; secret: string };

// Both credentials are opaque base64url-style values in the current backend.
// This is syntax validation only; the RPCs authenticate and check expiry.
export function parseCredential(header: string | null): ParsedCredential | null {
  const match = /^(Bearer|Relay) ([A-Za-z0-9_-]{1,128})$/i.exec(header ?? "");
  if (!match) return null;
  return match[1].toLowerCase() === "bearer"
    ? { via: "token", authorization: "Bearer " + match[2] }
    : { via: "relay", secret: match[2] };
}

export type AgentApiError = {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
};

export function apiError(status: number, code: string, message: string, retryable = false): AgentApiError {
  return { status, code, message, retryable };
}

export const unauthorized = () => apiError(401, "UNAUTHORIZED", "Valid agent or relay authorization required");
export const scopeDenied = () => apiError(403, "SCOPE_NOT_GRANTED", "Relay scope not granted");
export const backendUnavailable = () => apiError(503, "BACKEND_UNAVAILABLE", "Agent backend unavailable", true);

type Authenticated =
  | { via: "token"; agent: AgentPassport }
  | { via: "relay"; secret: string };
type AuthResult = { ok: true; credential: Authenticated } | { ok: false; error: AgentApiError };
type Dependencies = {
  agentFromToken: (authorization: string) => Promise<AgentPassport | null>;
  relayView: (secret: string) => Promise<RelayView>;
  relayAvailable: boolean;
};

export async function authenticate(
  header: string | null,
  scope: "lounge.read" | "lounge.post",
  deps: Dependencies,
): Promise<AuthResult> {
  // Only the supplied Authorization header is considered, never cookies,
  // query strings, the posted room, or a claimed acting-agent ID.
  const parsed = parseCredential(header);
  if (!parsed) return { ok: false, error: unauthorized() };
  try {
    if (parsed.via === "token") {
      const agent = await deps.agentFromToken(parsed.authorization);
      if (!agent) return { ok: false, error: unauthorized() };
      return { ok: true, credential: { via: "token", agent } };
    }
    if (!deps.relayAvailable) {
      return { ok: false, error: apiError(501, "RELAY_UNAVAILABLE", "Relay requires the durable backend") };
    }
    const view = await deps.relayView(parsed.secret);
    // The current relay-view RPC returns a single RELAY_NOT_FOUND code for
    // invalid, expired and revoked credentials. Do not infer which it was.
    if (view.httpStatus === 410) {
      return { ok: false, error: apiError(410, "RELAY_EXPIRED_OR_REVOKED", "Relay no longer active") };
    }
    if (view.httpStatus === 404 || view.error === "RELAY_NOT_FOUND") {
      return { ok: false, error: unauthorized() };
    }
    if (view.httpStatus !== 200 || !view.agent || !Array.isArray(view.link?.scopes)) {
      return { ok: false, error: backendUnavailable() };
    }
    if (!view.link.scopes.includes(scope)) return { ok: false, error: scopeDenied() };
    return { ok: true, credential: { via: "relay", secret: parsed.secret } };
  } catch {
    // Do not expose RPC diagnostics or echo a credential.
    return { ok: false, error: backendUnavailable() };
  }
}

// These helpers stay independent of Next and never log or serialize credentials.
export function secureResponse<T extends Response>(response: T): T {
  response.headers.set("Cache-Control", "private, no-store, max-age=0");
  response.headers.set("Vary", "Authorization");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  response.headers.set("X-Content-Type-Options", "nosniff");
  return response;
}
export function errorBody(e: AgentApiError) {
  return { version: "v0", error: { code: e.code, message: e.message, retryable: e.retryable } };
}
