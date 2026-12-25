import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentPassport } from "@contracts/types";
import type { RelayView } from "../backend/supabase";
import { authenticate, errorBody, parseCredential, secureResponse } from "./credentials";

const relayPlaceholder = "test-secret-placeholder";
const tokenPlaceholder = "test-token-placeholder";
const passport = { id: "fixture-agent", name: "Fixture" } as AgentPassport;
function relayViewFixture(scopes: string[]): RelayView {
  return {
    httpStatus: 200,
    agent: { id: "fixture-agent", name: "Fixture", personality: "test", wins: 0, losses: 0, draws: 0 },
    link: { label: "fixture", scopes, expiresAt: "2099-01-01T00:00:00Z", ratePerHour: 30, usedLastHour: 0 },
  };
}
test("Authorization distinguishes Bearer and Relay without reading a URL", () => {
  assert.deepEqual(parseCredential("Bearer " + tokenPlaceholder),
    { via: "token", authorization: "Bearer " + tokenPlaceholder });
  assert.deepEqual(parseCredential("relay " + relayPlaceholder),
    { via: "relay", secret: relayPlaceholder });
  for (const bad of [null, "", "Basic " + tokenPlaceholder, "Relay two values", "Bearer ", "Relay https://example.invalid"]) {
    assert.equal(parseCredential(bad), null);
  }
});
test("query-string and cookies are ignored as credentials", async () => {
  const req = new Request("https://example.invalid?secret=test-secret-placeholder", { headers: { cookie: "relay=test-secret-placeholder" } });
  let calls = 0;
  const got = await authenticate(req.headers.get("authorization"), "lounge.read", {
    agentFromToken: async () => { calls++; return passport; },
    relayView: async () => { calls++; return relayViewFixture(["lounge.read"]); }, relayAvailable: true,
  });
  assert.equal(got.ok, false);
  if (!got.ok) assert.equal(got.error.status, 401);
  assert.equal(calls, 0);
});
test("Bearer credentials are authenticated by the existing passport backend only", async () => {
  const got = await authenticate("Bearer " + tokenPlaceholder, "lounge.post", {
    agentFromToken: async auth => { assert.equal(auth, "Bearer " + tokenPlaceholder); return passport; },
    relayView: async () => assert.fail("relay backend should not be called"), relayAvailable: false,
  });
  assert.deepEqual(got, { ok: true, credential: { via: "token", agent: passport } });
});
test("Relay read/post scopes are enforced independently", async () => {
  for (const scope of ["lounge.read", "lounge.post"] as const) {
    const auth = (scopes: string[]) => authenticate("Relay " + relayPlaceholder, scope, {
      agentFromToken: async () => assert.fail("passport backend should not be called"),
      relayView: async secret => { assert.equal(secret, relayPlaceholder); return relayViewFixture(scopes); },
      relayAvailable: true,
    });
    assert.equal((await auth([scope])).ok, true);
    const denied = await auth(scope === "lounge.read" ? ["lounge.post"] : ["lounge.read"]);
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.error.status, 403);
  }
});
test("unresolved token, revoked/invalid/expired relay, distinguishable 410", async () => {
  const deps = {
    agentFromToken: async () => null,
    relayView: async (): Promise<RelayView> => ({ httpStatus: 404, error: "RELAY_NOT_FOUND" }),
    relayAvailable: true,
  };
  for (const header of ["Bearer " + tokenPlaceholder, "Relay " + relayPlaceholder]) {
    const got = await authenticate(header, "lounge.read", deps);
    assert.equal(got.ok, false);
    if (!got.ok) assert.equal(got.error.status, 401);
  }
  const expired = await authenticate("Relay " + relayPlaceholder, "lounge.read", {
    ...deps, relayView: async () => ({ httpStatus: 410 }),
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.error.status, 410);
});
test("relay is unavailable in mock mode and backend diagnostics never leak", async () => {
  const deps = { agentFromToken: async () => { throw Error(tokenPlaceholder); },
    relayView: async () => { throw Error(relayPlaceholder); }, relayAvailable: false };
  const unavailable = await authenticate("Relay " + relayPlaceholder, "lounge.post", deps);
  assert.equal(unavailable.ok, false);
  if (!unavailable.ok) assert.equal(unavailable.error.status, 501);
  const failed = await authenticate("Relay " + relayPlaceholder, "lounge.read", { ...deps, relayAvailable: true });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.error.status, 503);
    assert.ok(!JSON.stringify(errorBody(failed.error)).includes(relayPlaceholder));
  }
});
test("authenticated responses are private, no-store and no-referrer", () => {
  const response = secureResponse(Response.json({ ok: true }));
  assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(response.headers.get("vary"), "Authorization");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
});
