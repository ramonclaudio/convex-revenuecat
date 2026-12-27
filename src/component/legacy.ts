import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import {
  internalMutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server.js";
import type { Entitlement } from "./schema.js";
import { readOf, scheduleRead, SPACING, subscriberOf } from "./tables.js";

const USER_TABLES = [
  "customers",
  "subscriptions",
  "entitlements",
  "experiments",
  "invoices",
  "transferParticipants",
  "virtualCurrencyBalances",
  "virtualCurrencyTransactions",
  "webhookEvents",
] as const;
const HISTORY_TABLES = [...USER_TABLES, "transfers", "rateLimits"] as const;

export async function legacyEntitlements(
  ctx: QueryCtx,
  appUserId: string,
): Promise<Entitlement[]> {
  const rows = await ctx.db
    .query("entitlements")
    .withIndex("by_app_user", (q) => q.eq("appUserId", appUserId))
    .collect();
  return rows
    .filter((e) => e.isActive && (e.expiresAtMs ?? Infinity) > Date.now())
    .map((e) => ({ id: e.entitlementId, expiresAt: e.expiresAtMs ?? null }));
}

/** Whether someone who hasn't been read yet has access through their old rows. */
const isNeeded = async (ctx: QueryCtx, appUserId: string) =>
  !(await subscriberOf(ctx, appUserId)) &&
  (await legacyEntitlements(ctx, appUserId)).length > 0;

export async function deleteLegacy(
  ctx: MutationCtx,
  appUserId: string,
): Promise<void> {
  for (const table of USER_TABLES) {
    const rows = await ctx.db
      .query(table)
      .withIndex("by_app_user", (q) => q.eq("appUserId", appUserId))
      .collect();
    for (const { _id, transferId } of rows) {
      await ctx.db.delete(table, _id);
      if (transferId && (await ctx.db.get("transfers", transferId)))
        await ctx.db.delete("transfers", transferId);
    }
  }
}

export const upgrade = internalMutation({
  args: { cursor: v.union(v.string(), v.null()), queued: v.number() },
  returns: v.null(),
  handler: async (ctx, { cursor, queued }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("entitlements")
      .paginate({ cursor, numItems: 200 });
    let count = queued;
    for (const { appUserId } of page) {
      if (await readOf(ctx, appUserId)) continue;
      await scheduleRead(ctx, appUserId, Date.now() + count++ * SPACING);
    }
    if (!isDone)
      await ctx.scheduler.runAfter(0, internal.legacy.upgrade, {
        cursor: continueCursor,
        queued: count,
      });
    return null;
  },
});

export const purge = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    for (const table of HISTORY_TABLES) {
      let deleted = 0;
      for (const row of await ctx.db.query(table).take(500)) {
        if ("entitlementId" in row && (await isNeeded(ctx, row.appUserId)))
          continue;
        await ctx.db.delete(table, row._id);
        deleted++;
      }
      if (deleted === 0) continue;
      await ctx.scheduler.runAfter(0, internal.legacy.purge, {});
      return null;
    }
    return null;
  },
});
