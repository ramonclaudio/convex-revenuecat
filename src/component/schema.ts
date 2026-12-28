import { defineSchema, defineTable } from "convex/server";
import { type Infer, v } from "convex/values";

export const entitlement = v.object({
  id: v.string(),
  expiresAt: v.union(v.number(), v.null()),
});

const subscription = v.object({
  id: v.string(),
  productId: v.union(v.string(), v.null()),
  entitlementIds: v.array(v.string()),
  store: v.string(),
  status: v.string(),
  givesAccess: v.boolean(),
  willRenew: v.boolean(),
  isSandbox: v.boolean(),
  startedAt: v.number(),
  periodEndsAt: v.union(v.number(), v.null()),
  managementUrl: v.union(v.string(), v.null()),
});

export const snapshot = v.object({
  entitlements: v.array(entitlement),
  subscriptions: v.array(subscription),
});

/** RevenueCat's internal IDs and the names apps use for them. */
export const names = v.record(v.string(), v.string());

export type Entitlement = Infer<typeof entitlement>;
export type Subscription = Infer<typeof subscription>;
export type Customer = Infer<typeof snapshot>;
export type Names = Infer<typeof names>;

const legacy = defineTable(v.any()).index("by_app_user", ["appUserId"]);

export default defineSchema({
  subscribers: defineTable({ appUserId: v.string(), ...snapshot.fields }).index(
    "by_app_user_id",
    ["appUserId"],
  ),
  reads: defineTable({
    appUserId: v.string(),
    dueAt: v.number(),
    readAt: v.number(),
    attempts: v.number(),
    newsAt: v.optional(v.number()),
    jobId: v.optional(v.id("_scheduled_functions")),
    deleted: v.optional(v.boolean()),
  })
    .index("by_app_user_id", ["appUserId"])
    .index("by_due_at", ["dueAt"]),
  events: defineTable({ eventId: v.string() }).index("by_event_id", [
    "eventId",
  ]),
  names: defineTable({ names }),
  customers: legacy,
  subscriptions: legacy,
  entitlements: legacy,
  experiments: legacy,
  invoices: legacy,
  transferParticipants: legacy,
  virtualCurrencyBalances: legacy,
  virtualCurrencyTransactions: legacy,
  webhookEvents: legacy,
  transfers: defineTable(v.any()),
  rateLimits: defineTable(v.any()),
});
