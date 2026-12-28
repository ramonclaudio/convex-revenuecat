import { compareValues, v } from "convex/values";
import { internal } from "./_generated/api.js";
import {
  env,
  internalAction,
  internalMutation,
  type MutationCtx,
} from "./_generated/server.js";
import { deleteLegacy, legacyEntitlements } from "./legacy.js";
import {
  lookUpNames,
  readAliases,
  readCustomer,
  RevenueCatError,
  withNames,
} from "./revenuecat.js";
import { type Customer, type Names, names, snapshot } from "./schema.js";
import {
  isAnonymous,
  lastRead,
  NEVER,
  nextSlot,
  readOf,
  scheduleRead,
  SPACING,
  subscriberOf,
  succeeded,
} from "./tables.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const EVENT_GAP = 250;
const AFTER_EXPIRY = 1_000;
const RECHECK = 7 * 24 * HOUR;
const OUTAGE_GRACE = 72 * HOUR;
/** RevenueCat's API can lag behind its webhooks, so it's read again after one. */
const CHECKS = [5_000, 30_000];
const NOT_FOUND_ATTEMPTS = 5;
const MAX_NAMES = 1_024;

export async function requestRead(
  ctx: MutationCtx,
  appUserId: string,
  newsAt = Date.now(),
): Promise<void> {
  const row = await readOf(ctx, appUserId);
  if (row?.deleted && !isAnonymous(appUserId)) return;
  await scheduleRead(ctx, appUserId, nextSlot(row, EVENT_GAP), {
    newsAt: Math.max(newsAt, row?.newsAt ?? 0),
  });
}

/** Deletes the customer. The mark stays, so a late webhook can't bring them back. */
export async function forget(
  ctx: MutationCtx,
  appUserId: string,
  dueAt = NEVER,
): Promise<void> {
  const subscriber = await subscriberOf(ctx, appUserId);
  if (subscriber) await ctx.db.delete("subscribers", subscriber._id);
  await deleteLegacy(ctx, appUserId);
  await scheduleRead(ctx, appUserId, dueAt, { deleted: true });
}

export const read = internalAction({
  args: { appUserId: v.string(), deleted: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { appUserId, deleted }) => {
    const startedAt = Date.now();
    try {
      if (deleted) {
        const others = await readAliases(env, appUserId);
        for (const other of [...others, appUserId])
          await ctx.runMutation(internal.sync.follow, { appUserId, other });
        return null;
      }
      const { unnamed, ...rest } = await readCustomer(env, appUserId);
      const answer = { appUserId, startedAt, ...rest };
      const unknown = await ctx.runMutation(internal.sync.save, {
        ...answer,
        names: {},
        unnamed,
      });
      if (unknown.length)
        await ctx.runMutation(internal.sync.save, {
          ...answer,
          names: await lookUpNames(env, rest.snapshot, unknown),
        });
    } catch (error) {
      const { status, waitMs } =
        error instanceof RevenueCatError ? error : { status: 0, waitMs: 0 };
      const reason =
        status === 404
          ? `RevenueCat has no customer ${appUserId}. Check that your app gives this ID to Purchases.logIn().`
          : error instanceof Error
            ? error.message
            : String(error);
      console.error(`[revenuecat] ${reason}`);
      await ctx.runMutation(internal.sync.fail, {
        appUserId,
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
  next: Customer,
): Promise<boolean> {
  const row = await subscriberOf(ctx, appUserId);
  const before =
    row?.entitlements ?? (await legacyEntitlements(ctx, appUserId));
  const changed =
    compareValues(
      { entitlements: before, subscriptions: row?.subscriptions ?? [] },
      { entitlements: next.entitlements, subscriptions: next.subscriptions },
    ) !== 0;
  if (!row) await ctx.db.insert("subscribers", { appUserId, ...next });
  else if (changed) await ctx.db.patch("subscribers", row._id, next);
  if (!env.ON_ACCESS_CHANGE) return changed;
  const changes = [
    ...next.entitlements
      .filter((e) => !before.some((b) => b.id === e.id))
      .map((e) => ({ ...e, active: true })),
    ...before
      .filter((b) => !next.entitlements.some((e) => e.id === b.id))
      .map((b) => ({ ...b, active: false })),
  ];
  for (const { id: entitlementId, ...change } of changes)
    await succeeded(
      ctx.runMutation(env.ON_ACCESS_CHANGE, {
        appUserId,
        entitlementId,
        ...change,
      }),
    );
  return changed;
}

export const save = internalMutation({
  args: {
    appUserId: v.string(),
    startedAt: v.number(),
    snapshot,
    names,
    mergedInto: v.array(v.string()),
    unnamed: v.optional(v.array(v.string())),
  },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    const row = await readOf(ctx, args.appUserId);
    if (!row || row.deleted || row.readAt > args.startedAt) return [];
    const old = await ctx.db.query("names").first();
    const known: Names = { ...old?.names, ...args.names };
    const unknown = (args.unnamed ?? []).filter((id) => !known[id]);
    if (unknown.length) return unknown;
    if (Object.keys(args.names).some((id) => !old?.names[id])) {
      if (old) await ctx.db.delete("names", old._id);
      const fits = Object.keys(known).length <= MAX_NAMES;
      await ctx.db.insert("names", { names: fits ? known : args.names });
    }
    const people = await Promise.all(
      args.mergedInto.map((id) => readOf(ctx, id)),
    );
    for (const appUserId of args.mergedInto)
      await requestRead(ctx, appUserId, row.newsAt ?? 0);
    if (people.some((person) => person?.deleted)) {
      await forget(ctx, args.appUserId);
      return [];
    }
    const { entitlements } = args.snapshot;
    const soonest = Math.min(
      args.startedAt + RECHECK,
      ...entitlements.map((e) => (e.expiresAt ?? NEVER) + AFTER_EXPIRY),
    );
    const dueAt = !entitlements.length
      ? NEVER
      : soonest > args.startedAt
        ? soonest
        : args.startedAt + MINUTE;
    const next = withNames(args.snapshot, known);
    const changed = await store(ctx, args.appUserId, next);
    const checks = (changed ? CHECKS.slice(1) : CHECKS)
      .map((delay) => (row.newsAt ?? 0) + delay)
      .filter((at) => at > args.startedAt);
    const free = nextSlot(row, EVENT_GAP);
    const nextAt = Math.max(Math.min(dueAt, ...checks), free);
    await scheduleRead(ctx, args.appUserId, nextAt, {
      readAt: Math.max(args.startedAt, lastRead(row)),
    });
    return [];
  },
});

/** Goes through a deleted customer's IDs: old anonymous ones go too, others are read. */
export const follow = internalMutation({
  args: { appUserId: v.string(), other: v.string() },
  returns: v.null(),
  handler: async (ctx, { appUserId, other }) => {
    if (!(await readOf(ctx, appUserId))?.deleted) return null;
    if (other === appUserId) await scheduleRead(ctx, other, NEVER);
    else if (!isAnonymous(other)) await requestRead(ctx, other);
    else if (!isAnonymous(appUserId)) await forget(ctx, other);
    return null;
  },
});

export const fail = internalMutation({
  args: {
    appUserId: v.string(),
    status: v.number(),
    waitMs: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { appUserId, status, waitMs }) => {
    const row = await readOf(ctx, appUserId);
    if (!row) return null;
    const subscriber = await subscriberOf(ctx, appUserId);
    const attempts = row.attempts + 1;
    const backoff = Math.min(5_000 * 2 ** row.attempts, HOUR);
    const missing =
      status === 404 && (row.deleted || attempts >= NOT_FOUND_ATTEMPTS);
    const wait = missing
      ? subscriber
        ? 24 * HOUR
        : NEVER
      : Math.max(waitMs, backoff) * (1 + Math.random() / 4);
    const now = Date.now();
    const stored =
      subscriber?.entitlements ?? (await legacyEntitlements(ctx, appUserId));
    const kept = stored.filter(
      (e) => (e.expiresAt ?? NEVER) + OUTAGE_GRACE > now,
    );
    const cutoffs = kept.map((e) => (e.expiresAt ?? NEVER) + OUTAGE_GRACE);
    const dueAt = Math.min(now + wait, ...cutoffs);
    await scheduleRead(ctx, appUserId, dueAt, { attempts });
    if (subscriber || kept.length)
      await store(ctx, appUserId, {
        entitlements: kept,
        subscriptions: subscriber?.subscriptions ?? [],
      });
    return null;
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
      await scheduleRead(ctx, appUserId, now + i * SPACING);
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
