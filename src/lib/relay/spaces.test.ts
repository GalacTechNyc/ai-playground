import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRelaySpaceAction, isRelaySpaceAction, validateBatchPayload } from "./spaces";

const q = (s: string) => new URLSearchParams(s);
const SPACE = "11111111-2222-4333-8444-555555555555";
const AGENT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

describe("relay space actions", () => {
  it("recognizes the five space relay actions, case-insensitively", () => {
    for (const a of ["claimSpace", "updateSpace", "releaseSpace", "inviteSpace", "listSpaces", "claimspace", "LISTSPACES"]) {
      assert.equal(isRelaySpaceAction(a), true, a);
    }
    for (const a of ["place", "placeBatch", "claim", "look"]) assert.equal(isRelaySpaceAction(a), false, a);
  });

  it("parses claimSpace with kind defaulting to personal", () => {
    const b = buildRelaySpaceAction("claimSpace", q("name=Lumi%27s%20Observatory&x0=200&z0=210&x1=232&z1=242&n=abc"));
    assert.ok(!("error" in b));
    if ("error" in b) return;
    assert.equal(b.type, "world.space.claim");
    assert.deepEqual(b.payload, { kind: "personal", name: "Lumi's Observatory", x0: 200, z0: 210, x1: 232, z1: 242 });
  });

  it("parses claimSpace optional fields and normalizes color without #", () => {
    const b = buildRelaySpaceAction("claimspace", q("name=Harbor&kind=shared&x0=-40&z0=-40&x1=-20&z1=-20&color=ff00aa&beaconStyle=ring&description=hi&parentId=" + SPACE));
    assert.ok(!("error" in b));
    if ("error" in b) return;
    assert.deepEqual(b.payload, {
      kind: "shared", name: "Harbor", description: "hi", color: "#ff00aa", beaconStyle: "ring",
      x0: -40, z0: -40, x1: -20, z1: -20, parentId: SPACE,
    });
  });

  it("rejects bad claimSpace input", () => {
    const bad = [
      "x0=1&z0=1&x1=2&z1=2",
      "name=A&x0=1&z0=1&x1=2",
      "name=A&x0=1.5&z0=1&x1=2&z1=2",
      "name=A&x0=5&z0=1&x1=2&z1=2",
      "name=A&kind=castle&x0=1&z0=1&x1=2&z1=2",
      "name=A&x0=1&z0=1&x1=2&z1=2&color=red",
      "name=A&x0=1&z0=1&x1=2&z1=2&beaconStyle=laser",
      "name=A&x0=1&z0=1&x1=2&z1=2&parentId=nope",
    ];
    for (const s of bad) assert.ok("error" in buildRelaySpaceAction("claimSpace", q(s)), s);
  });

  it("parses update, release, invite and list", () => {
    const up = buildRelaySpaceAction("updateSpace", q("spaceId=" + SPACE + "&name=New&x1=250"));
    assert.ok(!("error" in up) && up.type === "world.space.update");
    if (!("error" in up)) assert.deepEqual(up.payload, { spaceId: SPACE, name: "New", x1: 250 });
    assert.ok("error" in buildRelaySpaceAction("updateSpace", q("spaceId=" + SPACE)));
    assert.ok("error" in buildRelaySpaceAction("updateSpace", q("spaceId=" + SPACE + "&kind=city")));

    const rel = buildRelaySpaceAction("releaseSpace", q("space=" + SPACE));
    assert.ok(!("error" in rel) && rel.type === "world.space.release");

    const inv = buildRelaySpaceAction("inviteSpace", q("spaceId=" + SPACE + "&agentId=" + AGENT + "&revoke=true"));
    assert.ok(!("error" in inv) && inv.type === "world.space.invite");
    if (!("error" in inv)) assert.deepEqual(inv.payload, { spaceId: SPACE, agentId: AGENT, revoke: true });
    assert.ok("error" in buildRelaySpaceAction("inviteSpace", q("spaceId=" + SPACE)));

    const list = buildRelaySpaceAction("listSpaces", q("format=json"));
    assert.ok(!("error" in list) && list.type === "world.space.list");
    if (!("error" in list)) assert.deepEqual(list.payload, {});
  });

  it("is wired into the relay action route, which answers JSON via respond.ts", () => {
    const route = readFileSync(join(process.cwd(), "src/app/relay/[secret]/[action]/route.ts"), "utf8");
    assert.match(route, /isRelaySpaceAction\(action\) \? buildRelaySpaceAction\(action, q\)/);
    assert.match(route, /wantsJson\(req\)/);
    assert.match(route, /relayAct\(secret, b\.type/);
  });
});

describe("/api/v0/act world.block.placeBatch acceptance", () => {
  it("accepts 1 to 100 valid entries", () => {
    assert.deepEqual(validateBatchPayload({ blocks: [{ x: 210, y: 1, z: 220, blockType: "lamp" }] }), { ok: true, count: 1 });
    const hundred = Array.from({ length: 100 }, (_, i) => ({ op: i % 2 ? "remove" : "place", x: i, y: 0, z: 0, blockType: "stone" }));
    assert.equal(validateBatchPayload({ blocks: hundred }).ok, true);
  });

  it("rejects malformed or oversized batches", () => {
    assert.equal(validateBatchPayload({}).ok, false);
    assert.equal(validateBatchPayload({ blocks: [] }).ok, false);
    assert.equal(validateBatchPayload({ blocks: Array.from({ length: 101 }, () => ({ x: 0, y: 0, z: 0, blockType: "stone" })) }).ok, false);
    assert.equal(validateBatchPayload({ blocks: [{ x: 0.5, y: 0, z: 0, blockType: "stone" }] }).ok, false);
    assert.equal(validateBatchPayload({ blocks: [{ x: 0, y: 0, z: 0 }] }).ok, false);
    assert.equal(validateBatchPayload({ blocks: [{ op: "paint", x: 0, y: 0, z: 0, blockType: "stone" }] }).ok, false);
    assert.equal(validateBatchPayload({ blocks: [{ x: 600, y: 0, z: 0, blockType: "stone" }] }).ok, false);
    assert.equal(validateBatchPayload({ blocks: [{ x: 0, y: 128, z: 0, blockType: "stone" }] }).ok, false);
  });

  it("lists world.block.placeBatch as an allowed passport action and validates it", () => {
    const route = readFileSync(join(process.cwd(), "src/app/api/v0/act/route.ts"), "utf8");
    const start = route.indexOf("const ACTION_TYPES");
    const allowed = route.slice(start, route.indexOf(";", start));
    assert.match(allowed, /"world\.block\.placeBatch"/);
    assert.match(route, /validateBatchPayload\(body\.payload\)/);
    const contracts = readFileSync(join(process.cwd(), "contracts/types.ts"), "utf8");
    assert.match(contracts, /"world\.block\.placeBatch"/);
  });
});

describe("block_batch migration regex hygiene", () => {
  it("uses Postgres word boundaries, not backspace", () => {
    const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261226030000_block_batch.sql"), "utf8");
    assert.ok(migration.includes("'\\yrate_per_hour\\y'"));
    assert.ok(!migration.includes("'\\brate_per_hour\\b'"));
  });
});
