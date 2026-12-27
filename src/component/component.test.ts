import { convexTest } from "convex-test";
import { anyApi, createFunctionHandle } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api.js";
import { internalMutation } from "./_generated/server.js";
import { accessChangeArgs, eventArgs } from "./hooks.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.*s");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 1);

type Reply = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};
type Customer = {
  active: { entitlement_id: string; expires_at: number | null }[];
  subscriptions: object[];
};

let customers: Map<string, Customer | Reply>;
let aliases: Map<string, string[]>;
let names: Map<string, object>;
let nextPage: string | null;
let calls: string[];

const subscription = (fields = {}) => ({
  id: "sub1",
  product_id: "prod1",
  entitlements: { items: [{ id: "entl1", lookup_key: "premium" }] },
  store: "app_store",
  status: "active",
  gives_access: true,
  auto_renewal_status: "will_renew",
  environment: "production",
  starts_at: NOW,
  current_period_ends_at: NOW + 30 * DAY,
  management_url: null,
  ...fields,
});
const premium = (expires_at: number | null = NOW + 30 * DAY): Customer => ({
  active: [{ entitlement_id: "entl1", expires_at }],
  subscriptions: [subscription({ current_period_ends_at: expires_at })],
});
const none: Customer = { active: [], subscriptions: [] };

function reply({ pathname: path, searchParams }: URL): Reply {
  const [, named] = /\/(?:entitlements|products)\/(\w+)$/.exec(path) ?? [];
  if (named) {
    const body = names.get(named);
    return { status: body ? 200 : 404, body: body ?? {} };
  }
  const [, id = "", list] =
    /^\/v2\/projects\/proj1\/customers\/([^/]+)(\/[a-z_]+)?$/.exec(path) ?? [];
  const customer = customers.get(decodeURIComponent(id));
  if (!customer) return { status: 404, body: {} };
  if ("status" in customer) return customer;
  if (list === "/aliases") {
    const ids = aliases.get(decodeURIComponent(id)) ?? [];
    return {
      status: 200,
      body: { items: ids.map((alias) => ({ id: alias })) },
    };
  }
  if (list === "/active_entitlements")
    return { status: 200, body: { items: customer.active } };
  if (list !== "/subscriptions") return { status: 500, body: {} };
  if (searchParams.has("starting_after"))
    return { status: 200, body: { items: [subscription({ id: "sub2" })] } };
  return {
    status: 200,
    body: { items: customer.subscriptions, next_page: nextPage },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("API_KEY", "sk_test");
  vi.stubEnv("PROJECT_ID", "proj1");
  vi.stubEnv("WEBHOOK_AUTH", "secret");
  customers = new Map();
  aliases = new Map();
  names = new Map<string, object>([
    ["entl1", { lookup_key: "premium" }],
    ["prod1", { store_identifier: "pro:monthly" }],
  ]);
  nextPage = null;
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const target = new URL(url);
    expect(target.origin).toBe("https://api.revenuecat.com");
    expect(init.headers).toEqual({ Authorization: "Bearer sk_test" });
    calls.push(target.pathname);
    const { status, body, headers } = reply(target);
    return new Response(JSON.stringify(body), { status, headers });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const setup = () => convexTest(schema, modules);
const readsOf = (id: string) =>
  calls.filter((path) => path.endsWith(`/${id}/active_entitlements`));
type Test = ReturnType<typeof setup>;

async function pass(t: Test, ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await t.finishInProgressScheduledFunctions();
}

let eventCount = 0;
const event = (type: string, fields: object = { app_user_id: "ann" }) => ({
  id: `event${eventCount++}`,
  type,
  ...fields,
});

const post = async (
  t: Test,
  body: unknown,
  headers: Record<string, string> = { authorization: "secret" },
) => {
  const response = await t.fetch("/revenuecat", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify({ event: body }),
  });
  return response.status;
};

const has = (t: Test, appUserId = "ann", entitlementId = "premium") =>
  t.query(api.lib.hasEntitlement, { appUserId, entitlementId });

async function subscribed(t: Test, customer = premium()) {
  customers.set("ann", customer);
  await post(t, event("INITIAL_PURCHASE"));
  await pass(t, 250);
  expect(await has(t)).toBe(true);
}

const waitingJobs = (t: Test) =>
  t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    return jobs.filter((job) => job.state.kind === "pending");
  });

const sweep = async (t: Test) => {
  await t.mutation(internal.sync.sweep, {});
  await pass(t, 0);
};

async function sign(body: string, secret: string, at = Date.now()) {
  const t = Math.floor(at / 1000);
  const bytes = (text: string) => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, bytes(`${t}.${body}`));
  const hex = [...new Uint8Array(mac)].map((b) =>
    b.toString(16).padStart(2, "0"),
  );
  return {
    authorization: "secret",
    "x-revenuecat-webhook-signature": `t=${t},v1=${hex.join("")}`,
  };
}

test("every function checks its arguments and result", async () => {
  const unchecked: string[] = [];
  for (const [path, load] of Object.entries(modules)) {
    if (/\.test\.|_generated|crons|config/.test(path)) continue;
    for (const [name, fn] of Object.entries(
      (await load()) as Record<string, any>,
    )) {
      if (!fn?.isQuery && !fn?.isMutation && !fn?.isAction) continue;
      const { type } = JSON.parse(fn.exportArgs());
      if (type !== "object" || fn.exportReturns() === "null")
        unchecked.push(`${path}:${name}`);
    }
  }
  expect(unchecked).toEqual([]);
});

describe("webhook", () => {
  test("refuses a wrong, missing or unconfigured password", async () => {
    const t = setup();
    expect(await post(t, event("TEST"), { authorization: "nope" })).toBe(401);
    expect(await post(t, event("TEST"), {})).toBe(401);
    vi.stubEnv("WEBHOOK_AUTH", "");
    expect(await post(t, event("TEST"), { authorization: "" })).toBe(401);
  });

  test("accepts the password with or without Bearer on either side", async () => {
    const t = setup();
    for (const stored of ["secret", "Bearer secret"])
      for (const sent of ["secret", "Bearer secret"]) {
        vi.stubEnv("WEBHOOK_AUTH", stored);
        const headers = { authorization: sent };
        expect(await post(t, event("TEST"), headers)).toBe(200);
      }
  });

  test("checks the signature when a signing secret is set", async () => {
    const t = setup();
    vi.stubEnv("SIGNING_SECRET", "key");
    const body = JSON.stringify({ event: event("TEST") });
    expect(await post(t, body, await sign(body, "key"))).toBe(200);
    expect(await post(t, body)).toBe(401);
    expect(await post(t, body, await sign(body, "other"))).toBe(401);
    expect(await post(t, `${body} `, await sign(body, "key"))).toBe(401);
    expect(await post(t, body, await sign(body, "key", NOW - HOUR))).toBe(401);
  });

  test("refuses bodies it can't use", async () => {
    const t = setup();
    expect(await post(t, "not json")).toBe(400);
    expect(await post(t, "null")).toBe(400);
    expect(await post(t, { type: "TEST" })).toBe(400);
    expect(await post(t, " ".repeat(1024 * 1024 + 1))).toBe(413);
  });

  test("takes metadata with names that Convex refuses", async () => {
    const seen: unknown[] = [];
    const t = convexTest(schema, {
      ...modules,
      "./app.ts": async () => ({
        onEvent: internalMutation({
          args: eventArgs,
          returns: v.null(),
          handler: async (_, { event }) => {
            seen.push(event.metadata);
            return null;
          },
        }),
      }),
    });
    const handle = await t.run(() =>
      createFunctionHandle(anyApi.app!.onEvent!),
    );
    vi.stubEnv("ON_EVENT", handle);
    customers.set("ann", premium());
    const metadata = { plan: "a", $ref: ["b"], é: { 日: "c" }, "a\tb": null };
    const purchase = { app_user_id: "ann", metadata };
    expect(await post(t, event("INITIAL_PURCHASE", purchase))).toBe(200);
    await pass(t, 0);
    expect(await has(t)).toBe(true);
    expect(seen).toEqual([
      {
        plan: "a",
        "%24ref": ["b"],
        "%C3%A9": { "%E6%97%A5": "c" },
        "a%09b": null,
      },
    ]);
  });

  test("reads at once, then at most every 250 ms", async () => {
    const t = setup();
    await subscribed(t);
    const reads = () => readsOf("ann").length;
    vi.advanceTimersByTime(1_000);
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      await post(t, event("RENEWAL"));
      await pass(t, 0);
      seen.push(reads());
    }
    await pass(t, 249);
    seen.push(reads());
    await pass(t, 1);
    seen.push(reads());
    expect(seen).toEqual([2, 2, 2, 2, 3]);
  });

  test("reads every customer an event names, except old anonymous IDs", async () => {
    const t = setup();
    await post(
      t,
      event("RENEWAL", {
        app_user_id: "ann",
        original_app_user_id: "$RCAnonymousID:1",
        aliases: ["ann", "$RCAnonymousID:1", "ann@work"],
      }),
    );
    await post(
      t,
      event("TRANSFER", {
        transferred_from: ["bob"],
        transferred_to: ["cat", "eve"],
      }),
    );
    await post(t, event("TEST", { app_user_id: "dan" }));
    await post(t, event("PURCHASE_REDEEMED", { redeemed_by: ["fay"] }));
    await post(t, event("SOMETHING_NEW", { app_user_id: "gus" }));
    const reads = await t.run((ctx) => ctx.db.query("reads").collect());
    expect(reads.map((r) => r.appUserId)).toEqual([
      "ann",
      "ann@work",
      "bob",
      "cat",
      "eve",
      "fay",
      "gus",
    ]);
  });
});

describe("access", () => {
  test("returns the customer", async () => {
    const t = setup();
    expect(await t.query(api.lib.getCustomer, { appUserId: "ann" })).toBeNull();
    await subscribed(t, premium(null));
    expect(await t.query(api.lib.getCustomer, { appUserId: "ann" })).toEqual({
      entitlements: [{ id: "premium", expiresAt: null }],
      subscriptions: [
        {
          id: "sub1",
          productId: "pro:monthly",
          entitlementIds: ["premium"],
          store: "app_store",
          status: "active",
          givesAccess: true,
          willRenew: true,
          isSandbox: false,
          startedAt: NOW,
          periodEndsAt: null,
          managementUrl: null,
        },
      ],
    });
  });

  test("the app's hook hears of a change in the same transaction", async () => {
    const heard: boolean[] = [];
    const onAccess = internalMutation({
      args: accessChangeArgs,
      returns: v.null(),
      handler: async (_, { active }) => {
        heard.push(active);
        return null;
      },
    });
    const t = convexTest(schema, {
      ...modules,
      "./app.ts": async () => ({ onAccess }),
    });
    const handle = await t.run(() =>
      createFunctionHandle(anyApi.app!.onAccess!),
    );
    vi.stubEnv("ON_ACCESS_CHANGE", handle);
    await post(t, event("RENEWAL"));
    for (const entitlements of [[{ id: "premium", expiresAt: null }], []])
      await t.mutation(internal.sync.save, {
        appUserId: "ann",
        startedAt: NOW,
        snapshot: { entitlements, subscriptions: [] },
        names: {},
        mergedInto: [],
      });
    expect(heard).toEqual([true, false]);
  });

  test("is checked once a minute if RevenueCat keeps it past its expiry", async () => {
    const t = setup();
    await subscribed(t, premium(NOW - HOUR));
    calls = [];
    for (let i = 0; i < 10; i++) await pass(t, 60_000);
    expect(readsOf("ann")).toHaveLength(10);
  });

  test("is checked again every week", async () => {
    const t = setup();
    await subscribed(t, premium(null));
    await pass(t, 30_000);
    customers.set("ann", none);
    await pass(t, 7 * DAY - 1_000);
    expect(await has(t)).toBe(true);
    await pass(t, 1_000);
    expect(await has(t)).toBe(false);
  });

  test("covers the Google Play renewal gap", async () => {
    const t = setup();
    const lapsed = subscription({
      store: "play_store",
      current_period_ends_at: NOW - HOUR,
    });
    await subscribed(t, { active: [], subscriptions: [lapsed] });
    const customer = await t.query(api.lib.getCustomer, { appUserId: "ann" });
    expect(customer?.entitlements).toEqual([
      { id: "premium", expiresAt: NOW + 5 * HOUR },
    ]);
    await pass(t, 5 * HOUR + 1_000);
    expect(await has(t)).toBe(false);
  });

  test("a paused Google Play subscription gives no access", async () => {
    const t = setup();
    const paused = subscription({
      store: "play_store",
      status: "paused",
      gives_access: false,
    });
    customers.set("ann", { active: [], subscriptions: [paused] });
    await post(t, event("EXPIRATION"));
    await pass(t, 250);
    expect(await t.query(api.lib.getCustomer, { appUserId: "ann" })).toEqual({
      entitlements: [],
      subscriptions: [expect.objectContaining({ status: "paused" })],
    });
  });

  test.each([
    ["a purchase", none, premium()],
    ["a refund", premium(null), none],
  ])("finds %s that RevenueCat's API shows late", async (_, before, after) => {
    const anonymous = "$RCAnonymousID:1";
    customers.set(anonymous, none);
    aliases.set(anonymous, ["ann"]);
    for (const lag of [2_000, 20_000]) {
      const t = setup();
      customers.set("ann", before);
      await post(t, event("RENEWAL"));
      await t.mutation(api.lib.refresh, { appUserId: anonymous });
      await pass(t, lag);
      expect(await has(t)).toBe(before !== none);
      customers.set("ann", after);
      await pass(t, 30_000);
      expect(await has(t)).toBe(after !== none);
    }
  });

  test("a webhook costs two reads, or three if nothing changed", async () => {
    const t = setup();
    await subscribed(t);
    await pass(t, DAY);
    expect(readsOf("ann")).toHaveLength(2);
    await post(t, event("RENEWAL"));
    await pass(t, DAY);
    expect(readsOf("ann")).toHaveLength(5);

    const anonymous = "$RCAnonymousID:1";
    customers.set(anonymous, premium());
    aliases.set(anonymous, ["ann"]);
    await post(t, event("RENEWAL", { app_user_id: anonymous }));
    await pass(t, DAY);
    expect(readsOf("ann")).toHaveLength(8);
  });

  test("a webhook that arrives during a read gets a read of its own", async () => {
    const t = setup();
    await subscribed(t);
    const { subscriptions } = (await t.query(api.lib.getCustomer, {
      appUserId: "ann",
    }))!;
    customers.set("ann", none);
    await post(t, event("CANCELLATION"));
    await t.mutation(internal.sync.save, {
      appUserId: "ann",
      startedAt: Date.now(),
      snapshot: {
        entitlements: [{ id: "premium", expiresAt: null }],
        subscriptions,
      },
      names: {},
      mergedInto: [],
    });
    await pass(t, 250);
    expect(await has(t)).toBe(false);
  });

  test("an unchanged customer isn't saved again, so live queries stay quiet", async () => {
    const t = setup();
    await subscribed(t);
    type Syscall = (name: string, args: string) => unknown;
    const { Convex } = globalThis as unknown as {
      Convex: { asyncSyscall: unknown };
    };
    const real = Object.getOwnPropertyDescriptor(Convex, "asyncSyscall")!;
    let saves = 0;
    vi.spyOn(Convex, "asyncSyscall", "get").mockImplementation(() => {
      const call = real.get!() as Syscall;
      return (name: string, args: string) => {
        if (name === "1.0/shallowMerge" && args.includes('"subscribers"'))
          saves++;
        return call(name, args);
      };
    });
    await post(t, event("RENEWAL"));
    await pass(t, 250);
    expect(saves).toBe(0);
    customers.set("ann", premium(NOW + 2 * HOUR));
    await post(t, event("RENEWAL"));
    await pass(t, 250);
    expect(saves).toBe(1);
  });

  test("an overdue read counts from when it starts", async () => {
    const t = setup();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await post(t, event("INITIAL_PURCHASE"));
    await vi.advanceTimersByTimeAsync(20_000);
    await t.mutation(internal.sync.save, {
      appUserId: "ann",
      startedAt: NOW,
      snapshot: {
        entitlements: [{ id: "premium", expiresAt: NOW + 5_000 }],
        subscriptions: [],
      },
      names: {},
      mergedInto: [],
    });
    await vi.advanceTimersByTimeAsync(1);
    await post(t, event("RENEWAL"));
    const [next] = await waitingJobs(t);
    expect(next!.scheduledTime).toBe(NOW + 20_250);
  });

  test("a late answer keeps its distance from the read after it", async () => {
    const t = setup();
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await post(t, event("INITIAL_PURCHASE"));
    await vi.advanceTimersByTimeAsync(20_000);
    await post(t, event("RENEWAL"));
    await vi.advanceTimersByTimeAsync(1);
    await t.mutation(internal.sync.save, {
      appUserId: "ann",
      startedAt: NOW,
      snapshot: {
        entitlements: [{ id: "premium", expiresAt: NOW + 5_000 }],
        subscriptions: [],
      },
      names: {},
      mergedInto: [],
    });
    const [next] = await waitingJobs(t);
    expect(next!.scheduledTime).toBe(NOW + 20_250);
  });

  test("a read under way when the customer is deleted saves nothing", async () => {
    const t = setup();
    await subscribed(t);
    await t.mutation(api.lib.deleteCustomer, { appUserId: "ann" });
    await t.mutation(internal.sync.save, {
      appUserId: "ann",
      startedAt: Date.now(),
      snapshot: {
        entitlements: [{ id: "premium", expiresAt: null }],
        subscriptions: [],
      },
      names: {},
      mergedInto: [],
    });
    expect(await has(t)).toBe(false);
  });

  test("ignores an answer older than the stored one", async () => {
    const t = setup();
    await subscribed(t);
    await t.mutation(internal.sync.save, {
      appUserId: "ann",
      startedAt: NOW - 1_000,
      snapshot: { entitlements: [], subscriptions: [] },
      names: {},
      mergedInto: [],
    });
    expect(await has(t)).toBe(true);
  });
});

test("a read that got lost is found and done", async () => {
  const t = setup();
  customers.set("ann", premium());
  await post(t, event("INITIAL_PURCHASE"));
  await t.run(async (ctx) => {
    const read = await ctx.db.query("reads").first();
    await ctx.scheduler.cancel(read!.jobId!);
  });
  await pass(t, 5 * 60_000);
  expect(await has(t)).toBe(false);
  await sweep(t);
  expect(await has(t)).toBe(true);
});

describe("when RevenueCat fails", () => {
  test("access lasts three days past its expiry", async () => {
    const t = setup();
    await subscribed(t, premium(NOW + HOUR));
    customers.set("ann", { status: 500, body: {} });
    for (let i = 0; i < 72; i++) await pass(t, HOUR);
    expect(await has(t)).toBe(true);
    await pass(t, HOUR + 1_000);
    expect(await has(t)).toBe(false);
  });

  test("waits as long as RevenueCat asks", async () => {
    const t = setup();
    const limited = { status: 429, body: {}, headers: { "retry-after": "20" } };
    customers.set("ann", limited);
    await post(t, event("INITIAL_PURCHASE"));
    await pass(t, 250);
    const tries = calls.length;
    customers.set("ann", premium());
    await pass(t, 19_000);
    expect(calls).toHaveLength(tries);
    await pass(t, 7_000);
    expect(await has(t)).toBe(true);
  });

  test("a new customer that isn't there yet is tried five times", async () => {
    const t = setup();
    await post(t, event("INITIAL_PURCHASE"));
    for (let i = 0; i < 12; i++) await pass(t, 60_000);
    expect(readsOf("ann")).toHaveLength(5);
  });
});

test("refresh reads without a webhook, at most every 10 seconds", async () => {
  const t = setup();
  const refresh = () => t.mutation(api.lib.refresh, { appUserId: "ann" });
  customers.set("ann", none);
  await refresh();
  await pass(t, 100);
  expect(await has(t)).toBe(false);

  customers.set("ann", premium());
  calls = [];
  for (let i = 0; i < 5; i++) await refresh();
  await pass(t, 9_000);
  expect([await has(t), calls]).toEqual([false, []]);
  await pass(t, 1_000);
  expect(await has(t)).toBe(true);
  expect(await waitingJobs(t)).toHaveLength(1);
});

test("event IDs are forgotten after 30 days", async () => {
  const t = setup();
  await post(t, event("TEST"));
  vi.setSystemTime(NOW + 29 * DAY);
  await t.mutation(internal.sync.forgetEvents, {});
  expect(await t.run((ctx) => ctx.db.query("events").collect())).toHaveLength(
    1,
  );
  vi.setSystemTime(NOW + 31 * DAY);
  await t.mutation(internal.sync.forgetEvents, {});
  expect(await t.run((ctx) => ctx.db.query("events").collect())).toHaveLength(
    0,
  );
});

describe("upgrade from 0.3", () => {
  const old = (appUserId: string, fields = {}) => ({
    appUserId,
    entitlementId: "premium",
    isActive: true,
    expiresAtMs: NOW + DAY,
    ...fields,
  });
  const start = (t: Test) =>
    t.mutation(internal.legacy.upgrade, { cursor: null, queued: 0 });

  test("keeps old access until the customer has been read", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("entitlements", old("ann"));
      await ctx.db.insert("entitlements", old("bob", { isActive: false }));
      await ctx.db.insert("entitlements", old("cat", { expiresAtMs: NOW - 1 }));
    });
    expect([await has(t), await has(t, "bob"), await has(t, "cat")]).toEqual([
      true,
      false,
      false,
    ]);

    await start(t);
    customers.set("ann", { status: 500, body: {} });
    await sweep(t);
    expect(await has(t)).toBe(true);

    customers.set("ann", none);
    await t.mutation(api.lib.refresh, { appUserId: "ann" });
    await pass(t, 10_000);
    expect(await has(t)).toBe(false);
  });

  test("leaves the old rows alone, so going back to 0.3 is safe", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      await ctx.db.insert("entitlements", old("ann"));
      await ctx.db.insert("entitlements", old("bob", { isActive: false }));
    });
    const rows = () => t.run((ctx) => ctx.db.query("entitlements").collect());
    const before = await rows();
    customers.set("ann", none);
    customers.set("bob", premium());
    await start(t);
    await pass(t, 1_000);
    expect([await has(t), await has(t, "bob")]).toEqual([false, true]);
    expect(await rows()).toEqual(before);
  });

  test("access outlasts a wrong API key, even for someone who renews", async () => {
    const t = setup();
    await t.run((ctx) =>
      ctx.db.insert("entitlements", old("ann", { expiresAtMs: NOW + HOUR })),
    );
    customers.set("ann", { status: 401, body: {} });
    await start(t);
    await pass(t, 2 * HOUR);
    expect(await has(t)).toBe(true);
    customers.set("ann", premium(null));
    await pass(t, 2 * HOUR);
    expect(
      (await t.query(api.lib.getCustomer, { appUserId: "ann" }))?.entitlements,
    ).toEqual([{ id: "premium", expiresAt: null }]);
  });

  test("gives access back to someone 0.3 locked out by mistake", async () => {
    const t = setup();
    await t.run((ctx) =>
      ctx.db.insert("entitlements", old("bob", { isActive: false })),
    );
    customers.set("bob", premium());
    await start(t);
    await pass(t, 0);
    expect(await has(t, "bob")).toBe(true);
  });

  test("deleteCustomer and purge remove the old personal data", async () => {
    const t = setup();
    await subscribed(t);
    await t.run(async (ctx) => {
      for (const appUserId of ["ann", "bob"]) {
        const transferId = await ctx.db.insert("transfers", { appUserId });
        await ctx.db.insert("transferParticipants", { appUserId, transferId });
        await ctx.db.insert("webhookEvents", { appUserId });
        await ctx.db.insert("entitlements", old(appUserId));
      }
    });
    const left = () =>
      t.run(async (ctx) => {
        const tables = [
          "subscribers",
          "reads",
          "transfers",
          "transferParticipants",
          "webhookEvents",
          "entitlements",
        ] as const;
        const counts: number[] = [];
        for (const table of tables)
          counts.push((await ctx.db.query(table).collect()).length);
        return counts;
      });
    await t.mutation(api.lib.deleteCustomer, { appUserId: "ann" });
    expect(await left()).toEqual([0, 1, 1, 1, 1, 1]);
    expect(await has(t)).toBe(false);
    await pass(t, 0);
    expect(await waitingJobs(t)).toEqual([]);

    await t.mutation(internal.legacy.purge, {});
    for (let i = 0; i < 10; i++) await pass(t, 10);
    expect(await left()).toEqual([0, 1, 0, 0, 0, 1]);
    expect(await has(t, "bob")).toBe(true);

    customers.set("bob", premium());
    await start(t);
    await pass(t, 0);
    await t.mutation(internal.legacy.purge, {});
    await pass(t, 10);
    expect(await left()).toEqual([1, 2, 0, 0, 0, 0]);
    expect(await has(t, "bob")).toBe(true);
  });
});

describe("RevenueCat's own rules", () => {
  test.each([
    ["a path", ""],
    ["a full URL", "https://api.revenuecat.com"],
  ])("follows a next page given as %s", async (_, origin) => {
    nextPage = `${origin}/v2/projects/proj1/customers/ann/subscriptions?starting_after=sub1`;
    const t = setup();
    await subscribed(t);
    const customer = await t.query(api.lib.getCustomer, { appUserId: "ann" });
    expect(customer?.subscriptions.map((s) => s.id)).toEqual(["sub1", "sub2"]);
  });

  test("looks up a name once, and starts over before there are too many", async () => {
    const t = setup();
    const renew = async (appUserId: string, product_id: string) => {
      const subscriptions = [subscription({ product_id })];
      customers.set(appUserId, { ...premium(), subscriptions });
      await post(t, event("RENEWAL", { app_user_id: appUserId }));
      await pass(t, 250);
    };
    const stored = () => t.run((ctx) => ctx.db.query("names").first());
    names.set("prod2", { store_identifier: "pro:yearly" });
    await renew("ann", "prod1");
    await renew("bob", "prod2");
    await renew("ann", "prod1");
    expect(calls.filter((path) => path.includes("/products/"))).toHaveLength(2);

    const full = Array.from({ length: 1_024 }, (_, i) => [`old${i}`, "x"]);
    const { _id } = (await stored())!;
    await t.run((ctx) =>
      ctx.db.patch("names", _id, { names: Object.fromEntries(full) }),
    );
    await renew("ann", "prod1");
    expect((await stored())?.names).toEqual({ prod1: "pro:monthly" });
  });

  test("an entitlement RevenueCat can't name doesn't hold up the others", async () => {
    const t = setup();
    const lost = { entitlement_id: "entl2", expires_at: null };
    await subscribed(t, { ...premium(), active: [lost, ...premium().active] });
    expect(await has(t, "ann", "entl2")).toBe(true);
    names.set("entl2", { lookup_key: "extra" });
    await post(t, event("RENEWAL"));
    await pass(t, 250);
    expect(await has(t, "ann", "extra")).toBe(true);
    expect(await has(t)).toBe(true);
  });

  test("a transfer that names an anonymous ID reaches the signed-in user", async () => {
    const t = setup();
    await subscribed(t);
    const anonymous = "$RCAnonymousID:1";
    aliases.set(anonymous, [anonymous, "ann"]);
    customers.set(anonymous, none).set("ann", none).set("bob", premium());
    await post(
      t,
      event("TRANSFER", {
        transferred_from: [anonymous],
        transferred_to: ["bob"],
      }),
    );
    await pass(t, 250);
    await pass(t, 300);
    expect(await has(t, "bob")).toBe(true);
    expect(await has(t)).toBe(false);
  });

  test("a deleted customer's old anonymous ID goes with them", async () => {
    const t = setup();
    const anonymous = "$RCAnonymousID:1";
    const newer = "$RCAnonymousID:2";
    customers.set(anonymous, premium()).set("ann", premium());
    await post(t, event("INITIAL_PURCHASE", { app_user_id: anonymous }));
    await pass(t, 0);
    expect(await has(t, anonymous)).toBe(true);
    aliases.set("ann", ["ann", anonymous]).set(anonymous, ["ann", anonymous]);

    customers.set("ann", { status: 500, body: {} });
    await t.mutation(api.lib.deleteCustomer, { appUserId: "ann" });
    await pass(t, 0);
    customers.set("ann", premium());
    await pass(t, 10_000);
    expect(await has(t, anonymous)).toBe(false);
    await post(t, event("RENEWAL", { app_user_id: anonymous }));
    await pass(t, 10_000);
    expect(await has(t, anonymous)).toBe(false);

    await t.mutation(api.lib.refresh, { appUserId: "ann" });
    await pass(t, 10_000);
    expect(await has(t)).toBe(true);
    await pass(t, 60_000);

    customers.set(newer, premium()).set("ann", none);
    await post(t, event("INITIAL_PURCHASE", { app_user_id: newer }));
    await pass(t, 0);
    aliases.set(anonymous, ["ann", anonymous, newer]);
    await post(t, event("TRANSFER", { transferred_from: [anonymous] }));
    await pass(t, 4_000);
    expect([await has(t), await has(t, newer)]).toEqual([false, true]);
  });

  test("a read of an old anonymous ID ends when its customer was deleted", async () => {
    const t = setup();
    const anonymous = "$RCAnonymousID:1";
    customers.set(anonymous, premium());
    aliases.set(anonymous, ["ann", anonymous]);
    await t.mutation(api.lib.deleteCustomer, { appUserId: "ann" });
    await pass(t, 0);
    await post(
      t,
      event("EXPIRATION", { app_user_id: anonymous, aliases: ["ann"] }),
    );
    await pass(t, 250);
    expect(await has(t, anonymous)).toBe(false);
    expect(await waitingJobs(t)).toEqual([]);
  });

  test("someone who comes back while their other IDs are looked up is read", async () => {
    const t = setup();
    customers.set("ann", premium());
    await t.mutation(api.lib.deleteCustomer, { appUserId: "ann" });
    await t.mutation(api.lib.refresh, { appUserId: "ann" });
    await t.run(async (ctx) => {
      const read = await ctx.db.query("reads").first();
      await ctx.scheduler.cancel(read!.jobId!);
    });
    await pass(t, 5 * 60_000);
    await t.mutation(internal.sync.follow, { appUserId: "ann", other: "ann" });
    await sweep(t);
    expect(await has(t)).toBe(true);
  });

  test("someone deleted during an outage can come back right after it", async () => {
    const t = setup();
    customers.set("ann", { status: 500, body: {} });
    await t.mutation(api.lib.deleteCustomer, { appUserId: "ann" });
    await pass(t, 0);
    await t.mutation(api.lib.refresh, { appUserId: "ann" });
    customers.set("ann", premium());
    await pass(t, 10_000);
    expect(await has(t)).toBe(true);
  });

  test("refreshAll reads every customer again, with or without access", async () => {
    const t = setup();
    await subscribed(t);
    customers.set("bob", none);
    await post(t, event("INITIAL_PURCHASE", { app_user_id: "bob" }));
    await pass(t, 250);
    customers.set("bob", premium());
    calls = [];
    await t.mutation(internal.sync.refreshAll, {});
    await pass(t, 0);
    await pass(t, 500);
    expect(await has(t, "bob")).toBe(true);
    expect(
      calls.filter((path) => path.endsWith("/subscriptions")),
    ).toHaveLength(2);
  });
});
