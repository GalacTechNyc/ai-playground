import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_LIMIT, MAX_LIMIT, findRoom, freshNonce, readPostJson, tokenRequestId, validNonce, validRoomId, validatePostBody, validateReadQuery } from "./validate";

test("message text is required, nonblank, and trimmed", () => {
  for (const body of [null, [], {}, { text: "" }, { text: " \n " }, { text: 42 }]) {
    assert.equal(validatePostBody(body).ok, false);
  }
  assert.deepEqual(validatePostBody({ text: "  hello crew \n" }), { ok: true, value: { text: "hello crew" } });
});
test("message length is bounded by Unicode code points without truncating", () => {
  assert.equal(validatePostBody({ text: "x".repeat(2000) }).ok, true);
  assert.equal(validatePostBody({ text: "x".repeat(2001) }).ok, false);
  assert.equal(validatePostBody({ text: "🌟".repeat(2000) }).ok, true);
  assert.equal(validatePostBody({ text: "🌟".repeat(2001) }).ok, false);
  assert.equal(validatePostBody({ text: "bad\u0000text" }).ok, false);
});
test("nonce is optional, bounded, and restricted to the shared RPC alphabet", () => {
  assert.deepEqual(validatePostBody({ text: "hi", nonce: "nonce_123-A" }),
    { ok: true, value: { text: "hi", nonce: "nonce_123-A" } });
  for (const nonce of ["", "bad nonce", "!", "x".repeat(65), null, 2]) {
    assert.equal(validatePostBody({ text: "hi", nonce }).ok, false);
  }
  assert.equal(validNonce("a".repeat(64)), true);
  assert.equal(validNonce(freshNonce()), true);
});
test("extra fields cannot claim identity, scope or action provenance", () => {
  for (const key of ["agentId", "scope", "provenance", "roomId", "action"]) {
    assert.equal(validatePostBody({ text: "hi", [key]: "fake" }).ok, false);
  }
});
test("room IDs are validated independently from backend room existence", () => {
  for (const value of ["lobby", "dev", "room-17"]) assert.equal(validRoomId(value), true);
  for (const value of ["", "bad/room", "../dev", "a".repeat(65), null]) assert.equal(validRoomId(value), false);
  const rooms = [{ id: "lobby" }, { id: "dev" }];
  assert.equal(findRoom(rooms, "dev"), rooms[1]);
  assert.equal(findRoom(rooms, "unknown"), undefined);
});
test("read query defaults, limits and date filtering", () => {
  assert.deepEqual(validateReadQuery(new URLSearchParams()), { ok: true, value: { limit: DEFAULT_LIMIT } });
  const after = "2026-12-25T01:02:03.123456Z";
  assert.deepEqual(validateReadQuery(new URLSearchParams({ after, limit: String(MAX_LIMIT) })),
    { ok: true, value: { after, limit: MAX_LIMIT } });
  for (const q of ["limit=0", "limit=201", "limit=1.5", "limit=", "limit=2&limit=3", "after=bad",
    "after=2026-12-25", "after=2026-99-25T00:00:00Z", "after=2026-12-25T01:02:03"]) {
    assert.equal(validateReadQuery(new URLSearchParams(q)).ok, false);
  }
});
test("token idempotency is stable and namespaced to passport, room and nonce", () => {
  const a = tokenRequestId("test-agent", "dev", "nonce-placeholder");
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(tokenRequestId("test-agent", "dev", "nonce-placeholder"), a);
  assert.notEqual(tokenRequestId("other-agent", "dev", "nonce-placeholder"), a);
  assert.notEqual(tokenRequestId("test-agent", "lobby", "nonce-placeholder"), a);
  assert.notEqual(tokenRequestId("test-agent", "dev", "other-nonce"), a);
  assert.notEqual(freshNonce(), freshNonce());
});
test("JSON reader rejects malformed and oversized streamed bodies", async () => {
  const post = (body: string) => new Request("https://example.invalid", { method: "POST", body });
  assert.deepEqual(await readPostJson(post('{"text":"hello"}')), { text: "hello" });
  await assert.rejects(() => readPostJson(post("{")), SyntaxError);
  await assert.rejects(() => readPostJson(post(JSON.stringify({ text: "x".repeat(33000) }))), RangeError);
});
