import { v } from "convex/values";
import {
  accessChangeArgs,
  eventArgs,
  RevenueCat,
  vCustomer,
} from "convex-revenuecat";
import { components } from "./_generated/api.js";
import { internalMutation, mutation, query } from "./_generated/server.js";

const revenuecat = new RevenueCat(components.revenuecat);

// The demo has one user. A real app gets this from ctx.auth, never from an argument.
const appUserId = "demo-user";

export const isPremium = query({
  args: {},
  returns: v.boolean(),
  handler: (ctx) =>
    revenuecat.hasEntitlement(ctx, { appUserId, entitlementId: "premium" }),
});

export const customer = query({
  args: {},
  returns: v.union(vCustomer, v.null()),
  handler: (ctx) => revenuecat.getCustomer(ctx, { appUserId }),
});

export const refresh = mutation({
  args: {},
  returns: v.null(),
  handler: (ctx) => revenuecat.refresh(ctx, { appUserId }),
});

export const onAccessChange = internalMutation({
  args: accessChangeArgs,
  returns: v.null(),
  handler: async (ctx, change) => {
    await ctx.db.insert("accessChanges", change);
    return null;
  },
});

export const accessChanges = query({
  args: {},
  handler: (ctx) => ctx.db.query("accessChanges").order("desc").take(20),
});

const COINS: Record<string, number> = { coins_100: 100 };
const CHANGE: Record<string, number> = {
  NON_RENEWING_PURCHASE: 1,
  CANCELLATION: -1,
  REFUND_REVERSED: 1,
};

export const onEvent = internalMutation({
  args: eventArgs,
  returns: v.null(),
  handler: async (ctx, { event }) => {
    const coins = (COINS[event.product_id] ?? 0) * (CHANGE[event.type] ?? 0);
    if (coins && event.environment === "PRODUCTION")
      await ctx.db.insert("coins", { appUserId: event.app_user_id, coins });
    return null;
  },
});
