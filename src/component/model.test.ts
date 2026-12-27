import { convexTest } from "convex-test";
import { anyApi, createFunctionHandle } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api.js";
import { internalMutation } from "./_generated/server.js";
import { accessChangeArgs, eventArgs } from "./hooks.js";
import schema from "./schema.js";

/**
 * Plays histories of purchases, webhooks, outages and bugs against the
 * component and a fake RevenueCat, and checks the rules after every step.
 * To run many more: RUNS=5000 DEPTH=4 npx vitest run src/component/model.test.ts
 * To repeat one:    RUNS=1 SEED=123 npx vitest run src/component/model.test.ts
 */
const { RUNS = "100", SEED = "1", DEPTH = "2" } = process.env;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 1);
/** Picked at random, because no event type may decide who has access. */
const TYPES = [
  "RENEWAL",
  "EXPIRATION",
  "CANCELLATION",
  "BILLING_ISSUE",
  "SUBSCRIPTION_PAUSED",
];
const modules = import.meta.glob("./**/*.*s");
const realTick = setImmediate;

const ANONYMOUS = "$RCAnonymousID:";
/** The ID the user had before logging in. */
const old = (user: string) => ANONYMOUS + user;

type Pick = <T>(from: readonly T[]) => T;
type Webhook = { about: string[]; event: { id: string; type: string } };

beforeAll(() => Promise.all(Object.values(modules).map((load) => load())));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(pick: Pick) {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(Math, "random").mockReturnValue(0);
  const users = pick([["ann", "bob", "cat"], ["ann"]]);
  const history: string[] = [];
  const paidUntil = new Map<string, number>();
  const subscribedSince = new Map<string, number>();
  const known = new Set<string>();
  const deleted = new Set<string>();
  const deletedAt = new Map<string, number>();
  const newsAt = new Map<string, number>();
  const died = new Set<string>();
  const hadAccess = new Set<string>();
  const waiting: Webhook[] = [];
  const delivered: Webhook[] = [];
  const events: string[] = [];
  const changes = new Map<string, boolean[]>();
  let outage: number | null = null;
  let healthySince = 0;
  let checkedAt = NOW;
  let latency = pick([0, 200, 20 * SECOND]);
  /** How far RevenueCat's API is behind its webhooks. */
  const lag = pick([0, 3 * SECOND, 25 * SECOND]);
  const paidOver = new Map<string, { at: number; until: number }[]>();
  let hookBroken = false;
  let nextReadDies = false;
  let reads = 0;
  let tooSoon = "";
  const readAt = new Map<string, number>();

  const say = (text: string) =>
    history.push(`${(Date.now() - NOW) / SECOND}s ${text}`);
  const broken = (rule: string): never => {
    throw new Error(`${rule}\n  ${history.slice(-30).join("\n  ")}`);
  };
  const paid = (user: string) => (paidUntil.get(user) ?? 0) > Date.now();
  function setPaid(user: string, until: number) {
    paidUntil.set(user, until);
    const log = paidOver.get(user) ?? [];
    paidOver.set(user, [...log, { at: Date.now(), until }]);
  }
  const shown = (user: string) =>
    paidOver.get(user)?.findLast(({ at }) => at + lag <= Date.now())?.until;

  vi.stubGlobal("fetch", async (url: URL) => {
    const path = url.pathname.split("/").map(decodeURIComponent);
    const [, , , , kind, id = "", list] = path;
    const user = id.replace(ANONYMOUS, "");
    const answer = (status: number, body = {}, headers = {}) =>
      new Response(JSON.stringify(body), { status, headers });
    const expires_at = shown(user);
    const items =
      (expires_at ?? 0) > Date.now()
        ? [{ entitlement_id: "entl1", expires_at }]
        : [];
    const status = outage;
    const lookup = list === "aliases" && id === user;
    if (list === "active_entitlements" || lookup) {
      reads++;
      const gap = Date.now() - (readAt.get(id) ?? 0);
      if (gap < 245 && !lookup) tooSoon = `${id} ${gap}`;
      readAt.set(id, Date.now());
      if (nextReadDies) {
        nextReadDies = false;
        died.add(user);
        say(`the read of ${id} dies`);
        return await new Promise<Response>(() => {});
      }
      if (died.delete(user)) {
        deletedAt.set(user, Date.now());
        if (newsAt.get(user) !== Infinity) newsAt.set(user, Date.now());
      }
    }
    if (latency) await new Promise((done) => setTimeout(done, latency));
    if (status) return answer(status, {}, { "retry-after": "3" });
    if (kind === "entitlements") return answer(200, { lookup_key: "premium" });
    if (expires_at === undefined) return answer(404);
    if (list === "aliases")
      return answer(200, { items: [{ id: user }, { id: old(user) }] });
    return answer(200, { items: list === "subscriptions" ? [] : items });
  });

  const t = convexTest(schema, {
    ...modules,
    "./app.ts": async () => ({
      onEvent: internalMutation({
        args: eventArgs,
        returns: v.null(),
        handler: async (_, { event }) => {
          if (hookBroken) throw new Error("bug in the app");
          events.push(event.id);
          return null;
        },
      }),
      onAccess: internalMutation({
        args: accessChangeArgs,
        returns: v.null(),
        handler: async (_, { appUserId, active }) => {
          changes.set(appUserId, [...(changes.get(appUserId) ?? []), active]);
          return null;
        },
      }),
    }),
  });
  const handle = (name: string) =>
    t.run(() => createFunctionHandle(anyApi.app![name]!));
  vi.stubEnv("API_KEY", "sk");
  vi.stubEnv("PROJECT_ID", "proj1");
  vi.stubEnv("WEBHOOK_AUTH", "secret");
  vi.stubEnv("ON_EVENT", await handle("onEvent"));
  vi.stubEnv("ON_ACCESS_CHANGE", await handle("onAccess"));

  const has = (appUserId: string) =>
    t.query(api.lib.hasEntitlement, { appUserId, entitlementId: "premium" });
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise((done) => realTick(done));
  };
  async function pass(ms: number) {
    const until = Date.now() + ms;
    const most = reads + 2 * users.length * (20 + ms / HOUR);
    const sweep = setInterval(
      () => void t.mutation(internal.sync.sweep, {}),
      10 * MINUTE,
    );
    let over = false;
    setTimeout(() => (over = true), ms);
    while (!over) {
      await vi.advanceTimersToNextTimerAsync();
      await settle();
      if (reads > most) broken(`more than ${most} reads`);
    }
    clearInterval(sweep);
    say(`waited ${ms / SECOND}s`);
    expect(Date.now()).toBe(until);
  }

  function heard(user: string) {
    if (!deleted.has(user)) known.add(user);
    if (!waiting.some((w) => w.about.includes(user)))
      newsAt.set(user, Date.now());
  }
  async function send(type: string, about: string[], fields: object) {
    const id = `${type}-${waiting.length + delivered.length}-${Date.now()}`;
    const webhook = { about, event: { id, type, ...fields } };
    waiting.push(webhook);
    for (const user of about) newsAt.set(user, Infinity);
    if (pick([false, true])) await deliver(webhook);
  }
  async function deliver(webhook: Webhook) {
    if (!(await post(webhook))) return;
    waiting.splice(waiting.indexOf(webhook), 1);
    delivered.push(webhook);
    webhook.about.forEach(heard);
  }
  async function post({ about, event }: Webhook): Promise<boolean> {
    const { status } = await t.fetch("/revenuecat", {
      method: "POST",
      headers: { authorization: "secret" },
      body: JSON.stringify({ event }),
    });
    say(`${event.type} for ${about.join(" and ")} arrives: ${status}`);
    return status === 200;
  }
  const named = (user: string) =>
    pick([
      { app_user_id: user },
      { app_user_id: old(user) },
      { app_user_id: old(user), aliases: [user] },
    ]);
  function pay(user: string, until: number) {
    if (!paid(user)) subscribedSince.set(user, Date.now());
    setPaid(user, Math.max(until, paidUntil.get(user) ?? 0));
  }

  const steps = {
    async buy() {
      const user = pick(users);
      const length = pick([
        3 * MINUTE,
        5 * SECOND,
        2 * HOUR,
        3 * DAY,
        30 * DAY,
      ]);
      pay(user, Math.max(Date.now(), paidUntil.get(user) ?? 0) + length);
      say(`${user} buys ${length / SECOND}s`);
      await send(pick(TYPES), [user], named(user));
    },
    async refund() {
      const user = pick(users);
      if (!paid(user)) return;
      setPaid(user, Date.now());
      say(`${user} gets a refund`);
      await send(pick(TYPES), [user], named(user));
    },
    async anonymous() {
      const user = pick(users);
      await send(pick(TYPES), [user], { app_user_id: old(user) });
    },
    async transfer() {
      const from = pick(users);
      const to = pick(users.filter((user) => user !== from));
      if (!to || !paid(from)) return;
      pay(to, paidUntil.get(from)!);
      setPaid(from, Date.now());
      await send("TRANSFER", [from, to], {
        transferred_from: [pick([from, old(from)])],
        transferred_to: [to],
      });
    },
    async deliver() {
      if (waiting.length) await deliver(pick(waiting));
    },
    async repeat() {
      if (delivered.length) await post(pick(delivered));
    },
    async refresh() {
      const user = pick(users);
      say(`refresh ${user}`);
      await t.mutation(api.lib.refresh, { appUserId: user });
      deleted.delete(user);
      heard(user);
    },
    async remove() {
      const user = pick(users);
      say(`delete ${user}`);
      await t.mutation(api.lib.deleteCustomer, { appUserId: user });
      deleted.add(user).add(old(user));
      deletedAt.set(user, Date.now());
      known.delete(user);
      changes.delete(user);
      readAt.delete(user);
    },
    outage() {
      outage = outage ? null : pick([500, 429, 401]);
      healthySince = outage ? Infinity : Date.now();
      say(outage ? `RevenueCat answers ${outage}` : "RevenueCat is back");
    },
    latency() {
      latency = pick([20 * SECOND, 200, 0]);
      say(`RevenueCat takes ${latency} ms`);
    },
    hook() {
      hookBroken = !hookBroken;
      say(`the app's hook ${hookBroken ? "breaks" : "works again"}`);
    },
    crash() {
      nextReadDies = true;
    },
    moment: () => pass(pick([100, 100, 300, 2 * SECOND, 11 * SECOND])),
    hours: () => pass(pick([HOUR, 2 * MINUTE, 5 * HOUR, 2 * DAY, 8 * DAY])),
  };

  async function check() {
    const now = Date.now();
    if (tooSoon) broken(`${tooSoon} ms between two reads`);
    const { jobs, subscribers } = await t.run(async (ctx) => ({
      jobs: await ctx.db.system.query("_scheduled_functions").collect(),
      subscribers: await ctx.db.query("subscribers").collect(),
    }));
    for (const user of users) {
      const access = await has(user);
      const row = subscribers.find((s) => s.appUserId === user);
      const reads = jobs.filter(
        ({ args: [read] }) =>
          (read as { appUserId?: string }).appUserId === user,
      );
      const next = reads.filter((job) => job.state.kind === "pending");
      const running = reads.some((job) => job.state.kind === "inProgress");
      if (next.length > 1) broken(`${user} has ${next.length} reads waiting`);
      if (deleted.has(user)) {
        const goneBy = Math.max(
          deletedAt.get(user)! + 90 * SECOND,
          healthySince + 2 * HOUR,
        );
        const late = goneBy < now && !died.has(user);
        if (row || (late && next.length))
          broken(`${user} is back after being deleted`);
        if (late && subscribers.some((s) => s.appUserId === old(user)))
          broken(`${user}'s old anonymous ID is still there`);
      }
      if (access && !next.length && !running)
        broken(`nothing will end ${user}'s access`);
      if (row?.entitlements.some((e) => e.expiresAt! + 3 * DAY + MINUTE < now))
        broken(`${user} has access over three days after it expired`);
      if (
        hadAccess.has(user) &&
        !access &&
        !deleted.has(user) &&
        healthySince < checkedAt &&
        paid(user) &&
        subscribedSince.get(user)! < checkedAt &&
        paidOver.get(user)!.at(-1)!.at + lag < checkedAt
      )
        broken(`${user} lost access while subscribed`);
      const calmSince = Math.max(
        healthySince + 2 * HOUR,
        (newsAt.get(user) ?? NOW) + 90 * SECOND,
        (paidUntil.get(user) ?? NOW) <= now
          ? (paidUntil.get(user) ?? NOW) + 90 * SECOND
          : 0,
      );
      if (known.has(user) && !died.has(user) && calmSince < now)
        if (access !== paid(user))
          broken(
            `${user} ${paid(user) ? "paid but has no" : "has unpaid"} access`,
          );
      if (access) hadAccess.add(user);
      else hadAccess.delete(user);
    }
    checkedAt = now;
  }

  async function play(name: keyof typeof steps) {
    await steps[name]();
    await settle();
    await check();
  }
  async function finish() {
    outage = null;
    latency = 0;
    hookBroken = false;
    nextReadDies = false;
    healthySince = Date.now();
    say("everything works again");
    while (waiting.length) await play("deliver");
    await pass(3 * HOUR);
    reads = 0;
    await pass(3 * HOUR);
    await check();
    if (reads > 6 * users.length) broken(`${reads} reads in 3 quiet hours`);
    if (
      [...events].sort().join() !==
      delivered
        .map((d) => d.event.id)
        .sort()
        .join()
    )
      broken("the app didn't get every event exactly once");
    for (const [user, seen] of changes) {
      if (seen.some((active, i) => active !== (i % 2 === 0)))
        broken(`${user}'s changes don't alternate: ${seen.join()}`);
      if (!deleted.has(user) && seen.at(-1) !== (await has(user)))
        broken(`${user}'s last change isn't their access`);
    }
  }
  return { names: Object.keys(steps) as (keyof typeof steps)[], play, finish };
}

const OFTEN = ["buy", "deliver", "deliver", "moment", "moment"] as const;

function random(seed: number): Pick {
  let state = Math.imul(seed, 0x9e3779b9);
  return (from) => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return from[((x ^ (x >>> 14)) >>> 0) % from.length]!;
  };
}

test("random histories", async () => {
  for (let seed = Number(SEED), left = Number(RUNS); left > 0; seed++, left--) {
    const pick = random(seed);
    const world = await start(pick);
    try {
      for (let i = 0; i < 30; i++)
        await world.play(pick([...world.names, ...OFTEN]));
      await world.finish();
    } catch (error) {
      throw new Error(`SEED=${seed}`, { cause: error });
    }
    vi.useRealTimers();
  }
}, 0);

test("every short history", async () => {
  const first: Pick = (from) => from[0]!;
  const { names } = await start(first);
  const total = names.length ** Number(DEPTH);
  for (
    let n = Number(SEED) - 1;
    n < total;
    n += Number(process.env.STRIDE ?? 1)
  ) {
    const world = await start(first);
    const history = Array.from(
      { length: Number(DEPTH) },
      (_, i) => names[Math.floor(n / names.length ** i) % names.length]!,
    );
    try {
      for (const name of history) await world.play(name);
      await world.finish();
    } catch (error) {
      throw new Error(history.join(" "), { cause: error });
    }
    vi.useRealTimers();
  }
}, 0);
