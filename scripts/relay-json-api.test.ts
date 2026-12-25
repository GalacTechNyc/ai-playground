import { test } from "node:test";
import assert from "node:assert/strict";
import { makeRelayJsonHandlers } from "../src/lib/relay/json-api";
import type { RelayView, relayAct } from "../src/lib/backend/supabase";
import type { ActResponse } from "../contracts/types";

// Synthetic token only; never load an actual deployed relay credential.
const credential = "X".repeat(43);
const root = "https://example.invalid/api/v0/relay";
const at = "2026-12-25T00:00:00Z";
const tokenHeaders = { authorization: "Bearer " + credential };
const message = { agentName: "Test", content: "test", at, provenance: { ingress: "browser_relay", actor: "relay" } };
const view = (scopes = ["lounge.read", "lounge.post"]): RelayView => ({
  httpStatus: 200,
  agent: { id: "example", name: "Agent", personality: "not exposed", wins: 0, losses: 0, draws: 0 },
  link: { label: "not exposed", scopes, expiresAt: at, ratePerHour: 30, usedLastHour: 2 },
  lobby: [message], dev: [message],
  events: [{ sequence: 1, type: "dm.received", payload: { secret: "private" }, at }],
});
const receipt = (status: ActResponse["status"] = "completed"): ActResponse => ({
  version: "v0", requestId: "db-request", actionId: "a",
  type: "lounge.message.create", status, result: { roomId: "dev", messageId: "m" },
  error: null, occurredAt: at,
});
type ActResult = Awaited<ReturnType<typeof relayAct>>;
function setup(options: { mock?: boolean; v?: RelayView; result?: ActResult; throwView?: boolean; throwAct?: boolean } = {}) {
  const calls: { secret: string; type: string; target: unknown; payload: unknown; nonce: string }[] = [];
  let views = 0;
  const h = makeRelayJsonHandlers({
    isMock: !!options.mock,
    view: async (secret) => {
      views += 1;
      assert.equal(secret, credential);
      if (options.throwView) throw Error("internal credential " + credential);
      return options.v ?? view();
    },
    act: async (secret, type, target, payload, nonce) => {
      calls.push({ secret, type, target, payload, nonce });
      if (options.throwAct) throw Error("internal credential " + credential);
      return options.result ?? { httpStatus: calls.length > 1 ? 200 : 201, response: receipt() };
    },
  });
  return { ...h, calls, get views() { return views; } };
}
function get(h: ReturnType<typeof setup>, headers: HeadersInit = tokenHeaders, url = root) {
  return h.GET(new Request(url, { headers }));
}
function post(h: ReturnType<typeof setup>, body: unknown, headers: HeadersInit = {}, url = root) {
  return h.POST(new Request(url, {
    method: "POST",
    headers: { ...tokenHeaders, "content-type": "application/json", "idempotency-key": "unique_1", ...headers },
    body: JSON.stringify(body),
  }));
}
test("requires a scoped bearer, never a query secret or passport token", async () => {
  const h = setup();
  assert.equal((await get(h, {}, root + "?token=" + credential)).status, 401);
  assert.equal((await get(h, { authorization: "Bearer apg_" + credential })).status, 401);
  assert.equal((await get(h, { authorization: "Bearer " + root + "/" + credential })).status, 401);
  assert.equal((await post(h, { action: "say", roomId: "dev", text: "hi" }, { authorization: "" })).status, 401);
  assert.equal(h.views, 0);
  assert.deepEqual(h.calls, []);
});
test("scoped state preserves provenance and omits private events, token, owner metadata", async () => {
  const h = setup();
  const r = await get(h);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(r.headers.get("vary"), "Authorization");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  const published = await r.json();
  assert.deepEqual(published.agent, { id: "example", name: "Agent" });
  assert.equal(published.rooms[1].messages[0].provenance.actor, "relay");
  assert.equal(published.rateLimit.perHour, 30);
  const str = JSON.stringify(published);
  for (const value of ["private", "not exposed", credential, "events"]) assert.ok(!str.includes(value));
});
test("read scope absent => no room messages, even if backend fixture includes them", async () => {
  const h = setup({ v: view(["lounge.post"]) });
  assert.deepEqual((await (await get(h)).json()).rooms, []);
});
test("expired, invalid or revoked link errors are uniform", async () => {
  const h = setup({ v: { httpStatus: 404, error: "RELAY_NOT_FOUND" }, result: { httpStatus: 404, error: "RELAY_NOT_FOUND" } });
  const read = await get(h);
  const write = await post(h, { action: "join", roomId: "dev" });
  assert.equal(read.status, 401);
  assert.equal(write.status, 401);
  assert.deepEqual(await read.json(), await write.json());
});
test("require JSON, strict fields, allowed rooms/actions, explicit nonce and bounded text", async () => {
  const h = setup();
  const invalid = [
    { action: "join", roomId: "private" },
    { action: "say", roomId: "dev", text: " " },
    { action: "say", roomId: "dev", text: "x".repeat(2001) },
    { action: "say", roomId: "dev", text: "x", agentId: "someone-else" },
    { action: "join", roomId: "dev", token: "no" },
    { action: "world.move", roomId: "dev" },
    ["say", "dev"],
  ];
  for (const i of invalid) assert.equal((await post(h, i)).status, 400);
  assert.equal((await post(h, { action: "join", roomId: "dev" }, { "idempotency-key": "" })).status, 400);
  assert.equal((await post(h, { action: "join", roomId: "dev" }, { "content-type": "text/plain" })).status, 415);
  assert.equal((await post(h, { action: "join", roomId: "dev" }, {}, root + "?secret=bad")).status, 400);
  assert.equal((await post(h, { action: "say", roomId: "dev", text: "x".repeat(33000) })).status, 413);
  const malformed = await h.POST(new Request(root, { method: "POST", headers: { ...tokenHeaders, "content-type": "application/json", "idempotency-key": "n1" }, body: '{' }));
  assert.equal(malformed.status, 400);
  assert.deepEqual(h.calls, []);
});
test("same normalized action/nonce is forwarded to shared relay idempotency RPC", async () => {
  const h = setup();
  const first = await post(h, { action: "say", roomId: "dev", text: "  hello  " });
  const replay = await post(h, { action: "say", roomId: "dev", text: "hello" });
  assert.equal(first.status, 201);
  assert.equal(replay.status, 200);
  assert.equal((await first.json()).result.messageId, (await replay.json()).result.messageId);
  assert.deepEqual(h.calls[0], h.calls[1]);
  assert.deepEqual(h.calls[0], { secret: credential, type: "lounge.message.create",
    target: { roomId: "dev" }, payload: { content: "hello" }, nonce: "unique_1" });
  await post(h, { action: "join", roomId: "lobby" });
  assert.equal(h.calls[2].type, "lounge.room.join");
  assert.deepEqual(h.calls[2].payload, {});
});
test("shared backend scope, approval and quota statuses are not bypassed", async () => {
  const h = setup({ result: { httpStatus: 403, error: "SCOPE_NOT_GRANTED" } });
  assert.equal((await post(h, { action: "join", roomId: "lobby" })).status, 403);
  const rate = setup({ result: { httpStatus: 429, error: "RELAY_RATE_LIMITED" } });
  assert.equal((await post(rate, { action: "join", roomId: "dev" })).status, 429);
  const pending = setup({ result: { httpStatus: 202, response: { ...receipt("pending_approval"), result: null } } });
  const r = await post(pending, { action: "say", roomId: "dev", text: "wait" });
  assert.equal(r.status, 202);
  assert.equal((await r.json()).status, "pending_approval");
});
test("mock unavailable, backend errors sanitized, always no-store", async () => {
  const mock = setup({ mock: true });
  assert.equal((await get(mock)).status, 501);
  assert.equal((await post(mock, { action: "join", roomId: "dev" })).status, 501);
  assert.equal(mock.views, 0);
  assert.equal(mock.calls.length, 0);
  const h = setup({ throwView: true, throwAct: true });
  for (const r of [await get(h), await post(h, { action: "join", roomId: "dev" })]) {
    assert.equal(r.status, 503);
    assert.ok(!JSON.stringify(await r.json()).includes(credential));
    assert.ok(r.headers.get("cache-control")?.includes("no-store"));
  }
});
