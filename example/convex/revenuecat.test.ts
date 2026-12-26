/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import revenuecat from "convex-revenuecat/test";
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api.js";
import schema from "./schema.js";

test("only a customer with the entitlement is premium", async () => {
  const t = convexTest(schema, import.meta.glob("./**/*.*s"));
  revenuecat.register(t);
  expect(await t.query(api.revenuecat.isPremium)).toBe(false);

  await revenuecat.setCustomer(t, "demo-user", {
    entitlements: [{ id: "premium", expiresAt: null }],
  });
  expect(await t.query(api.revenuecat.isPremium)).toBe(true);

  await revenuecat.setCustomer(t, "demo-user", {});
  expect(await t.query(api.revenuecat.isPremium)).toBe(false);
});

test("coins follow purchases and refunds, in any order", async () => {
  const t = convexTest(schema, import.meta.glob("./**/*.*s"));
  const send = (type: string, fields = {}) =>
    t.mutation(internal.revenuecat.onEvent, {
      event: {
        type,
        app_user_id: "demo-user",
        product_id: "coins_100",
        environment: "PRODUCTION",
        ...fields,
      },
    });
  const balance = () =>
    t.run(async (ctx) => {
      const rows = await ctx.db.query("coins").collect();
      return rows.reduce((sum, row) => sum + row.coins, 0);
    });
  await send("NON_RENEWING_PURCHASE");
  await send("NON_RENEWING_PURCHASE", { environment: "SANDBOX" });
  await send("RENEWAL", { product_id: "pro_monthly" });
  expect(await balance()).toBe(100);
  await send("CANCELLATION");
  expect(await balance()).toBe(0);
  await send("CANCELLATION");
  await send("NON_RENEWING_PURCHASE");
  expect(await balance()).toBe(0);
});
