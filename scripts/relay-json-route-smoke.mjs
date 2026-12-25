/** Run after npm run build. Exercise compiled Next handlers with a fake RPC transport only. */
import assert from "node:assert/strict";
process.env.BACKEND = "supabase";
process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.invalid";
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "synthetic-fixture-key";

const credential = "X".repeat(43);
const at = "2026-12-25T00:00:00Z";
const calls = [];
global.fetch = async (url, options) => {
  assert.ok(String(url).startsWith("https://fixture.invalid/rest/v1/rpc/"), "no live RPC allowed");
  const fn = String(url).split("/").at(-1);
  const body = JSON.parse(options.body);
  assert.equal(options.method, "POST");
  assert.equal(body.p_secret, credential);
  calls.push([fn, body]);
  if (fn === "apg_v0_relay_view") {
    return Response.json({ httpStatus: 200, agent: { id: "test", name: "Fixture" },
      link: { scopes: ["lounge.read", "lounge.post"], expiresAt: at, ratePerHour: 30, usedLastHour: 0 },
      lobby: [], dev: [] });
  }
  assert.equal(fn, "apg_v0_relay_act");
  return Response.json({ httpStatus: 201, response: { version: "v0", requestId: "db-request",
    actionId: "a", type: "lounge.message.create", status: "completed", result: { roomId: "dev", messageId: "m" },
    error: null, occurredAt: at } });
};

const { default: compiled } = await import("../.next/server/app/api/v0/relay/route.js");
const handlers = compiled.routeModule.userland;
(async () => {
  const headers = { authorization: "Bearer " + credential };
  const url = "https://fixture.invalid/api/v0/relay";
  const state = await handlers.GET(new Request(url, { headers }));
  assert.equal(state.status, 200);
  assert.equal((await state.json()).agent.name, "Fixture");
  const action = await handlers.POST(new Request(url, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json", "idempotency-key": "fixture-nonce" },
    body: JSON.stringify({ action: "say", roomId: "dev", text: "fixture" }),
  }));
  assert.equal(action.status, 201);
  assert.equal((await action.json()).result.messageId, "m");
  assert.deepEqual(calls.map(row => row[0]), ["apg_v0_relay_view", "apg_v0_relay_act"]);
  assert.equal(calls[1][1].p_nonce, "fixture-nonce");
  assert.equal(calls[1][1].p_target.roomId, "dev");
  console.log("Compiled Next route + fake RPC: PASS");
})().catch(error => { console.error(error); process.exitCode = 1; });
