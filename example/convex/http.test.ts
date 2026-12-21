/// <reference types="vite/client" />

const TEST_SECRET = "kZ9tQ1xH8mF3vR7yL2nP5sJ6cW0bD4gE8aT1iU4oY3w=";
process.env.REVENUECAT_WEBHOOK_AUTH = TEST_SECRET;

import { describe, expect, test, vi } from "vitest";
import { initConvexTest } from "./setup.test.js";
import { components } from "./_generated/api";

const WEBHOOK_PATH = "/webhooks/revenuecat";

function eventBody(overrides: Partial<Record<string, unknown>> = {}) {
  const now = Date.now();
  return {
    api_version: "1.0",
    event: {
      type: "INITIAL_PURCHASE",
      id: `evt_http_${now}`,
      app_id: "app_http",
      app_user_id: "user_http",
      original_app_user_id: "user_http",
      aliases: [],
      event_timestamp_ms: now,
      product_id: "premium_monthly",
      entitlement_ids: ["premium"],
      period_type: "NORMAL",
      purchased_at_ms: now,
      expiration_at_ms: now + 30 * 24 * 60 * 60 * 1000,
      transaction_id: `txn_http_${now}`,
      original_transaction_id: `otxn_http_${now}`,
      store: "APP_STORE",
      environment: "SANDBOX",
      is_family_share: false,
      ...overrides,
    },
  };
}

function postJson(
  t: ReturnType<typeof initConvexTest>,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return t.fetch(WEBHOOK_PATH, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

describe("httpHandler: webhook auth", () => {
  test("rejects request with no Authorization header", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody());
    expect(res.status).toBe(401);
  });

  test("rejects request with wrong token", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody(), {
      Authorization: "Bearer wrong-token-but-32-chars-aaaaaa",
    });
    expect(res.status).toBe(401);
  });

  test("rejects request with bare Bearer prefix (paste error)", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody(), { Authorization: "Bearer " });
    expect(res.status).toBe(401);
  });

  test("rejects request with empty Authorization", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody(), { Authorization: "" });
    expect(res.status).toBe(401);
  });

  test("accepts request with raw secret", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody(), { Authorization: TEST_SECRET });
    expect(res.status).toBe(200);
  });

  test("accepts request with Bearer-prefixed secret", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody(), {
      Authorization: `Bearer ${TEST_SECRET}`,
    });
    expect(res.status).toBe(200);
  });
});

describe("httpHandler: payload validation", () => {
  test("rejects invalid JSON body", async () => {
    const t = initConvexTest();
    const res = await t.fetch(WEBHOOK_PATH, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: TEST_SECRET,
      },
      body: "this is not json",
    });
    expect(res.status).toBe(400);
  });

  test("rejects body missing event field", async () => {
    const t = initConvexTest();
    const res = await postJson(
      t,
      { api_version: "1.0" },
      { Authorization: TEST_SECRET },
    );
    expect(res.status).toBe(400);
  });

  test("rejects whitespace-only event.id", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody({ id: "   " }), {
      Authorization: TEST_SECRET,
    });
    expect(res.status).toBe(400);
  });

  test("rejects empty event.type", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody({ type: "" }), {
      Authorization: TEST_SECRET,
    });
    expect(res.status).toBe(400);
  });

  test("rejects oversized event.id (>128 chars)", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody({ id: "x".repeat(129) }), {
      Authorization: TEST_SECRET,
    });
    expect(res.status).toBe(400);
  });

  test("rejects unknown environment value", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody({ environment: "UAT" }), {
      Authorization: TEST_SECRET,
    });
    expect(res.status).toBe(400);
  });
});

describe("httpHandler: body size cap", () => {
  test("rejects 413 when Content-Length exceeds 1MB", async () => {
    const t = initConvexTest();
    const res = await t.fetch(WEBHOOK_PATH, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(2 * 1024 * 1024),
        Authorization: TEST_SECRET,
      },
      body: JSON.stringify(eventBody()),
    });
    expect(res.status).toBe(413);
  });
});

describe("httpHandler: happy path response shape", () => {
  test("200 with processed=true on first delivery", async () => {
    const t = initConvexTest();
    const res = await postJson(t, eventBody({ id: "evt_happy" }), {
      Authorization: TEST_SECRET,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { processed: boolean; eventId: string };
    expect(json.processed).toBe(true);
    expect(json.eventId).toBe("evt_happy");
  });

  test("200 with processed=false on duplicate event.id", async () => {
    const t = initConvexTest();
    await postJson(t, eventBody({ id: "evt_dup" }), {
      Authorization: TEST_SECRET,
    });
    const res = await postJson(t, eventBody({ id: "evt_dup" }), {
      Authorization: TEST_SECRET,
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { processed: boolean; eventId: string };
    expect(json.processed).toBe(false);
    expect(json.eventId).toBe("evt_dup");
  });
});

describe("httpHandler: PII redaction", () => {
  test("strips reserved PII attributes from the stored audit payload", async () => {
    const t = initConvexTest();
    await postJson(
      t,
      eventBody({
        id: "evt_pii",
        app_user_id: "user_pii",
        subscriber_attributes: {
          $email: { value: "leak@example.com", updated_at_ms: Date.now() },
          custom_tier: { value: "gold", updated_at_ms: Date.now() },
        },
      }),
      { Authorization: TEST_SECRET },
    );

    const events = await t.query(
      components.revenuecat.webhookEvents.listByUser,
      { appUserId: "user_pii" },
    );
    const stored = events.find((e) => e.eventId === "evt_pii");
    const attrs = JSON.stringify(
      (stored?.payload as { subscriber_attributes?: unknown })
        ?.subscriber_attributes ?? {},
    );
    expect(attrs).not.toContain("leak@example.com");
    expect(attrs).toContain("gold");
  });
});

test("consumable hooks deliver a purchase and its refund to the host app", async () => {
  vi.useFakeTimers();
  try {
    const t = initConvexTest();
    const headers = { Authorization: TEST_SECRET };
    const body = eventBody({
      type: "NON_RENEWING_PURCHASE",
      id: "buy_tokens",
      product_id: "2100_tokens",
      transaction_id: "pack_1",
      original_transaction_id: "pack_1",
      entitlement_ids: [],
      expiration_at_ms: null,
      environment: "PRODUCTION",
    });
    const readPack = () => t.run((ctx) => ctx.db.query("tokenPacks").unique());
    const res = await postJson(t, body, headers);
    expect(res.status).toBe(200);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await readPack()).toMatchObject({
      appUserId: "user_http",
      originalTransactionId: "pack_1",
      refunded: false,
    });
    const refund = eventBody({
      ...body.event,
      id: "refund_tokens",
      type: "CANCELLATION",
      price: -25.487,
    });
    const response = await postJson(t, refund, headers);
    expect(response.status).toBe(200);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await readPack()).toMatchObject({ refunded: true });
  } finally {
    vi.useRealTimers();
  }
});
