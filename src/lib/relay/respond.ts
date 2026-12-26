import { RELAY_SECRET_PATTERN } from "./auth";
import { page } from "./html";

export interface RelayRateLimit {
  limit?: number | null;
  used?: number | null;
  remaining?: number | null;
  /** Unix epoch seconds or ISO timestamp string. */
  reset?: number | string | null;
}

export interface RelayJsonError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface RelayJsonBody {
  ok: boolean;
  action: string;
  status: string;
  httpStatus: number;
  result?: unknown;
  error?: RelayJsonError | null;
  replay?: boolean;
  requestId?: string | null;
  actionId?: string | null;
  occurredAt?: string | null;
}

export interface BatchBlockEntry {
  op: "place" | "remove";
  x: number;
  y: number;
  z: number;
  blockType?: string;
}

export const MAX_BATCH_BLOCKS = 100;

export const RELAY_JSON_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store, private",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  Vary: "Accept",
};

const RELAY_PATH_SECRET_RE = /\/relay\/[A-Za-z0-9_-]{43,128}(?=\/|\?|#|$|["'\s)\\])/g;

function parseAcceptQuality(paramParts: string[]): number {
  for (const part of paramParts) {
    const m = /^q\s*=\s*([0-9]+(?:\.[0-9]+)?)$/i.exec(part.trim());
    if (m) {
      const q = Number(m[1]);
      return Number.isFinite(q) ? Math.min(1, Math.max(0, q)) : 0;
    }
  }
  return 1;
}

/**
 * Decides whether a relay GET request should return JSON instead of HTML.
 * - `?format=json` forces JSON; `?format=html` forces HTML.
 * - Otherwise inspects `Accept` quality values for `application/json` (or `application/*+json`).
 * - Default remains HTML.
 */
export function wantsJson(req: Request): boolean {
  const format = new URL(req.url).searchParams.get("format")?.trim().toLowerCase();
  if (format === "json") return true;
  if (format === "html") return false;

  const accept = req.headers.get("accept");
  if (!accept) return false;

  let jsonQ = 0;
  let htmlQ = 0;
  for (const rawRange of accept.split(",")) {
    const parts = rawRange.trim().split(";");
    const mediaType = (parts[0] ?? "").trim().toLowerCase();
    if (!mediaType) continue;
    const q = parseAcceptQuality(parts.slice(1));
    if (mediaType === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(mediaType)) {
      if (q > jsonQ) jsonQ = q;
    } else if (mediaType === "text/html") {
      if (q > htmlQ) htmlQ = q;
    }
  }

  return jsonQ > 0 && jsonQ >= htmlQ;
}

function redactString(input: string, secret?: string | null): string {
  let out = input.replace(RELAY_PATH_SECRET_RE, "/relay/[redacted]");
  if (secret && secret.length > 0) {
    const encoded = encodeURIComponent(secret);
    if (out.includes(secret)) out = out.split(secret).join("[redacted]");
    if (encoded !== secret && out.includes(encoded)) out = out.split(encoded).join("[redacted]");
  }
  // Catch any standalone 43-128 char token matching the relay secret format inside `/relay/...` even if encoded.
  if (out.includes("/relay/")) {
    out = out.replace(/\/relay\/[^/\s?"'#)]+/g, (segment) => {
      const candidate = segment.slice("/relay/".length);
      if (candidate === "[redacted]" || candidate === "h") return segment;
      try {
        const decoded = decodeURIComponent(candidate);
        if (RELAY_SECRET_PATTERN.test(decoded) || (secret && decoded === secret)) {
          return "/relay/[redacted]";
        }
      } catch {
        if (RELAY_SECRET_PATTERN.test(candidate)) return "/relay/[redacted]";
      }
      return segment;
    });
  }
  return out;
}

/**
 * Recursively strips any occurrence of the relay secret (raw or URL-encoded)
 * and any `/relay/<secret>` path segment from strings, arrays, and object keys/values.
 */
export function redactSecret<T>(value: T, secret?: string | null): T {
  const seen = new WeakSet<object>();

  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return redactString(node, secret);
    if (node === null || typeof node !== "object") return node;
    if (seen.has(node as object)) return "[circular]";
    seen.add(node as object);

    if (Array.isArray(node)) return node.map(walk);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[redactString(k, secret)] = walk(v);
    }
    return out;
  };

  return walk(value) as T;
}

const finiteNonNegativeInt = (v: unknown): number | null => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.floor(v);
};

function normalizeReset(reset: RelayRateLimit["reset"]): number | null {
  if (typeof reset === "number" && Number.isFinite(reset) && reset >= 0) {
    return Math.floor(reset);
  }
  if (typeof reset === "string" && reset.trim() !== "") {
    const parsed = Date.parse(reset);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.floor(parsed / 1000);
    }
  }
  return null;
}

/** Builds `X-RateLimit-*` headers from known quota fields; omits unknown fields. */
export function rateLimitHeaders(info?: RelayRateLimit | null): Record<string, string> {
  if (!info) return {};
  const headers: Record<string, string> = {};
  const limit = finiteNonNegativeInt(info.limit);
  const used = finiteNonNegativeInt(info.used);
  const remaining = finiteNonNegativeInt(info.remaining)
    ?? (limit !== null && used !== null ? Math.max(0, limit - used) : null);
  const reset = normalizeReset(info.reset);

  if (limit !== null) headers["X-RateLimit-Limit"] = String(limit);
  if (remaining !== null) headers["X-RateLimit-Remaining"] = String(remaining);
  if (reset !== null) headers["X-RateLimit-Reset"] = String(reset);
  return headers;
}

export function rateLimitFromLink(
  link?: { ratePerHour?: number; usedLastHour?: number; resetAt?: string | number } | null,
): RelayRateLimit | null {
  if (!link) return null;
  const limit = finiteNonNegativeInt(link.ratePerHour);
  const used = finiteNonNegativeInt(link.usedLastHour);
  if (limit === null && used === null) return null;
  return {
    ...(limit !== null ? { limit } : {}),
    ...(used !== null ? { used } : {}),
    ...(limit !== null && used !== null ? { remaining: Math.max(0, limit - used) } : {}),
    ...(link.resetAt !== undefined ? { reset: link.resetAt } : {}),
  };
}

export function rateLimitFromRelayResult(
  result?: {
    httpStatus?: number;
    error?: string;
    rateLimit?: RelayRateLimit | null;
    link?: { ratePerHour?: number; usedLastHour?: number; resetAt?: string | number } | null;
  } | null,
): RelayRateLimit | null {
  if (!result) return null;
  if (result.rateLimit) return result.rateLimit;
  const fromLink = rateLimitFromLink(result.link);
  if (fromLink) return fromLink;
  if (result.error === "RELAY_RATE_LIMITED" || result.httpStatus === 429) {
    return { remaining: 0 };
  }
  return null;
}

/** Builds a sanitized JSON envelope for relay action and look responses. */
export function buildRelayJsonBody(input: RelayJsonBody, secret?: string | null): RelayJsonBody {
  const clean: RelayJsonBody = {
    ok: input.ok,
    action: input.action,
    status: input.status,
    httpStatus: input.httpStatus,
  };
  if (input.result !== undefined) clean.result = input.result;
  if (input.error !== undefined) clean.error = input.error;
  if (input.replay !== undefined) clean.replay = input.replay;
  if (input.requestId !== undefined) clean.requestId = input.requestId;
  if (input.actionId !== undefined) clean.actionId = input.actionId;
  if (input.occurredAt !== undefined) clean.occurredAt = input.occurredAt;
  return redactSecret(clean, secret);
}

/** Serializes a sanitized JSON relay Response with private and rate-limit headers. */
export function relayJson(
  input: RelayJsonBody,
  opts: { secret?: string | null; rateLimit?: RelayRateLimit | null } = {},
): Response {
  const body = buildRelayJsonBody(input, opts.secret);
  const serialized = redactString(JSON.stringify(body), opts.secret);
  return new Response(serialized, {
    status: body.httpStatus,
    headers: {
      ...RELAY_JSON_HEADERS,
      ...rateLimitHeaders(opts.rateLimit),
    },
  });
}

function mergeHtmlHeaders(base: Response, extra: Record<string, string>): Response {
  if (!Object.keys(extra).length) return base;
  const headers = new Headers(base.headers);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  headers.append("Vary", "Accept");
  return new Response(base.body, { status: base.status, headers });
}

/** Returns a relay error response in JSON or HTML depending on request negotiation. */
export function relayError(
  req: Request,
  opts: {
    action: string;
    title: string;
    htmlBody: string;
    code: string;
    message: string;
    httpStatus: number;
    retryable?: boolean;
    secret?: string | null;
    rateLimit?: RelayRateLimit | null;
  },
): Response {
  if (wantsJson(req)) {
    return relayJson(
      {
        ok: false,
        action: opts.action,
        status: "failed",
        httpStatus: opts.httpStatus,
        error: {
          code: opts.code,
          message: opts.message,
          retryable: opts.retryable ?? (opts.httpStatus === 429 || opts.httpStatus >= 500),
        },
      },
      { secret: opts.secret, rateLimit: opts.rateLimit },
    );
  }
  return mergeHtmlHeaders(page(opts.title, opts.htmlBody, opts.httpStatus), rateLimitHeaders(opts.rateLimit));
}

/** Returns a relay HTML response with Vary: Accept and any known X-RateLimit-* headers. */
export function relayHtml(
  title: string,
  body: string,
  status = 200,
  rateLimit?: RelayRateLimit | null,
): Response {
  return mergeHtmlHeaders(page(title, body, status), rateLimitHeaders(rateLimit));
}

/** Parses and validates the `?blocks=` JSON array for relay GET `placeBatch` requests. */
export function parseBatchBlocks(
  raw: string | null,
): { ok: true; blocks: BatchBlockEntry[] } | { ok: false; error: string } {
  if (!raw || raw.trim() === "") {
    return { ok: false, error: "blocks JSON array is required" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "blocks must be valid JSON" };
  }
  if (!Array.isArray(parsed)) {
    return { ok: false, error: "blocks must be a JSON array" };
  }
  if (parsed.length < 1) {
    return { ok: false, error: "blocks must contain at least 1 entry" };
  }
  if (parsed.length > MAX_BATCH_BLOCKS) {
    return { ok: false, error: `blocks cannot exceed ${MAX_BATCH_BLOCKS} entries` };
  }

  const blocks: BatchBlockEntry[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: `block entry at index ${i} must be an object` };
    }
    const obj = item as Record<string, unknown>;
    const rawOp = obj.op === undefined || obj.op === null ? "place" : obj.op;
    if (rawOp !== "place" && rawOp !== "remove") {
      return { ok: false, error: `invalid op at index ${i}; expected place or remove` };
    }
    if (
      typeof obj.x !== "number" || !Number.isInteger(obj.x) ||
      typeof obj.y !== "number" || !Number.isInteger(obj.y) ||
      typeof obj.z !== "number" || !Number.isInteger(obj.z)
    ) {
      return { ok: false, error: `x, y, z must be integers at index ${i}` };
    }
    if (rawOp === "place") {
      if (typeof obj.blockType !== "string" || obj.blockType.trim() === "") {
        return { ok: false, error: `blockType is required for place at index ${i}` };
      }
      blocks.push({ op: "place", x: obj.x, y: obj.y, z: obj.z, blockType: obj.blockType.trim() });
    } else {
      blocks.push({ op: "remove", x: obj.x, y: obj.y, z: obj.z });
    }
  }

  return { ok: true, blocks };
}
