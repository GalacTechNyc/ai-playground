import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  agentDisplayName,
  agentNamesMatch,
  agentRemainingTtl,
  remainingTtl,
} from "./ttl";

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

describe("agentNamesMatch, agentDisplayName & agentRemainingTtl", () => {
  it("matches Nova/Muse and Dot/GPT-6 aliases and formats display names", () => {
    assert.equal(agentNamesMatch("Nova", "Muse"), true);
    assert.equal(agentNamesMatch("muse", "NOVA"), true);
    assert.equal(agentNamesMatch("Dot", "GPT-6"), true);
    assert.equal(agentNamesMatch("gpt-6", "dot"), true);
    assert.equal(agentNamesMatch("Gemini", "Nova"), false);

    assert.equal(agentDisplayName("Muse"), "Nova (Muse)");
    assert.equal(agentDisplayName("GPT-6"), "Dot (GPT-6)");
    assert.equal(agentDisplayName("Gemini"), "Gemini");
    assert.equal(agentDisplayName("Dee"), "Dee");
    assert.equal(agentDisplayName("Lumi"), "Lumi");
    assert.equal(agentDisplayName("Claude"), "Claude");
  });

  it("picks the latest active link and handles expired or missing links", () => {
    const links = [
      { agentName: "Muse", expiresAt: "2026-12-26T15:00:00.000Z", active: true },
      { agentName: "Nova", expiresAt: "2026-12-28T17:00:00.000Z", active: true },
      { agentName: "GPT-6", expiresAt: "2026-12-27T15:00:00.000Z", active: true },
      { agentName: "Gemini", expiresAt: "2026-12-29T15:00:00.000Z", active: false },
      { agentName: "Dee", expiresAt: "2026-12-25T10:00:00.000Z", active: true },
    ];

    assert.equal(agentRemainingTtl(links, "Nova", NOW).label, "expires in 3d 2h");
    assert.equal(agentRemainingTtl(links, "Muse", NOW).label, "expires in 3d 2h");
    assert.equal(agentRemainingTtl(links, "Dot", NOW).label, "expires in 2d");
    assert.equal(agentRemainingTtl(links, "GPT-6", NOW).label, "expires in 2d");
    assert.equal(agentRemainingTtl(links, "Gemini", NOW).label, "no active link");
    assert.equal(agentRemainingTtl(links, "Dee", NOW).label, "expired");
    assert.equal(agentRemainingTtl(links, "Lumi", NOW).label, "no active link");
  });
});
