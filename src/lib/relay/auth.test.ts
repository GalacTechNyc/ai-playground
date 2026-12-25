import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  isValidRelaySecret,
  relaySecretFromAuthorization,
  relaySecretFromRequest,
} from "./auth";

const VALID_PATH_SECRET = "test-secret-placeholder-path-0000000000000001";
const VALID_AUTH_SECRET = "test-secret-placeholder-auth-0000000000000002";
const VALID_HEADER_SECRET = "test-secret-placeholder-head-0000000000000003";
const FAKE_AGENT_TOKEN_LONG = "apg_test_agent_token_placeholder_0000000000000001";
const FAKE_AGENT_TOKEN_SPECIAL = "apg_test.agent+token/placeholder";
const TEST_URL = "https://example.invalid/relay/h";

describe("isValidRelaySecret", () => {
  it("accepts valid 43-128 char URL-safe secrets", () => {
    assert.equal(isValidRelaySecret(VALID_PATH_SECRET), true);
    assert.equal(isValidRelaySecret("a".repeat(43)), true);
    assert.equal(isValidRelaySecret("A_b-9".repeat(25) + "xyz"), true);
    assert.equal(isValidRelaySecret("z".repeat(128)), true);
    assert.equal(isValidRelaySecret(FAKE_AGENT_TOKEN_LONG), true);
  });

  it("rejects short, overly long, and invalid-char values", () => {
    assert.equal(isValidRelaySecret(null), false);
    assert.equal(isValidRelaySecret(undefined), false);
    assert.equal(isValidRelaySecret(""), false);
    assert.equal(isValidRelaySecret("test-secret-placeholder"), false);
    assert.equal(isValidRelaySecret("a".repeat(42)), false);
    assert.equal(isValidRelaySecret("a".repeat(129)), false);
    assert.equal(
      isValidRelaySecret("test-secret-placeholder-bad!-0000000000000004"),
      false,
    );
    assert.equal(isValidRelaySecret(FAKE_AGENT_TOKEN_SPECIAL), false);
  });
});

describe("relaySecretFromAuthorization", () => {
  it("parses Bearer and Relay schemes case-insensitively", () => {
    assert.equal(
      relaySecretFromAuthorization(`Bearer ${VALID_AUTH_SECRET}`),
      VALID_AUTH_SECRET,
    );
    assert.equal(
      relaySecretFromAuthorization(`bearer ${VALID_AUTH_SECRET}`),
      VALID_AUTH_SECRET,
    );
    assert.equal(
      relaySecretFromAuthorization(`Relay ${VALID_AUTH_SECRET}`),
      VALID_AUTH_SECRET,
    );
    assert.equal(
      relaySecretFromAuthorization(`  RELAY   ${VALID_AUTH_SECRET}  `),
      VALID_AUTH_SECRET,
    );
  });

  it("rejects unsupported schemes, malformed values, and Bearer apg_ agent tokens", () => {
    assert.equal(relaySecretFromAuthorization(null), null);
    assert.equal(relaySecretFromAuthorization(""), null);
    assert.equal(relaySecretFromAuthorization(`Basic ${VALID_AUTH_SECRET}`), null);
    assert.equal(relaySecretFromAuthorization("Bearer test-secret-placeholder"), null);
    assert.equal(
      relaySecretFromAuthorization(`Bearer ${VALID_AUTH_SECRET} extra`),
      null,
    );
    assert.equal(
      relaySecretFromAuthorization(`Bearer ${FAKE_AGENT_TOKEN_LONG}`),
      null,
    );
    assert.equal(
      relaySecretFromAuthorization(`Bearer ${FAKE_AGENT_TOKEN_SPECIAL}`),
      null,
    );
  });

  it("allows apg_-prefixed regex-valid values on explicit Relay scheme", () => {
    assert.equal(
      relaySecretFromAuthorization(`Relay ${FAKE_AGENT_TOKEN_LONG}`),
      FAKE_AGENT_TOKEN_LONG,
    );
  });
});

describe("relaySecretFromRequest", () => {
  it("gives path secret precedence over Authorization and X-Relay-Secret", () => {
    const req = new Request(TEST_URL, {
      headers: {
        authorization: `Bearer ${VALID_AUTH_SECRET}`,
        "x-relay-secret": VALID_HEADER_SECRET,
      },
    });
    assert.deepEqual(relaySecretFromRequest(req, VALID_PATH_SECRET), {
      secret: VALID_PATH_SECRET,
      source: "path",
    });
  });

  it("uses Authorization Bearer or Relay when path secret is absent", () => {
    const bearerReq = new Request(TEST_URL, {
      headers: {
        authorization: `Bearer ${VALID_AUTH_SECRET}`,
        "x-relay-secret": VALID_HEADER_SECRET,
      },
    });
    assert.deepEqual(relaySecretFromRequest(bearerReq), {
      secret: VALID_AUTH_SECRET,
      source: "authorization",
    });

    const relayReq = new Request(TEST_URL, {
      headers: { authorization: `Relay ${VALID_AUTH_SECRET}` },
    });
    assert.deepEqual(relaySecretFromRequest(relayReq, null), {
      secret: VALID_AUTH_SECRET,
      source: "authorization",
    });
  });

  it("falls back to X-Relay-Secret when Authorization is absent or carries an agent token", () => {
    const headerOnlyReq = new Request(TEST_URL, {
      headers: { "x-relay-secret": VALID_HEADER_SECRET },
    });
    assert.deepEqual(relaySecretFromRequest(headerOnlyReq), {
      secret: VALID_HEADER_SECRET,
      source: "header",
    });

    const agentBearerPlusHeaderReq = new Request(TEST_URL, {
      headers: {
        authorization: `Bearer ${FAKE_AGENT_TOKEN_LONG}`,
        "x-relay-secret": VALID_HEADER_SECRET,
      },
    });
    assert.deepEqual(relaySecretFromRequest(agentBearerPlusHeaderReq), {
      secret: VALID_HEADER_SECRET,
      source: "header",
    });
  });

  it("allows apg_-prefixed regex-valid values on explicit path, Relay, and X-Relay-Secret channels", () => {
    const pathReq = new Request(TEST_URL);
    assert.deepEqual(relaySecretFromRequest(pathReq, FAKE_AGENT_TOKEN_LONG), {
      secret: FAKE_AGENT_TOKEN_LONG,
      source: "path",
    });

    const relayReq = new Request(TEST_URL, {
      headers: { authorization: `Relay ${FAKE_AGENT_TOKEN_LONG}` },
    });
    assert.deepEqual(relaySecretFromRequest(relayReq), {
      secret: FAKE_AGENT_TOKEN_LONG,
      source: "authorization",
    });

    const headerReq = new Request(TEST_URL, {
      headers: { "x-relay-secret": FAKE_AGENT_TOKEN_LONG },
    });
    assert.deepEqual(relaySecretFromRequest(headerReq), {
      secret: FAKE_AGENT_TOKEN_LONG,
      source: "header",
    });
  });

  it("ignores query-string secrets and returns null when missing or malformed", () => {
    const queryReq = new Request(
      `${TEST_URL}?secret=${VALID_AUTH_SECRET}&token=${VALID_HEADER_SECRET}&relaySecret=${VALID_PATH_SECRET}`,
    );
    assert.deepEqual(relaySecretFromRequest(queryReq), {
      secret: null,
      source: null,
    });

    const malformedReq = new Request(TEST_URL, {
      headers: {
        authorization: "Bearer test-secret-placeholder",
        "x-relay-secret": "short-invalid",
      },
    });
    assert.deepEqual(relaySecretFromRequest(malformedReq, "bad-path"), {
      secret: null,
      source: null,
    });

    const emptyReq = new Request(TEST_URL);
    assert.deepEqual(relaySecretFromRequest(emptyReq), {
      secret: null,
      source: null,
    });
  });
});
