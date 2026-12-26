import type { Infer } from "convex/values";
import type { names, snapshot } from "./schema.js";
import { isAnonymous } from "./tables.js";

type Names = Infer<typeof names>;
type Snapshot = Infer<typeof snapshot>;
type Page<T> = { items: T[]; next_page?: string | null };
type Credentials = { API_KEY: string; PROJECT_ID: string };

type ApiCustomer = {
  active_entitlements?: Page<{
    entitlement_id: string;
    expires_at: number | null;
  }>;
};
type ApiSubscription = {
  id: string;
  product_id: string | null;
  entitlements: Page<{ lookup_key: string }>;
  store: string;
  status: string;
  gives_access: boolean;
  auto_renewal_status: string;
  environment: string;
  starts_at: number;
  current_period_ends_at: number | null;
  management_url: string | null;
};

const API = "https://api.revenuecat.com";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PLAY_RENEWAL_GAP = 6 * HOUR;
const RENEWS = new Set([
  "will_renew",
  "will_change_product",
  "has_already_renewed",
]);

export class RevenueCatError extends Error {
  constructor(
    readonly status: number,
    readonly waitMs: number,
    problem = `RevenueCat answered ${status}`,
  ) {
    super(problem);
  }
}

async function get<T>(env: Credentials, path: string): Promise<T> {
  const response = await fetch(new URL(path, API), {
    headers: { Authorization: `Bearer ${env.API_KEY}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok) return (await response.json()) as T;
  const { backoff_ms = 0 } = (await response.json().catch(() => ({}))) as {
    backoff_ms?: number;
  };
  const retryAfterMs =
    Number(response.headers.get("retry-after") ?? 0) * 1000 || 0;
  throw new RevenueCatError(
    response.status,
    Math.max(backoff_ms, retryAfterMs),
    response.status === 401 || response.status === 403
      ? `RevenueCat refused API_KEY (${response.status}). It must be a v2 key that can read customers, subscriptions, entitlements and products.`
      : undefined,
  );
}

async function all<T>(env: Credentials, first: Page<T> | string): Promise<T[]> {
  let page = typeof first === "string" ? await get<Page<T>>(env, first) : first;
  const items = [...page.items];
  while (page.next_page) {
    page = await get<Page<T>>(env, page.next_page);
    items.push(...page.items);
  }
  return items;
}

const nameLookup = (names: Names | null) =>
  new Map(
    [...(names?.entitlements ?? []), ...(names?.products ?? [])].map((n) => [
      n.id,
      n.name,
    ]),
  );

/**
 * RevenueCat's customers carry internal IDs, so this maps them to the names
 * apps use. An ID that isn't in RevenueCat's lists keeps itself as its name and
 * is looked up again after an hour, so it can't hold up the customer.
 */
async function namesFor(
  env: Credentials,
  project: string,
  used: Record<"entitlements" | "products", string[]>,
  cached: Names | null,
): Promise<Names | null> {
  const loadedAt = Date.now();
  const age = loadedAt - (cached?.loadedAt ?? 0);
  const nameOf = nameLookup(cached);
  const current = [...used.entitlements, ...used.products].every((id) => {
    const name = nameOf.get(id);
    return age < (name === undefined ? MINUTE : name === id ? HOUR : Infinity);
  });
  if (current) return cached;
  const list = async (kind: keyof typeof used, field: string) => {
    const listed = await all<{ id: string } & Record<string, string>>(
      env,
      `${project}/${kind}?limit=100`,
    );
    const known = new Map([
      ...used[kind].map((id) => [id, id] as const),
      ...(cached?.[kind] ?? []).map((n) => [n.id, n.name] as const),
      ...listed.map((item) => [item.id, item[field]!] as const),
    ]);
    for (const id of used[kind])
      if (known.get(id) === id)
        console.error(`[revenuecat] ${id} is not in RevenueCat's ${kind}`);
    return [...known].map(([id, name]) => ({ id, name }));
  };
  const [entitlements, products] = await Promise.all([
    list("entitlements", "lookup_key"),
    list("products", "store_identifier"),
  ]);
  return { entitlements, products, loadedAt };
}

export async function readCustomer(
  env: Credentials,
  appUserId: string,
  cached: Names | null,
): Promise<{
  snapshot: Snapshot;
  names: Names | null;
  mergedInto: string[];
}> {
  const now = Date.now();
  const project = `/v2/projects/${encodeURIComponent(env.PROJECT_ID)}`;
  const path = `${project}/customers/${encodeURIComponent(appUserId)}`;
  const [customer, subscriptions, aliases] = await Promise.all([
    get<ApiCustomer>(env, path),
    all<ApiSubscription>(env, `${path}/subscriptions?limit=100`),
    isAnonymous(appUserId)
      ? all<{ id: string }>(env, `${path}/aliases?limit=100`)
      : [],
  ]);
  if (!customer.active_entitlements)
    throw new RevenueCatError(502, 0, "RevenueCat sent no entitlements");
  const active = await all(env, customer.active_entitlements);

  const used = {
    entitlements: active.map((a) => a.entitlement_id),
    products: subscriptions.flatMap((s) => s.product_id ?? []),
  };
  const names = await namesFor(env, project, used, cached);
  const nameOf = nameLookup(names);

  const entitlements = new Map<string, number | null>();
  for (const { entitlement_id, expires_at } of active) {
    const name = nameOf.get(entitlement_id);
    if (name === undefined)
      throw new RevenueCatError(
        502,
        MINUTE,
        `Unknown RevenueCat entitlement ${entitlement_id}`,
      );
    entitlements.set(name, expires_at);
  }
  for (const s of subscriptions) {
    const gapEndsAt = (s.current_period_ends_at ?? 0) + PLAY_RENEWAL_GAP;
    if (
      s.store !== "play_store" ||
      s.auto_renewal_status !== "will_renew" ||
      (s.current_period_ends_at ?? 0) > now ||
      gapEndsAt < now
    )
      continue;
    for (const { lookup_key } of s.entitlements.items)
      if (!entitlements.has(lookup_key))
        entitlements.set(lookup_key, gapEndsAt);
  }

  return {
    names: names === cached ? null : names,
    mergedInto: aliases.map((a) => a.id).filter((id) => !isAnonymous(id)),
    snapshot: {
      entitlements: [...entitlements].map(([id, expiresAt]) => ({
        id,
        expiresAt,
      })),
      subscriptions: subscriptions.map((s) => ({
        id: s.id,
        productId: (s.product_id && nameOf.get(s.product_id)) ?? s.product_id,
        entitlementIds: s.entitlements.items.map((e) => e.lookup_key),
        store: s.store,
        status: s.status,
        givesAccess: s.gives_access,
        willRenew: RENEWS.has(s.auto_renewal_status),
        isSandbox: s.environment === "sandbox",
        startedAt: s.starts_at,
        periodEndsAt: s.current_period_ends_at,
        managementUrl: s.management_url,
      })),
    },
  };
}
