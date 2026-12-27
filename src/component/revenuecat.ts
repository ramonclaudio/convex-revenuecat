import type { Infer } from "convex/values";
import type { snapshot } from "./schema.js";
import { isAnonymous } from "./tables.js";

export type Names = Record<string, string>;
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
  entitlements: Page<{ id: string; lookup_key: string }>;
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
const PLAY_RENEWAL_GAP = 6 * 3_600_000;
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

const projectPath = (env: Credentials) =>
  `/v2/projects/${encodeURIComponent(env.PROJECT_ID)}`;

const customerPath = (env: Credentials, appUserId: string) =>
  `${projectPath(env)}/customers/${encodeURIComponent(appUserId)}`;

/** The customer's other IDs. */
export async function readAliases(
  env: Credentials,
  appUserId: string,
): Promise<string[]> {
  const path = `${customerPath(env, appUserId)}/aliases?limit=100`;
  const aliases = await all<{ id: string }>(env, path);
  return aliases.map((a) => a.id).filter((id) => id !== appUserId);
}

export async function readCustomer(
  env: Credentials,
  appUserId: string,
): Promise<{ snapshot: Snapshot; unnamed: string[]; mergedInto: string[] }> {
  const now = Date.now();
  const path = customerPath(env, appUserId);
  const [customer, subscriptions, aliases] = await Promise.all([
    get<ApiCustomer>(env, path),
    all<ApiSubscription>(env, `${path}/subscriptions?limit=100`),
    isAnonymous(appUserId) ? readAliases(env, appUserId) : [],
  ]);
  if (!customer.active_entitlements)
    throw new RevenueCatError(502, 0, "RevenueCat sent no entitlements");
  const active = await all(env, customer.active_entitlements);

  const listed = new Map(
    subscriptions.flatMap((s) =>
      s.entitlements.items.map((e) => [e.id, e.lookup_key]),
    ),
  );
  const entitlements = new Map(
    active.map((a) => [
      listed.get(a.entitlement_id) ?? a.entitlement_id,
      a.expires_at,
    ]),
  );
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
    mergedInto: aliases.filter((id) => !isAnonymous(id)),
    unnamed: [
      ...new Set([
        ...active.map((a) => a.entitlement_id).filter((id) => !listed.has(id)),
        ...subscriptions.flatMap((s) => s.product_id ?? []),
      ]),
    ],
    snapshot: {
      entitlements: [...entitlements].map(([id, expiresAt]) => ({
        id,
        expiresAt,
      })),
      subscriptions: subscriptions.map((s) => ({
        id: s.id,
        productId: s.product_id,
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

/** Asks RevenueCat for the names apps use. IDs it no longer has are left out. */
export async function lookUpNames(
  env: Credentials,
  { subscriptions }: Snapshot,
  ids: string[],
): Promise<Names> {
  const names: Names = {};
  const lookUp = async (id: string) => {
    const isProduct = subscriptions.some((s) => s.productId === id);
    const kind = isProduct ? "products" : "entitlements";
    try {
      const item = await get<{
        lookup_key?: string;
        store_identifier?: string;
      }>(env, `${projectPath(env)}/${kind}/${encodeURIComponent(id)}`);
      const name = item.lookup_key ?? item.store_identifier;
      if (name) names[id] = name;
    } catch (error) {
      if (!(error instanceof RevenueCatError) || error.status !== 404)
        throw error;
      console.error(`[revenuecat] ${id} is not in RevenueCat's ${kind}`);
    }
  };
  await Promise.all(ids.map(lookUp));
  return names;
}

export const withNames = (customer: Snapshot, names: Names): Snapshot => ({
  entitlements: customer.entitlements.map((e) => ({
    ...e,
    id: names[e.id] ?? e.id,
  })),
  subscriptions: customer.subscriptions.map((s) => ({
    ...s,
    productId: (s.productId && names[s.productId]) ?? s.productId,
  })),
});
