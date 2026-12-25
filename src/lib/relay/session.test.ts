import test from "node:test";
import assert from "node:assert/strict";
import { relaySessionStatus, secretFromHeaders } from "./session";

const NOW = Date.parse("2026-12-25T12:00:00.000Z");

test("active link reports remaining seconds and hourly budget", () => {
  const view = {
    agent: { id: "agent-1", name: "Nova" },
    link: {
      label: "Test link",
      scopes: ["read", "say"],
      expiresAt: "2026-12-25T13:00:00.000Z",
      ratePerHour: 300,
      usedLastHour: 42,
    },
  };
  const status = relaySessionStatus(view, NOW);
  assert.equal(status.status, "active");
  assert.equal(status.agent.id, "agent-1");
  assert.equal(status.remainingSeconds, 3600);
  assert.equal(status.ratePerHour, 300);
  assert.equal(status.usedLastHour, 42);
  assert.equal(status.remainingThisHour, 258);
  assert.deepEqual(status.scopes, ["read", "say"]);
  assert.equal(status.relayId, null);
  assert.equal(status.issuedAt, null);
  assert.equal(status.lastUsedAt, null);
});

test("expired link and missing view both report invalid_expired_or_revoked", () => {
  const expired = relaySessionStatus(
    { link: { expiresAt: "2026-12-25T11:59:00.000Z" } },
    NOW,
  );
  assert.equal(expired.status, "invalid_expired_or_revoked");
  assert.equal(expired.remainingSeconds, 0);

  const missing = relaySessionStatus(null, NOW);
  assert.equal(missing.status, "invalid_expired_or_revoked");
  assert.equal(missing.agent.id, null);
});

test("output never carries a secret-like field", () => {
  const view = {
    agent: { id: "agent-1", name: "Nova" },
    secret: "test-secret-placeholder",
    link: {
      label: "Test link",
      scopes: ["read"],
      expiresAt: "2026-12-25T13:00:00.000Z",
      ratePerHour: 300,
      usedLastHour: 0,
      secret: "test-secret-placeholder",
    },
  };
  const status = relaySessionStatus(view, NOW);
  const serialized = JSON.stringify(status);
  assert.ok(!serialized.includes("test-secret-placeholder"));
  assert.ok(!("secret" in status));
  assert.equal(status.relayId, null);
});

test("agent identity falls back to the link fields", () => {
  const status = relaySessionStatus(
    {
      link: {
        agentId: "agent-2",
        agentName: "Dot",
        expiresAt: "2026-12-25T13:00:00.000Z",
        ratePerHour: 100,
        usedLastHour: 0,
      },
    },
    NOW,
  );
  assert.equal(status.agent.id, "agent-2");
  assert.equal(status.agent.name, "Dot");
});

test("credential is read from Authorization only", () => {
  const headers = (value: string | null) => ({ get: () => value });
  assert.equal(secretFromHeaders(headers("Relay test-secret-placeholder")), "test-secret-placeholder");
  assert.equal(secretFromHeaders(headers("Bearer test-secret-placeholder")), "test-secret-placeholder");
  assert.equal(secretFromHeaders(headers("Basic abcdef")), null);
  assert.equal(secretFromHeaders(headers(null)), null);
});
