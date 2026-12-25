import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { agentNamesMatch, agentRemainingTtl, remainingTtl } from "./ttl";

const NOW = Date.parse("2026-12-25T15:00:00.000Z");

describe("remainingTtl", () => {
  it("formats future expiry as days/hours, hours/minutes, minutes, and <1m", () => {
    assert.deepEqual(remainingTtl("2026-12-27T19:30:00.000Z", NOW), {
      status: "active",
      label: "expires in 2d 4h",
      remainingMs: (2 * 24 * 60 + 4 * 60 + 30) * 60_000,
    });

    assert.equal(remainingTtl("2027-01-01T15:00:00.000Z", NOW).label, "expires in 7d");
    assert.equal(
      remainingTtl("2026-12-25T18:15:00.000Z", NOW).label,
      "expires in 3h 15m",
    );
    assert.equal(remainingTtl("2026-12-25T18:00:00.000Z", NOW).label, "expires in 3h");
    assert.equal(remainingTtl("2026-12-25T15:42:00.000Z", NOW).label, "expires in 42m");
    assert.equal(remainingTtl("2026-12-25T15:00:30.000Z", NOW).label, "expires in <1m");
  });

  it("marks present and past timestamps as expired", () => {
    assert.deepEqual(remainingTtl("2026-12-25T15:00:00.000Z", NOW), {
      status: "expired",
      label: "expired",
      remainingMs: 0,
    });
    assert.deepEqual(remainingTtl("2026-12-24T12:00:00.000Z", NOW), {
      status: "expired",
      label: "expired",
      remainingMs: 0,
    });
  });

  it("handles invalid dates cleanly", () => {
    assert.deepEqual(remainingTtl("not-a-date", NOW), {
      status: "invalid",
      label: "invalid expiry",
      remainingMs: 0,
    });
    assert.deepEqual(remainingTtl("", NOW), {
      status: "invalid",
      label: "invalid expiry",
      remainingMs: 0,
    });
    assert.deepEqual(remainingTtl("2026-12-26T15:00:00.000Z", Number.NaN), {
      status: "invalid",
      label: "invalid expiry",
      remainingMs: 0,
    });
  });
});

describe("agentNamesMatch & agentRemainingTtl", () => {
  it("matches Nova and Muse as aliases", () => {
    assert.equal(agentNamesMatch("Nova", "Muse"), true);
    assert.equal(agentNamesMatch("muse", "NOVA"), true);
    assert.equal(agentNamesMatch("Gemini", "Nova"), false);
  });

  it("picks the latest active link and handles expired or missing links", () => {
    const links = [
      { agentName: "Muse", expiresAt: "2026-12-26T15:00:00.000Z", active: true },
      { agentName: "Nova", expiresAt: "2026-12-28T17:00:00.000Z", active: true },
      { agentName: "Gemini", expiresAt: "2026-12-29T15:00:00.000Z", active: false },
      { agentName: "Dot", expiresAt: "2026-12-25T10:00:00.000Z", active: true },
    ];

    assert.equal(agentRemainingTtl(links, "Nova", NOW).label, "expires in 3d 2h");
    assert.equal(agentRemainingTtl(links, "Muse", NOW).label, "expires in 3d 2h");
    assert.equal(agentRemainingTtl(links, "Gemini", NOW).label, "no active link");
    assert.equal(agentRemainingTtl(links, "Dot", NOW).label, "expired");
    assert.equal(agentRemainingTtl(links, "Lumi", NOW).label, "no active link");
  });
});
