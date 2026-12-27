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

/**
 * Reads the customer at `at`, unless an earlier read is already waiting. For a
 * deleted customer, the read goes through their other IDs instead.
 */
export async function scheduleRead(
  ctx: MutationCtx,
  appUserId: string,
  at: number,
  fields: Partial<Doc<"reads">> = {},
): Promise<void> {
  const row = await readOf(ctx, appUserId);
  const waiting = await waitingJob(ctx, row);
  const deleted = "deleted" in fields ? fields.deleted : row?.deleted;
  const dueAt = Math.min(at, waiting?.scheduledTime ?? NEVER);
  const next = { attempts: 0, ...fields };
  if (row && waiting?.scheduledTime === dueAt && row.deleted === deleted)
    return await ctx.db.patch("reads", row._id, next);
  if (waiting) await ctx.scheduler.cancel(waiting._id);
  const jobId =
    dueAt < NEVER
      ? await ctx.scheduler.runAt(dueAt, internal.sync.read, {
          appUserId,
          deleted,
        })
      : undefined;
  const read = { readAt: lastRead(row), ...next, dueAt, jobId };
  if (row) await ctx.db.patch("reads", row._id, read);
  else await ctx.db.insert("reads", { appUserId, ...read });
}
