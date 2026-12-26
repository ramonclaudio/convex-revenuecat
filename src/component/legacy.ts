import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import {
  internalMutation,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server.js";
import type { Entitlement } from "./schema.js";
import { readOf, scheduleRead, SPACING } from "./tables.js";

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
const HISTORY_TABLES = [
  ...USER_TABLES.filter((table) => table !== "entitlements"),
  "transfers",
  "rateLimits",
] as const;

const entitlementRows = (ctx: QueryCtx, appUserId: string) =>
  ctx.db
    .query("entitlements")
    .withIndex("by_app_user", (q) => q.eq("appUserId", appUserId))
    .collect();

export async function legacyEntitlements(
  ctx: QueryCtx,
  appUserId: string,
): Promise<Entitlement[]> {
  const rows = await entitlementRows(ctx, appUserId);
  return rows
    .filter((e) => e.isActive && (e.expiresAtMs ?? Infinity) > Date.now())
    .map((e) => ({ id: e.entitlementId, expiresAt: e.expiresAtMs ?? null }));
}

export async function deleteLegacyEntitlements(
  ctx: MutationCtx,
  appUserId: string,
): Promise<void> {
  for (const { _id } of await entitlementRows(ctx, appUserId))
    await ctx.db.delete("entitlements", _id);
}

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
    for (const { _id, appUserId, isActive } of page) {
      if (!isActive) await ctx.db.delete("entitlements", _id);
      if (!isActive || (await readOf(ctx, appUserId))) continue;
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
      const rows = await ctx.db.query(table).take(500);
      for (const { _id } of rows) await ctx.db.delete(table, _id);
      if (rows.length === 0) continue;
      await ctx.scheduler.runAfter(0, internal.legacy.purge, {});
      return null;
    }
    return null;
  },
});
