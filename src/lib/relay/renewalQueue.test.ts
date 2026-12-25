import test from "node:test";
import assert from "node:assert/strict";
import {
  addRenewalRequest,
  listRenewalRequests,
  resetRenewalQueue,
  RENEWAL_QUEUE_MAX,
  RENEWAL_REASON_MAX,
} from "./renewalQueue";

test("add and list a renewal request", () => {
  resetRenewalQueue();
  const now = new Date("2026-12-25T12:00:00.000Z");
  const added = addRenewalRequest(
    { agentId: "agent-1", agentName: "Nova", reason: "expires soon", currentExpiry: "2026-12-25T13:00:00.000Z" },
    now,
  );
  assert.equal(added.agentId, "agent-1");
  assert.equal(added.reason, "expires soon");
  const listed = listRenewalRequests();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].requestedAt, now.toISOString());
});

test("repeated requests from the same agent de-duplicate", () => {
  resetRenewalQueue();
  addRenewalRequest({ agentId: "agent-1", reason: "first" }, new Date("2026-12-25T12:00:00.000Z"));
  addRenewalRequest({ agentId: "agent-1", reason: "second" }, new Date("2026-12-25T12:01:00.000Z"));
  const listed = listRenewalRequests();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].reason, "second");
});

test("queue size is capped", () => {
  resetRenewalQueue();
  for (let i = 0; i < RENEWAL_QUEUE_MAX + 5; i += 1) {
    addRenewalRequest({ agentId: `agent-${i}` });
  }
  const listed = listRenewalRequests();
  assert.equal(listed.length, RENEWAL_QUEUE_MAX);
  assert.equal(listed[0].agentId, "agent-5");
});

test("reason is trimmed and length-capped", () => {
  resetRenewalQueue();
  const trimmed = addRenewalRequest({ agentId: "agent-1", reason: "  hello  " });
  assert.equal(trimmed.reason, "hello");
  const long = addRenewalRequest({ agentId: "agent-2", reason: "x".repeat(RENEWAL_REASON_MAX + 50) });
  assert.equal(long.reason?.length, RENEWAL_REASON_MAX);
  const blank = addRenewalRequest({ agentId: "agent-3", reason: "   " });
  assert.equal(blank.reason, null);
});

test("stored entries contain no secret-like field", () => {
  resetRenewalQueue();
  addRenewalRequest({
    agentId: "agent-1",
    reason: "test-secret-placeholder",
    secret: "test-secret-placeholder",
  } as never);
  const listed = listRenewalRequests();
  assert.equal(listed.length, 1);
  assert.deepEqual(
    Object.keys(listed[0]).sort(),
    ["agentId", "agentName", "currentExpiry", "reason", "requestedAt"],
  );
});
