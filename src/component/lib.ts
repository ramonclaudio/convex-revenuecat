import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { deleteLegacy, legacyEntitlements } from "./legacy.js";
import { snapshot } from "./schema.js";
import { readOf, scheduleRead, stopReading, subscriberOf } from "./tables.js";

const REFRESH_EVERY = 10_000;

export const hasEntitlement = query({
  args: { appUserId: v.string(), entitlementId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { appUserId, entitlementId }) => {
    const row = await subscriberOf(ctx, appUserId);
    const entitlements =
      row?.entitlements ?? (await legacyEntitlements(ctx, appUserId));
    return entitlements.some((e) => e.id === entitlementId);
  },
});

export const getCustomer = query({
  args: { appUserId: v.string() },
  returns: v.union(snapshot, v.null()),
  handler: async (ctx, { appUserId }) => {
    const row = await subscriberOf(ctx, appUserId);
    if (row)
      return {
        entitlements: row.entitlements,
        subscriptions: row.subscriptions,
      };
    const entitlements = await legacyEntitlements(ctx, appUserId);
    return entitlements.length ? { entitlements, subscriptions: [] } : null;
  },
});

export const refresh = mutation({
  args: { appUserId: v.string() },
  returns: v.null(),
  handler: async (ctx, { appUserId }) => {
    const refreshedAt = (await readOf(ctx, appUserId))?.refreshedAt ?? 0;
    const now = Date.now();
    if (refreshedAt > now) return null;
    const dueAt = Math.max(now, refreshedAt + REFRESH_EVERY);
    await scheduleRead(ctx, appUserId, dueAt, {
      refreshedAt: dueAt,
      attempts: 0,
      deleted: undefined,
    });
    return null;
  },
});

export const deleteCustomer = mutation({
  args: { appUserId: v.string() },
  returns: v.null(),
  handler: async (ctx, { appUserId }) => {
    const subscriber = await subscriberOf(ctx, appUserId);
    if (subscriber) await ctx.db.delete("subscribers", subscriber._id);
    await stopReading(ctx, appUserId);
    await deleteLegacy(ctx, appUserId);
    return null;
  },
});
