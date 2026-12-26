import { compareValues, type Infer, v } from "convex/values";
import { internal } from "./_generated/api.js";
import {
  env,
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server.js";
import { deleteLegacyEntitlements, legacyEntitlements } from "./legacy.js";
import { readCustomer, RevenueCatError } from "./revenuecat.js";
import { names, snapshot } from "./schema.js";
import {
  NEVER,
  readOf,
  scheduleRead,
  SPACING,
  subscriberOf,
} from "./tables.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DEBOUNCE = 250;
const AFTER_EXPIRY = 1_000;
const RECHECK = 7 * 24 * HOUR;
const OUTAGE_GRACE = HOUR;
const NOT_FOUND_ATTEMPTS = 5;

export async function requestRead(
  ctx: MutationCtx,
  appUserId: string,
): Promise<void> {
  if ((await readOf(ctx, appUserId))?.deleted) return;
  await scheduleRead(ctx, appUserId, Date.now() + DEBOUNCE, { attempts: 0 });
}

export const read = internalAction({
  args: { appUserId: v.string() },
  returns: v.null(),
  handler: async (ctx, { appUserId }) => {
    const startedAt = Date.now();
    try {
      const cached = await ctx.runQuery(internal.sync.getNames, {});
      const result = await readCustomer(env, appUserId, cached);
      await ctx.runMutation(internal.sync.save, {
        appUserId,
        startedAt,
        ...result,
      });
    } catch (error) {
      const { status, waitMs } =
        error instanceof RevenueCatError ? error : { status: 0, waitMs: 0 };
      console.error(
        `[revenuecat] ${error instanceof Error ? error.message : String(error)}`,
      );
      await ctx.runMutation(internal.sync.fail, {
        appUserId,
        startedAt,
        status,
        waitMs,
      });
    }
    return null;
  },
});

async function store(
  ctx: MutationCtx,
  appUserId: string,
  next: Infer<typeof snapshot>,
): Promise<void> {
  const row = await subscriberOf(ctx, appUserId);
  const before =
    row?.entitlements ?? (await legacyEntitlements(ctx, appUserId));
  if (!row) {
    await ctx.db.insert("subscribers", { appUserId, ...next });
    await deleteLegacyEntitlements(ctx, appUserId);
  } else if (
    compareValues(
      { entitlements: before, subscriptions: row.subscriptions },
      { entitlements: next.entitlements, subscriptions: next.subscriptions },
    ) !== 0
  )
    await ctx.db.patch("subscribers", row._id, next);
  if (!env.ON_ACCESS_CHANGE) return;
  const changes = [
    ...next.entitlements
      .filter((e) => !before.some((b) => b.id === e.id))
      .map((e) => ({ ...e, active: true })),
    ...before
      .filter((b) => !next.entitlements.some((e) => e.id === b.id))
      .map((b) => ({ ...b, active: false })),
  ];
  for (const { id: entitlementId, active, expiresAt } of changes)
    await ctx.scheduler.runAfter(0, env.ON_ACCESS_CHANGE, {
      appUserId,
      entitlementId,
      active,
      expiresAt,
    });
}

export const save = internalMutation({
  args: {
    appUserId: v.string(),
    startedAt: v.number(),
    snapshot,
    names: v.union(names, v.null()),
    mergedInto: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.names) {
      const old = await ctx.db.query("names").first();
      if (old) await ctx.db.replace("names", old._id, args.names);
      else await ctx.db.insert("names", args.names);
    }
    const row = await readOf(ctx, args.appUserId);
    if (!row || row.deleted || row.readAt > args.startedAt) return null;
    const { entitlements } = args.snapshot;
    const soonest = Math.min(
      args.startedAt + RECHECK,
      ...entitlements.map((e) => (e.expiresAt ?? NEVER) + AFTER_EXPIRY),
    );
    const retryAt = args.startedAt + MINUTE;
    const dueAt = !entitlements.length
      ? NEVER
      : soonest > args.startedAt
        ? soonest
        : retryAt;
    await scheduleRead(ctx, args.appUserId, dueAt, {
      readAt: args.startedAt,
      attempts: 0,
    });
    await store(ctx, args.appUserId, args.snapshot);
    for (const appUserId of args.mergedInto) await requestRead(ctx, appUserId);
    return null;
  },
});

export const fail = internalMutation({
  args: {
    appUserId: v.string(),
    startedAt: v.number(),
    status: v.number(),
    waitMs: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { appUserId, startedAt, status, waitMs }) => {
    const row = await readOf(ctx, appUserId);
    if (!row || row.deleted || row.readAt > startedAt) return null;
    const subscriber = await subscriberOf(ctx, appUserId);
    const attempts = status === 429 ? row.attempts : row.attempts + 1;
    const backoff = Math.min(5_000 * 2 ** row.attempts, HOUR);
    const missing = status === 404 && attempts >= NOT_FOUND_ATTEMPTS;
    const wait = missing
      ? subscriber
        ? 24 * HOUR
        : NEVER
      : Math.max(waitMs, backoff) * (1 + Math.random() / 4);
    const now = Date.now();
    const cutoffs = (subscriber?.entitlements ?? [])
      .map((e) => (e.expiresAt ?? NEVER) + OUTAGE_GRACE)
      .filter((at) => at > now);
    const dueAt = Math.min(now + wait, NEVER, ...cutoffs);
    await scheduleRead(ctx, appUserId, dueAt, { attempts });
    if (!subscriber) return null;
    const cutoff = now - OUTAGE_GRACE;
    const entitlements = subscriber.entitlements.filter(
      (e) => (e.expiresAt ?? NEVER) > cutoff,
    );
    if (entitlements.length < subscriber.entitlements.length)
      await store(ctx, appUserId, {
        entitlements,
        subscriptions: subscriber.subscriptions,
      });
    return null;
  },
});

export const getNames = internalQuery({
  args: {},
  returns: v.union(names, v.null()),
  handler: async (ctx) => {
    const row = await ctx.db.query("names").first();
    return (
      row && {
        entitlements: row.entitlements,
        products: row.products,
        loadedAt: row.loadedAt,
      }
    );
  },
});

export const refreshAll = internalMutation({
  args: { cursor: v.optional(v.string()), queued: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { cursor = null, queued = 0 }) => {
    const { page, isDone, continueCursor } = await ctx.db
      .query("subscribers")
      .paginate({ cursor, numItems: 200 });
    const now = Date.now();
    for (const [i, { appUserId }] of page.entries())
      await scheduleRead(ctx, appUserId, now + (queued + i) * SPACING);
    if (!isDone)
      await ctx.scheduler.runAfter(0, internal.sync.refreshAll, {
        cursor: continueCursor,
        queued: queued + page.length,
      });
    return null;
  },
});

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("reads")
      .withIndex("by_due_at", (q) => q.lt("dueAt", now - MINUTE))
      .take(200);
    for (const [i, { appUserId }] of due.entries())
      await scheduleRead(ctx, appUserId, now + i * 250);
    return null;
  },
});

export const forgetEvents = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const old = await ctx.db
      .query("events")
      .withIndex("by_creation_time", (q) =>
        q.lt("_creationTime", Date.now() - 30 * 24 * HOUR),
      )
      .take(1_000);
    for (const { _id } of old) await ctx.db.delete("events", _id);
    if (old.length === 1_000)
      await ctx.scheduler.runAfter(0, internal.sync.forgetEvents, {});
    return null;
  },
});
