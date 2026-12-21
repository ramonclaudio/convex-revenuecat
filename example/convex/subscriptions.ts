import { v } from "convex/values";
import { internalMutation, query } from "./_generated/server.js";
import { components } from "./_generated/api.js";
import { consumableHookArgs, RevenueCat } from "convex-revenuecat";

const revenuecat = new RevenueCat(components.revenuecat, {
  REVENUECAT_WEBHOOK_AUTH: process.env.REVENUECAT_WEBHOOK_AUTH,
});

export const {
  getActiveEntitlements,
  getAllEntitlements,
  getActiveSubscriptions,
  getAllSubscriptions,
  getConsumables,
  getSubscriptionsInGracePeriod,
  getCustomer,
  getEntitlement,
  hasEntitlement,
  hasAnyEntitlement,
  isSubscriber,
  isInTrial,
  wasInTrialEver,
  getLatestSubscription,
  getRenewsAtMs,
  getExpiresAtMs,
  getExperiment,
  getExperiments,
  getInvoices,
  getVirtualCurrencyBalance,
  getVirtualCurrencyBalances,
  getVirtualCurrencyTransactions,
} = revenuecat.api();

export const checkPremium = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated");
    return await revenuecat.hasEntitlement(ctx, {
      appUserId: identity.subject,
      entitlementId: "premium",
    });
  },
});

function tokenPackHandler(refunded: boolean) {
  return internalMutation({
    args: consumableHookArgs,
    returns: v.null(),
    handler: async (
      ctx,
      { appUserId, productId, originalTransactionId, isSandbox },
    ) => {
      if (productId !== "2100_tokens" || isSandbox) return null;
      const pack = await ctx.db
        .query("tokenPacks")
        .withIndex("by_original_transaction_id", (q) =>
          q.eq("originalTransactionId", originalTransactionId),
        )
        .unique();
      // The refund job can finish before the purchase job.
      if (!pack) {
        await ctx.db.insert("tokenPacks", {
          appUserId,
          originalTransactionId,
          refunded,
        });
      } else if (refunded) {
        await ctx.db.patch(pack._id, { refunded: true });
      }
      return null;
    },
  });
}

export const recordTokenPack = tokenPackHandler(false);
export const refundTokenPack = tokenPackHandler(true);
