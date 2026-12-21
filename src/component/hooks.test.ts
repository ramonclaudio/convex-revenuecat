/// <reference types="vite/client" />

import { createFunctionHandle } from "convex/server";
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api.js";
import { initConvexTest } from "./setup.test.js";

async function handleFor(
  t: ReturnType<typeof initConvexTest>,
  ref: Parameters<typeof createFunctionHandle>[0],
): Promise<string> {
  return await t.run(async () => createFunctionHandle(ref));
}

type ScheduledJob = {
  name: string;
  args: Record<string, unknown>;
  state: { kind: string };
};

async function scheduledJobsMatching(
  t: ReturnType<typeof initConvexTest>,
  nameSuffix: string,
): Promise<ScheduledJob[]> {
  return await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return jobs
      .filter((j) => j.name.endsWith(nameSuffix))
      .map((j) => ({
        name: j.name,
        args: (Array.isArray(j.args) ? j.args[0] : j.args) as Record<
          string,
          unknown
        >,
        state: j.state,
      }));
  });
}

function createPurchasePayload(overrides: {
  id: string;
  app_user_id: string;
  entitlement_ids?: string[];
  expiration_at_ms?: number;
  type?: string;
  original_transaction_id?: string;
  product_id?: string;
}) {
  return {
    type: overrides.type ?? "INITIAL_PURCHASE",
    id: overrides.id,
    app_id: "app_hooks",
    app_user_id: overrides.app_user_id,
    original_app_user_id: overrides.app_user_id,
    aliases: [],
    event_timestamp_ms: Date.now(),
    product_id: overrides.product_id ?? "premium_monthly",
    entitlement_ids: overrides.entitlement_ids ?? ["premium"],
    period_type: "NORMAL" as const,
    purchased_at_ms: Date.now(),
    expiration_at_ms:
      overrides.expiration_at_ms ?? Date.now() + 30 * 24 * 60 * 60 * 1000,
    transaction_id: `txn_${overrides.id}`,
    original_transaction_id:
      overrides.original_transaction_id ?? `txn_original_${overrides.id}`,
    store: "APP_STORE" as const,
    environment: "SANDBOX" as const,
    is_family_share: false,
  };
}

describe("lifecycle hooks", () => {
  describe("onEntitlementActivated", () => {
    test("fires on INITIAL_PURCHASE for each granted entitlement", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const payload = createPurchasePayload({
        id: "evt_hook_initial",
        app_user_id: "user_hook_initial",
        entitlement_ids: ["premium", "pro"],
      });

      await t.mutation(api.webhooks.process, {
        event: {
          id: payload.id,
          type: payload.type,
          app_user_id: payload.app_user_id,
          environment: payload.environment,
          store: payload.store,
        },
        payload,
        hooks: {
          onEntitlementActivated: handle,
        },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(2);
      const entIds = jobs
        .map((j) => (j.args as { entitlementId: string }).entitlementId)
        .sort();
      expect(entIds).toEqual(["premium", "pro"]);
      expect((jobs[0].args as { appUserId: string }).appUserId).toBe(
        "user_hook_initial",
      );
      expect((jobs[0].args as { productId?: string }).productId).toBe(
        "premium_monthly",
      );
    });

    test("does not fire when the entitlement was already active", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const userId = "user_hook_already_active";

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_hook_a1",
          type: "INITIAL_PURCHASE",
          app_user_id: userId,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_hook_a1",
          app_user_id: userId,
        }),
      });

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_hook_a2",
          type: "RENEWAL",
          app_user_id: userId,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_hook_a2",
          app_user_id: userId,
          type: "RENEWAL",
          original_transaction_id: "txn_original_evt_hook_a1",
        }),
        hooks: {
          onEntitlementActivated: handle,
        },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(0);
    });

    test("does not fire when the same webhook is retried (dedup)", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const payload = createPurchasePayload({
        id: "evt_hook_dedup",
        app_user_id: "user_hook_dedup",
      });

      await t.mutation(api.webhooks.process, {
        event: {
          id: payload.id,
          type: payload.type,
          app_user_id: payload.app_user_id,
          environment: payload.environment,
          store: payload.store,
        },
        payload,
        hooks: { onEntitlementActivated: handle },
      });

      await t.mutation(api.webhooks.process, {
        event: {
          id: payload.id,
          type: payload.type,
          app_user_id: payload.app_user_id,
          environment: payload.environment,
          store: payload.store,
        },
        payload,
        hooks: { onEntitlementActivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
    });
  });

  describe("onEntitlementDeactivated", () => {
    test("fires on EXPIRATION", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const userId = "user_hook_expire";

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_hook_e1",
          type: "INITIAL_PURCHASE",
          app_user_id: userId,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_hook_e1",
          app_user_id: userId,
        }),
      });

      const expirePayload = createPurchasePayload({
        id: "evt_hook_e2",
        app_user_id: userId,
        type: "EXPIRATION",
        expiration_at_ms: Date.now() - 1000,
        original_transaction_id: "txn_original_evt_hook_e1",
      });
      await t.mutation(api.webhooks.process, {
        event: {
          id: expirePayload.id,
          type: expirePayload.type,
          app_user_id: expirePayload.app_user_id,
          environment: expirePayload.environment,
          store: expirePayload.store,
        },
        payload: expirePayload,
        hooks: { onEntitlementDeactivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      expect((jobs[0].args as { entitlementId: string }).entitlementId).toBe(
        "premium",
      );
      expect((jobs[0].args as { appUserId: string }).appUserId).toBe(userId);
    });

    test("fires on refund CANCELLATION with CUSTOMER_SUPPORT", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const userId = "user_hook_refund";

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_hook_r1",
          type: "INITIAL_PURCHASE",
          app_user_id: userId,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_hook_r1",
          app_user_id: userId,
        }),
      });

      const cancelPayload = {
        ...createPurchasePayload({
          id: "evt_hook_r2",
          app_user_id: userId,
          type: "CANCELLATION",
          original_transaction_id: "txn_original_evt_hook_r1",
        }),
        cancel_reason: "CUSTOMER_SUPPORT",
      };
      await t.mutation(api.webhooks.process, {
        event: {
          id: cancelPayload.id,
          type: cancelPayload.type,
          app_user_id: cancelPayload.app_user_id,
          environment: cancelPayload.environment,
          store: cancelPayload.store,
        },
        payload: cancelPayload,
        hooks: { onEntitlementDeactivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
    });
  });

  describe("onEntitlementActivated + Deactivated together", () => {
    test("TRANSFER fires deactivate for source and activate for destination", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const source = "user_transfer_src";
      const dest = "user_transfer_dst";

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_t_seed",
          type: "INITIAL_PURCHASE",
          app_user_id: source,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_t_seed",
          app_user_id: source,
        }),
      });

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_transfer",
          type: "TRANSFER",
          app_id: "app_hooks",
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: {
          id: "evt_transfer",
          type: "TRANSFER",
          event_timestamp_ms: Date.now(),
          store: "APP_STORE",
          environment: "SANDBOX",
          transferred_from: [source],
          transferred_to: [dest],
          entitlement_ids: ["premium"],
        },
        hooks: {
          onEntitlementActivated: handle,
          onEntitlementDeactivated: handle,
        },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      const users = jobs
        .map((j) => (j.args as { appUserId: string }).appUserId)
        .sort();
      expect(users).toEqual([dest, source]);
    });
  });

  describe("sync path", () => {
    test("fires hooks when sync flips an entitlement active", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);

      await t.mutation(api.sync.ingest, {
        appUserId: "user_sync_hook",
        subscriber: {
          first_seen: "2024-01-01T00:00:00Z",
          entitlements: {
            premium: {
              expires_date: new Date(Date.now() + 86400000).toISOString(),
              product_identifier: "monthly",
              purchase_date: "2024-01-01T00:00:00Z",
            },
          },
          subscriptions: {
            monthly: {
              store: "APP_STORE",
              is_sandbox: false,
              period_type: "normal",
              expires_date: new Date(Date.now() + 86400000).toISOString(),
              purchase_date: "2024-01-01T00:00:00Z",
              original_purchase_date: "2024-01-01T00:00:00Z",
              store_transaction_id: "txn_sync_hook",
            },
          },
        },
        hooks: { onEntitlementActivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      expect((jobs[0].args as { entitlementId: string }).entitlementId).toBe(
        "premium",
      );
    });

    test("fires deactivate hook when sync catches an expired entitlement", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const userId = "user_sync_expire";

      await t.mutation(api.sync.ingest, {
        appUserId: userId,
        subscriber: {
          first_seen: "2024-01-01T00:00:00Z",
          entitlements: {
            premium: {
              expires_date: new Date(Date.now() + 86400000).toISOString(),
              product_identifier: "monthly",
              purchase_date: "2024-01-01T00:00:00Z",
            },
          },
          subscriptions: {
            monthly: {
              store: "APP_STORE",
              is_sandbox: false,
              period_type: "normal",
              expires_date: new Date(Date.now() + 86400000).toISOString(),
              purchase_date: "2024-01-01T00:00:00Z",
              original_purchase_date: "2024-01-01T00:00:00Z",
              store_transaction_id: "txn_sync_exp",
            },
          },
        },
      });

      await t.mutation(api.sync.ingest, {
        appUserId: userId,
        subscriber: {
          first_seen: "2024-01-01T00:00:00Z",
          entitlements: {
            premium: {
              expires_date: new Date(Date.now() - 1000).toISOString(),
              product_identifier: "monthly",
              purchase_date: "2024-01-01T00:00:00Z",
            },
          },
          subscriptions: {
            monthly: {
              store: "APP_STORE",
              is_sandbox: false,
              period_type: "normal",
              expires_date: new Date(Date.now() - 1000).toISOString(),
              purchase_date: "2024-01-01T00:00:00Z",
              original_purchase_date: "2024-01-01T00:00:00Z",
              store_transaction_id: "txn_sync_exp",
            },
          },
        },
        hooks: { onEntitlementDeactivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      expect((jobs[0].args as { entitlementId: string }).entitlementId).toBe(
        "premium",
      );
    });
  });

  describe("onCustomerDeleted", () => {
    test("fires after purge", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_purge_seed",
          type: "INITIAL_PURCHASE",
          app_user_id: "user_purge_hook",
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_purge_seed",
          app_user_id: "user_purge_hook",
        }),
      });

      await t.mutation(api.customers.purge, {
        appUserId: "user_purge_hook",
        onCustomerDeleted: handle,
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      expect((jobs[0].args as { appUserId: string }).appUserId).toBe(
        "user_purge_hook",
      );
    });

    test("does not fire when hook is omitted", async () => {
      const t = initConvexTest();

      await t.mutation(api.customers.purge, { appUserId: "ghost_user" });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(0);
    });
  });

  describe("args + sourceEventType", () => {
    test("onEntitlementActivated receives the full arg shape including sourceEventType", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const now = Date.now();
      const payload = {
        ...createPurchasePayload({
          id: "evt_args_shape",
          app_user_id: "user_args_shape",
        }),
        ownership_type: "FAMILY_SHARED",
        purchased_at_ms: now,
        expiration_at_ms: now + 30 * 24 * 60 * 60 * 1000,
      };
      await t.mutation(api.webhooks.process, {
        event: {
          id: payload.id,
          type: payload.type,
          app_user_id: payload.app_user_id,
          environment: payload.environment,
          store: payload.store,
        },
        payload,
        hooks: { onEntitlementActivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      const args = jobs[0].args as {
        appUserId: string;
        entitlementId: string;
        productId?: string;
        purchasedAtMs?: number;
        expiresAtMs?: number;
        store?: string;
        ownershipType?: string;
        isSandbox: boolean;
        sourceEventType: string;
      };
      expect(args.appUserId).toBe("user_args_shape");
      expect(args.entitlementId).toBe("premium");
      expect(args.productId).toBe("premium_monthly");
      expect(args.store).toBe("APP_STORE");
      expect(args.ownershipType).toBe("FAMILY_SHARED");
      expect(args.isSandbox).toBe(true);
      expect(args.sourceEventType).toBe("INITIAL_PURCHASE");
      expect(args.purchasedAtMs).toBeDefined();
      expect(args.expiresAtMs).toBeDefined();
    });

    test("sync-driven transitions report sourceEventType='SYNC'", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);

      await t.mutation(api.sync.ingest, {
        appUserId: "user_sync_src",
        subscriber: {
          first_seen: "2024-01-01T00:00:00Z",
          entitlements: {
            premium: {
              expires_date: new Date(Date.now() + 86400000).toISOString(),
              product_identifier: "monthly",
              purchase_date: "2024-01-01T00:00:00Z",
            },
          },
          subscriptions: {
            monthly: {
              store: "APP_STORE",
              is_sandbox: false,
              period_type: "normal",
              expires_date: new Date(Date.now() + 86400000).toISOString(),
              purchase_date: "2024-01-01T00:00:00Z",
              original_purchase_date: "2024-01-01T00:00:00Z",
              store_transaction_id: "txn_sync_src",
            },
          },
        },
        hooks: { onEntitlementActivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      expect(
        (jobs[0].args as { sourceEventType: string }).sourceEventType,
      ).toBe("SYNC");
    });

    test("onEntitlementDeactivated reports previous entitlement state", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const userId = "user_deact_args";

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_deact_args_1",
          type: "INITIAL_PURCHASE",
          app_user_id: userId,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_deact_args_1",
          app_user_id: userId,
        }),
      });

      const expirePayload = createPurchasePayload({
        id: "evt_deact_args_2",
        app_user_id: userId,
        type: "EXPIRATION",
        expiration_at_ms: Date.now() - 1000,
        original_transaction_id: "txn_original_evt_deact_args_1",
      });
      await t.mutation(api.webhooks.process, {
        event: {
          id: expirePayload.id,
          type: expirePayload.type,
          app_user_id: expirePayload.app_user_id,
          environment: expirePayload.environment,
          store: expirePayload.store,
        },
        payload: expirePayload,
        hooks: { onEntitlementDeactivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(1);
      const args = jobs[0].args as {
        sourceEventType: string;
        store?: string;
        productId?: string;
      };
      expect(args.sourceEventType).toBe("EXPIRATION");
      expect(args.productId).toBe("premium_monthly");
      expect(args.store).toBe("APP_STORE");
    });
  });

  describe("rollback safety", () => {
    test("UNKNOWN event types don't snapshot and don't fire hooks", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_unknown_rollback",
          type: "FUTURE_UNKNOWN_EVENT",
          app_user_id: "user_rollback",
          environment: "SANDBOX",
        },
        payload: {
          id: "evt_unknown_rollback",
          type: "FUTURE_UNKNOWN_EVENT",
          event_timestamp_ms: Date.now(),
          app_user_id: "user_rollback",
          environment: "SANDBOX",
        },
        hooks: { onEntitlementActivated: handle },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(0);
    });

    test("schedules don't fire for events that don't change state", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_test",
          type: "TEST",
          environment: "SANDBOX",
        },
        payload: {
          id: "evt_test",
          type: "TEST",
          event_timestamp_ms: Date.now(),
          environment: "SANDBOX",
        },
        hooks: {
          onEntitlementActivated: handle,
          onEntitlementDeactivated: handle,
        },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(0);
    });
  });

  describe("aliases coverage", () => {
    test("SUBSCRIBER_ALIAS migration fires hooks using the aliases array", async () => {
      const t = initConvexTest();
      const handle = await handleFor(t, internal.lib.noop);
      const anon = "$RCAnonymousID:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const real = "user_real";

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_alias_seed",
          type: "INITIAL_PURCHASE",
          app_user_id: anon,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: createPurchasePayload({
          id: "evt_alias_seed",
          app_user_id: anon,
        }),
      });

      await t.mutation(api.webhooks.process, {
        event: {
          id: "evt_alias_migrate",
          type: "SUBSCRIBER_ALIAS",
          app_user_id: real,
          environment: "SANDBOX",
          store: "APP_STORE",
        },
        payload: {
          id: "evt_alias_migrate",
          type: "SUBSCRIBER_ALIAS",
          app_user_id: real,
          original_app_user_id: anon,
          aliases: [anon, real],
          event_timestamp_ms: Date.now(),
          store: "APP_STORE",
          environment: "SANDBOX",
        },
        hooks: {
          onEntitlementActivated: handle,
          onEntitlementDeactivated: handle,
        },
      });

      const jobs = await scheduledJobsMatching(t, "noop");
      const users = jobs
        .map((j) => (j.args as { appUserId: string }).appUserId)
        .sort();
      expect(users).toEqual([anon, real].sort());
    });
  });

  describe("hook absence", () => {
    test("webhook processes normally with no hooks configured", async () => {
      const t = initConvexTest();
      const payload = createPurchasePayload({
        id: "evt_no_hooks",
        app_user_id: "user_no_hooks",
      });

      const result = await t.mutation(api.webhooks.process, {
        event: {
          id: payload.id,
          type: payload.type,
          app_user_id: payload.app_user_id,
          environment: payload.environment,
          store: payload.store,
        },
        payload,
      });

      expect(result.processed).toBe(true);

      const jobs = await scheduledJobsMatching(t, "noop");
      expect(jobs).toHaveLength(0);
    });
  });
});

describe("consumable hooks", () => {
  // Adapted from https://www.revenuecat.com/docs/integrations/webhooks/sample-events
  const purchase = {
    ...createPurchasePayload({
      id: "buy",
      app_user_id: "buyer",
      type: "NON_RENEWING_PURCHASE",
      product_id: "2100_tokens",
      entitlement_ids: [],
      original_transaction_id: "tx1",
    }),
    transaction_id: "tx1",
    expiration_at_ms: undefined,
    price: 25.487,
    price_in_purchased_currency: 32.99,
    currency: "CAD",
  };
  const refund = {
    ...purchase,
    id: "refund",
    type: "CANCELLATION",
    cancel_reason: "CUSTOMER_SUPPORT",
  };

  function send(
    t: ReturnType<typeof initConvexTest>,
    payload: typeof purchase,
    hooks?: { onConsumablePurchased?: string; onConsumableRefunded?: string },
  ) {
    const { id, type, app_user_id, environment, store } = payload;
    return t.mutation(api.webhooks.process, {
      event: { id, type, app_user_id, environment, store },
      payload,
      hooks,
    });
  }

  test("two purchases of one product remain individually refundable", async () => {
    const t = initConvexTest();
    const handle = await handleFor(t, internal.lib.noopConsumable);
    const hooks = {
      onConsumablePurchased: handle,
      onConsumableRefunded: handle,
    };
    await send(t, purchase, hooks);
    await send(t, { ...purchase, event_timestamp_ms: Date.now() + 1 }, hooks);
    await send(t, { ...purchase, id: "other_delivery" }, hooks);
    await send(
      t,
      {
        ...purchase,
        id: "buy_again",
        original_transaction_id: "tx2",
        transaction_id: "tx2",
        entitlement_ids: ["a", "b"],
      },
      hooks,
    );
    await send(t, refund, hooks);
    await send(t, { ...refund, id: "refund_again" }, hooks);
    const jobs = await scheduledJobsMatching(t, "noopConsumable");
    expect(jobs.map((job) => job.args)).toMatchObject([
      {
        eventId: "buy",
        appUserId: "buyer",
        appId: "app_hooks",
        productId: "2100_tokens",
        store: "APP_STORE",
        isSandbox: true,
        transactionId: "tx1",
        originalTransactionId: "tx1",
        purchasedAtMs: purchase.purchased_at_ms,
        eventTimestampMs: purchase.event_timestamp_ms,
        priceUsd: 25.487,
        priceInPurchasedCurrency: 32.99,
        currency: "CAD",
        sourceEventType: "NON_RENEWING_PURCHASE",
      },
      { eventId: "buy_again", transactionId: "tx2" },
      {
        eventId: "refund",
        transactionId: "tx1",
        sourceEventType: "CANCELLATION",
      },
    ]);
    const rows = await t.query(api.subscriptions.getConsumables, {
      appUserId: "buyer",
    });
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.transactionId === "tx1")?.refundedAtMs).toBe(
      refund.event_timestamp_ms,
    );
    expect(
      rows.find((r) => r.transactionId === "tx2")?.refundedAtMs,
    ).toBeUndefined();
    const receipts = await t.run((ctx) =>
      ctx.db.query("webhookEvents").collect(),
    );
    expect(receipts.filter((r) => r.eventId === "buy")).toHaveLength(1);
  });

  test.each([{ type: "REFUND" }, { type: "CANCELLATION", price: -1 }])(
    "recognizes refund $type without a change in access",
    async (event) => {
      const t = initConvexTest();
      const onConsumableRefunded = await handleFor(
        t,
        internal.lib.noopConsumable,
      );
      await send(t, purchase);
      await send(
        t,
        { ...purchase, id: "ordinary", type: "CANCELLATION" },
        { onConsumableRefunded },
      );
      await send(
        t,
        { ...purchase, ...event, id: "return" },
        { onConsumableRefunded },
      );
      const jobs = await scheduledJobsMatching(t, "noopConsumable");
      expect(jobs.map((job) => job.args.eventId)).toEqual(["return"]);
    },
  );

  test("the first purchase webhook still fires after a REST import", async () => {
    const t = initConvexTest();
    const onConsumablePurchased = await handleFor(
      t,
      internal.lib.noopConsumable,
    );
    await t.mutation(api.sync.ingest, {
      appUserId: "buyer",
      subscriber: {
        non_subscriptions: {
          "2100_tokens": [
            {
              id: "rc1",
              store_transaction_id: "tx1",
              store: "app_store",
              is_sandbox: true,
            },
          ],
        },
      },
    });
    await send(t, purchase, { onConsumablePurchased });
    expect(await scheduledJobsMatching(t, "noopConsumable")).toHaveLength(1);
  });

  test("ignores subscription refunds and a purchase already refunded on arrival", async () => {
    const t = initConvexTest();
    const handle = await handleFor(t, internal.lib.noopConsumable);
    const hooks = {
      onConsumablePurchased: handle,
      onConsumableRefunded: handle,
    };
    await send(t, { ...purchase, type: "INITIAL_PURCHASE", id: "sub" }, hooks);
    await send(t, refund, hooks);
    await send(
      t,
      {
        ...refund,
        id: "early",
        original_transaction_id: "early",
        transaction_id: "early",
        product_id: "coins",
      },
      hooks,
    );
    await send(
      t,
      {
        ...purchase,
        original_transaction_id: "early",
        transaction_id: "early",
        product_id: "coins",
        entitlement_ids: ["tokens"],
      },
      hooks,
    );
    expect(await scheduledJobsMatching(t, "noopConsumable")).toHaveLength(0);
    expect(
      await t.query(api.entitlements.check, {
        appUserId: "buyer",
        entitlementId: "tokens",
      }),
    ).toBe(false);
  });

  test("schedules nothing without hooks", async () => {
    const t = initConvexTest();
    await send(t, purchase);
    await send(t, refund);
    expect(await scheduledJobsMatching(t, "")).toHaveLength(0);
  });
});
