import { internal } from "./_generated/api.js";
import type { Doc } from "./_generated/dataModel.js";
import type { MutationCtx, QueryCtx } from "./_generated/server.js";

export const NEVER = 8.64e15;
export const SPACING = 500;

export const isAnonymous = (appUserId: string) =>
  appUserId.startsWith("$RCAnonymousID:");

export const subscriberOf = (ctx: QueryCtx, appUserId: string) =>
  ctx.db
    .query("subscribers")
    .withIndex("by_app_user_id", (q) => q.eq("appUserId", appUserId))
    .unique();

export const readOf = (ctx: QueryCtx, appUserId: string) =>
  ctx.db
    .query("reads")
    .withIndex("by_app_user_id", (q) => q.eq("appUserId", appUserId))
    .unique();

/** False if the app's hook failed, which undoes only the hook's own writes. */
export const succeeded = (hook: Promise<unknown>): Promise<boolean> =>
  hook.then(
    () => true,
    (error) => {
      console.error(`[revenuecat] the app's hook failed: ${String(error)}`);
      return false;
    },
  );

async function waitingJob(ctx: QueryCtx, read: Doc<"reads"> | null) {
  const job = read?.jobId && (await ctx.db.system.get(read.jobId));
  return job?.state.kind === "pending" ? job : null;
}

/** When the customer's last read started, even if it hasn't finished. */
export const lastRead = (row: Doc<"reads"> | null) =>
  row ? (row.dueAt <= Date.now() ? row.dueAt : row.readAt) : 0;

/** Now, or `gap` ms after the customer's last read. */
export const nextSlot = (row: Doc<"reads"> | null, gap: number) =>
  Math.max(Date.now(), lastRead(row) + gap);

/** Reads the customer at `dueAt`, unless an earlier read is already waiting. */
export async function scheduleRead(
  ctx: MutationCtx,
  appUserId: string,
  dueAt: number,
  fields: Partial<Doc<"reads">> = {},
): Promise<void> {
  const row = await readOf(ctx, appUserId);
  const waiting = await waitingJob(ctx, row);
  if (row && waiting && waiting.scheduledTime <= dueAt)
    return await ctx.db.patch("reads", row._id, fields);
  if (waiting) await ctx.scheduler.cancel(waiting._id);
  const jobId =
    dueAt < NEVER
      ? await ctx.scheduler.runAt(dueAt, internal.sync.read, { appUserId })
      : undefined;
  const next = { readAt: lastRead(row), ...fields, dueAt, jobId };
  if (row) return await ctx.db.patch("reads", row._id, next);
  await ctx.db.insert("reads", {
    appUserId,
    attempts: 0,
    ...next,
  });
}

/** Stops reading the customer. The row stays, so a late webhook can't start again. */
export async function stopReading(
  ctx: MutationCtx,
  appUserId: string,
): Promise<void> {
  const row = await readOf(ctx, appUserId);
  const waiting = await waitingJob(ctx, row);
  if (waiting) await ctx.scheduler.cancel(waiting._id);
  if (row) await ctx.db.delete("reads", row._id);
  await ctx.db.insert("reads", {
    appUserId,
    dueAt: NEVER,
    readAt: 0,
    attempts: 0,
    deleted: true,
  });
}
