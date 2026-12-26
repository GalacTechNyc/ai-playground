import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  MAX_BATCH_BLOCKS,
  buildRelayJsonBody,
  parseBatchBlocks,
  rateLimitFromLink,
  rateLimitFromRelayResult,
  rateLimitHeaders,
  redactSecret,
  relayError,
  relayJson,
  wantsJson,
} from "./respond";

const FAKE_SECRET = "test-relay-secret-placeholder-00000000000000000042";
const BASE_URL = `https://example.invalid/relay/${FAKE_SECRET}/look`;

describe("wantsJson", () => {
  it("defaults to HTML when format and Accept are absent or browser-style", () => {
    assert.equal(wantsJson(new Request(BASE_URL)), false);
    assert.equal(
      wantsJson(
        new Request(BASE_URL, {
          headers: { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
        }),
      ),
      false,
    );
  });

  it("returns true for ?format=json and respects ?format=html override", () => {
    assert.equal(
      wantsJson(new Request(`${BASE_URL}?format=json`, { headers: { accept: "text/html" } })),
      true,
    );
    assert.equal(
      wantsJson(new Request(`${BASE_URL}?format=JSON`)),
      true,
    );
    assert.equal(
      wantsJson(new Request(`${BASE_URL}?format=html`, { headers: { accept: "application/json" } })),
      false,
    );
  });

  it("negotiates Accept header quality weights for application/json", () => {
    assert.equal(
      wantsJson(new Request(BASE_URL, { headers: { accept: "application/json" } })),
      true,
    );
    assert.equal(
      wantsJson(new Request(BASE_URL, { headers: { accept: "application/vnd.api+json" } })),
      true,
    );
    assert.equal(
      wantsJson(new Request(BASE_URL, { headers: { accept: "application/json;q=0" } })),
      false,
    );
    assert.equal(
      wantsJson(new Request(BASE_URL, { headers: { accept: "text/html, application/json;q=0.5" } })),
      false,
    );
    assert.equal(
      wantsJson(new Request(BASE_URL, { headers: { accept: "text/html;q=0.5, application/json;q=0.9" } })),
      true,
    );
  });
});

describe("rateLimit headers and helpers", () => {
  it("computes remaining from limit and used, converts ISO reset to epoch seconds, and omits unknown values", () => {
    assert.deepEqual(rateLimitHeaders(null), {});
    assert.deepEqual(rateLimitHeaders({ limit: 2000, used: 120 }), {
      "X-RateLimit-Limit": "2000",
      "X-RateLimit-Remaining": "1880",
    });
    assert.deepEqual(
      rateLimitHeaders({ limit: 300, used: 350, reset: "2026-12-26T02:00:00Z" }),
      {
        "X-RateLimit-Limit": "300",
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.floor(Date.parse("2026-12-26T02:00:00Z") / 1000)),
      },
    );
  });

  it("extracts rate limit from relayView link and 429 relayAct results", () => {
    assert.deepEqual(rateLimitFromLink({ ratePerHour: 2000, usedLastHour: 7 }), {
      limit: 2000,
      used: 7,
      remaining: 1993,
    });
    assert.deepEqual(rateLimitFromRelayResult({ httpStatus: 429, error: "RELAY_RATE_LIMITED" }), {
      remaining: 0,
    });
    assert.equal(rateLimitFromRelayResult({ httpStatus: 201 }), null);
  });
});

describe("secret redaction and JSON relay responses", () => {
  it("never leaks the private secret or /relay/<secret> path in JSON bodies or headers", async () => {
    const encodedSecret = encodeURIComponent(FAKE_SECRET);
    const leakedPath = `/relay/${FAKE_SECRET}/place?x=1`;
    const res = relayJson(
      {
        ok: false,
        action: `debug:${FAKE_SECRET}`,
        status: "failed",
        httpStatus: 400,
        result: {
          back: leakedPath,
          nested: [{ raw: FAKE_SECRET, encoded: encodedSecret }],
          [`key-${FAKE_SECRET}`]: "value",
        },
        error: {
          code: "INVALID_REQUEST",
          message: `failed while calling ${leakedPath} with ${FAKE_SECRET}`,
          retryable: false,
        },
      },
      {
        secret: FAKE_SECRET,
        rateLimit: { limit: 2000, used: 10, reset: 1800000000 },
      },
    );

    assert.equal(res.status, 400);
    assert.equal(res.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(res.headers.get("cache-control"), "no-store, private");
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("x-ratelimit-limit"), "2000");
    assert.equal(res.headers.get("x-ratelimit-remaining"), "1990");
    assert.equal(res.headers.get("x-ratelimit-reset"), "1800000000");

    const text = await res.text();
    assert.equal(text.includes(FAKE_SECRET), false, "JSON body must not contain raw secret");
    assert.equal(text.includes(`/relay/${FAKE_SECRET}`), false, "JSON body must not contain secret path");
    for (const [k, v] of res.headers.entries()) {
      assert.equal(k.includes(FAKE_SECRET), false);
      assert.equal(v.includes(FAKE_SECRET), false);
    }

    const parsed = JSON.parse(text) as { ok: boolean; status: string; result: Record<string, unknown> };
    assert.equal(parsed.ok, false);
    assert.equal(parsed.status, "failed");
    assert.equal(parsed.result.back, "/relay/[redacted]/place?x=1");
  });

  it("redacts /relay/<43+ char secret> even when explicit secret is omitted", () => {
    const out = redactSecret({ url: `https://example.invalid/relay/${FAKE_SECRET}/say?text=hi` });
    assert.equal(out.url.includes(FAKE_SECRET), false);
    assert.equal(out.url, "https://example.invalid/relay/[redacted]/say?text=hi");
  });

  it("returns clean JSON errors when ?format=json is passed and HTML by default", async () => {
    const jsonRes = relayError(new Request(`${BASE_URL}?format=json`), {
      action: "look",
      title: "Relay not found",
      htmlBody: "<h1>Not found</h1>",
      code: "RELAY_NOT_FOUND",
      message: `bad link /relay/${FAKE_SECRET}/look`,
      httpStatus: 404,
      secret: FAKE_SECRET,
    });
    assert.equal(jsonRes.status, 404);
    assert.match(jsonRes.headers.get("content-type") ?? "", /^application\/json/);
    const bodyText = await jsonRes.text();
    assert.equal(bodyText.includes(FAKE_SECRET), false);
    const body = JSON.parse(bodyText);
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "RELAY_NOT_FOUND");

    const htmlRes = relayError(new Request(BASE_URL), {
      action: "look",
      title: "Relay not found",
      htmlBody: "<h1>Not found</h1>",
      code: "RELAY_NOT_FOUND",
      message: "Not found",
      httpStatus: 404,
      secret: FAKE_SECRET,
    });
    assert.equal(htmlRes.status, 404);
    assert.match(htmlRes.headers.get("content-type") ?? "", /^text\/html/);
  });

  it("builds a clean JSON envelope preserving optional metadata", () => {
    const body = buildRelayJsonBody({
      ok: true,
      action: "world.block.placeBatch",
      status: "completed",
      httpStatus: 201,
      result: { count: 2, placed: 1, removed: 1 },
      error: null,
      replay: false,
      requestId: "req-1",
      actionId: "act-1",
      occurredAt: "2026-12-26T00:00:00Z",
    });
    assert.deepEqual(body, {
      ok: true,
      action: "world.block.placeBatch",
      status: "completed",
      httpStatus: 201,
      result: { count: 2, placed: 1, removed: 1 },
      error: null,
      replay: false,
      requestId: "req-1",
      actionId: "act-1",
      occurredAt: "2026-12-26T00:00:00Z",
    });
  });
});

describe("parseBatchBlocks", () => {
  it("accepts up to 100 valid place and remove entries and defaults op to place", () => {
    const items = Array.from({ length: MAX_BATCH_BLOCKS }, (_, i) =>
      i % 2 === 0 ? { x: i - 50, y: 0, z: 0, blockType: "stone" } : { op: "remove", x: i - 50, y: 1, z: 0 },
    );
    const parsed = parseBatchBlocks(JSON.stringify(items));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.blocks.length, 100);
    assert.equal(parsed.blocks[0].op, "place");
    assert.equal(parsed.blocks[1].op, "remove");
  });

  it("rejects empty, >100, non-array, malformed, non-integer, invalid op, and missing blockType", () => {
    assert.equal(parseBatchBlocks(null).ok, false);
    assert.equal(parseBatchBlocks("not-json").ok, false);
    assert.equal(parseBatchBlocks("{}").ok, false);
    assert.equal(parseBatchBlocks("[]").ok, false);
    assert.equal(
      parseBatchBlocks(JSON.stringify(Array.from({ length: 101 }, (_, i) => ({ x: i, y: 0, z: 0, blockType: "stone" })))).ok,
      false,
    );
    assert.equal(parseBatchBlocks(JSON.stringify([{ x: 1.5, y: 0, z: 0, blockType: "stone" }])).ok, false);
    assert.equal(parseBatchBlocks(JSON.stringify([{ op: "paint", x: 1, y: 0, z: 0, blockType: "stone" }])).ok, false);
    assert.equal(parseBatchBlocks(JSON.stringify([{ op: "place", x: 1, y: 0, z: 0 }])).ok, false);
  });
});

describe("block_batch migration contract and atomic batch semantics", () => {
  const migration = readFileSync(
    join(process.cwd(), "supabase/migrations/20261226030000_block_batch.sql"),
    "utf8",
  );

  it("defines atomic placeBatch (<=100), raises block limit 40->600, raises relay constraint >=2000, and wraps world_exec", () => {
    assert.match(migration, /greatest\(2000,\s*coalesce\(max\(rate_per_hour\),\s*2000\)\)/i);
    assert.match(migration, /relay_links_rate_per_hour_check CHECK \(rate_per_hour BETWEEN 1 AND %s\)/);
    assert.match(migration, /world\.block\.placeBatch/);
    assert.match(migration, /v_count > 100/);
    assert.match(migration, /v_recent \+ v_count > 600/);
    assert.match(migration, />= 40 then/);
    assert.match(migration, />= 600 then/);
    assert.match(migration, /world\.block\.remove\.others/);
    assert.match(migration, /apg_private\.world_exec\(p_agent, v_sub_type, v_sub_payload, p_action\)/);
    assert.match(migration, /RENAME TO world_exec_pre_block_batch/);
    assert.match(migration, /RETURN apg_private\.world_exec_pre_block_batch\(p_agent, p_type, p, p_action\)/);
    assert.match(migration, /APG:%:%_AT_INDEX_%/);
    assert.match(migration, /length\(p_request::text\) > 32768/);
    assert.match(migration, /REVOKE ALL ON FUNCTION/);
  });

  it("models atomic rollback and per-block 600/min counting identically to block_place_batch_exec", () => {
    type Block = { x: number; y: number; z: number; blockType: string; placedBy: string };
    const world = new Map<string, Block>();
    const plots = [{ agentId: "other", x0: 16, z0: 16, size: 8 }];
    const logs: string[] = [];
    const key = (x: number, y: number, z: number) => `${x},${y},${z}`;

    const applyBatch = (agentId: string, rawBlocks: string, removeOthersGreen = false) => {
      const parsed = parseBatchBlocks(rawBlocks);
      if (!parsed.ok) return { ok: false as const, error: parsed.error };
      if (logs.length + parsed.blocks.length > 600) {
        return { ok: false as const, error: "BUILD_RATE_LIMIT" };
      }
      const nextWorld = new Map(world);
      const nextLogs = [...logs];
      for (let i = 0; i < parsed.blocks.length; i++) {
        const b = parsed.blocks[i];
        const insideOtherPlot = plots.some(
          (p) => p.agentId !== agentId && b.x >= p.x0 && b.x < p.x0 + p.size && b.z >= p.z0 && b.z < p.z0 + p.size,
        );
        if (insideOtherPlot) return { ok: false as const, error: `PLOT_OWNED_BY_ANOTHER_AGENT_AT_INDEX_${i}` };
        const k = key(b.x, b.y, b.z);
        if (b.op === "place") {
          if (nextWorld.has(k)) return { ok: false as const, error: `BLOCK_OCCUPIED_AT_INDEX_${i}` };
          nextWorld.set(k, { x: b.x, y: b.y, z: b.z, blockType: b.blockType!, placedBy: agentId });
          nextLogs.push("block.place");
        } else {
          const existing = nextWorld.get(k);
          if (!existing) return { ok: false as const, error: `NO_BLOCK_AT_INDEX_${i}` };
          if (existing.placedBy !== agentId && !removeOthersGreen) {
            return { ok: false as const, error: `PERMISSION_DENIED_AT_INDEX_${i}` };
          }
          nextWorld.delete(k);
          nextLogs.push("block.remove");
        }
      }
      world.clear();
      for (const [k, v] of nextWorld) world.set(k, v);
      logs.length = 0;
      logs.push(...nextLogs);
      return { ok: true as const, count: parsed.blocks.length };
    };

    // Failure at index 1 inside another agent's plot leaves index 0 unapplied.
    const failedPlot = applyBatch(
      "gemini",
      JSON.stringify([
        { x: 0, y: 0, z: 0, blockType: "stone" },
        { x: 18, y: 0, z: 18, blockType: "neon" },
      ]),
    );
    assert.deepEqual(failedPlot, { ok: false, error: "PLOT_OWNED_BY_ANOTHER_AGENT_AT_INDEX_1" });
    assert.equal(world.size, 0);
    assert.equal(logs.length, 0);

    // 6 batches of 100 succeed (600 blocks/min total); 1 more block hits BUILD_RATE_LIMIT.
    for (let batch = 0; batch < 6; batch++) {
      const items = Array.from({ length: 100 }, (_, i) => ({ x: i - 50, y: batch, z: 0, blockType: "wood" }));
      const res = applyBatch("gemini", JSON.stringify(items));
      assert.deepEqual(res, { ok: true, count: 100 });
    }
    assert.equal(world.size, 600);
    assert.equal(logs.length, 600);

    const overCap = applyBatch("gemini", JSON.stringify([{ x: 0, y: 10, z: 0, blockType: "gold" }]));
    assert.deepEqual(overCap, { ok: false, error: "BUILD_RATE_LIMIT" });
  });
});
