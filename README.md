# convex-revenuecat

[![npm](https://img.shields.io/npm/v/convex-revenuecat)](https://www.npmjs.com/package/convex-revenuecat)
[![Convex component](https://www.convex.dev/components/badge/ramonclaudio-convex-revenuecat)](https://www.convex.dev/components/ramonclaudio-convex-revenuecat)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

Who has access, live in your Convex database.

RevenueCat already knows who is subscribed. This component keeps a copy of its
answer in Convex, so checking access is one database read and your UI updates by
itself when someone buys, renews, gets a refund or runs out.

```typescript
const isPremium = await revenuecat.hasEntitlement(ctx, {
  appUserId: identity.subject,
  entitlementId: "premium",
});
```

Purchases still happen in your app with the
[RevenueCat SDK](https://www.revenuecat.com/docs/getting-started/installation).

## Setup

**1. Install.** Needs `convex` 1.52 or later.

```bash
npm install convex-revenuecat
```

**2. Add the component** in `convex/convex.config.ts`.

```typescript
import { defineApp } from "convex/server";
import { v } from "convex/values";
import revenuecat from "convex-revenuecat/convex.config";

const app = defineApp({
  env: {
    REVENUECAT_API_KEY: v.string(),
    REVENUECAT_PROJECT_ID: v.string(),
    REVENUECAT_WEBHOOK_AUTH: v.string(),
  },
});

app.use(revenuecat, {
  httpPrefix: "/webhooks/",
  env: {
    API_KEY: app.env.REVENUECAT_API_KEY,
    PROJECT_ID: app.env.REVENUECAT_PROJECT_ID,
    WEBHOOK_AUTH: app.env.REVENUECAT_WEBHOOK_AUTH,
  },
});

export default app;
```

**3. Set the three values.** In RevenueCat, create a **v2** secret API key with
read access to customers, subscriptions, entitlements and products. The project
ID is under Project Settings → General.

```bash
npx convex env set REVENUECAT_API_KEY "sk_..."
npx convex env set REVENUECAT_PROJECT_ID "proj..."
npx convex env set REVENUECAT_WEBHOOK_AUTH "$(openssl rand -base64 32)"
```

**4. Add the webhook.** In RevenueCat, go to Integrations → Webhooks. They are a
Pro feature, free up to $2,500 of monthly tracked revenue. The URL is
`https://<your-deployment>.convex.site/webhooks/revenuecat` and the
authorization header is the value of `REVENUECAT_WEBHOOK_AUTH`.

## Use it

```typescript
import { v } from "convex/values";
import { RevenueCat } from "convex-revenuecat";
import { components } from "./_generated/api";
import { mutation, query } from "./_generated/server";

const revenuecat = new RevenueCat(components.revenuecat);

export const isPremium = query({
  args: {},
  returns: v.boolean(),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return false;
    return await revenuecat.hasEntitlement(ctx, {
      appUserId: identity.subject,
      entitlementId: "premium",
    });
  },
});

export const refreshPurchases = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not signed in");
    return await revenuecat.refresh(ctx, { appUserId: identity.subject });
  },
});
```

`appUserId` must be the ID your app passes to `Purchases.logIn()`. Always take
it from `ctx.auth`, never from the client, or anyone could read anyone's
purchases. With Convex Auth v2, `subject` is a session ID, so use your user's ID
instead.

| Method                                              | What it does                                                                                     |
| :-------------------------------------------------- | :----------------------------------------------------------------------------------------------- |
| `hasEntitlement(ctx, { appUserId, entitlementId })` | Whether the customer has this entitlement right now.                                             |
| `getCustomer(ctx, { appUserId })`                   | Active entitlements and all subscriptions, or `null` if unknown.                                 |
| `refresh(ctx, { appUserId })`                       | Reads the customer from RevenueCat again, at most every 10 seconds.                              |
| `deleteCustomer(ctx, { appUserId })`                | Deletes what's stored here about the customer, except their IDs. Their data at RevenueCat stays. |

Call `refresh` from your app after a purchase, a restore or `Purchases.logIn`,
and when a RevenueCat paywall closes. Access then doesn't wait for the webhook,
and `logIn` doesn't send one:

```typescript
await Purchases.purchasePackage(selectedPackage);
await refreshPurchases(); // useMutation(api.purchases.refreshPurchases)
```

A deleted customer stays deleted: only their IDs are kept, so that a late
webhook can't bring them back. Calling `refresh` for their ID starts again.

This covers the anonymous ID they had before logging in, too. `deleteCustomer`
asks RevenueCat for it, so if you also delete the customer at RevenueCat, do
that a minute later. Otherwise RevenueCat can't tell which ID was theirs.

To return a customer from your own query, use `v.union(vCustomer, v.null())` as
its `returns`. `vCustomer` comes from `convex-revenuecat`.

Each subscription has `id`, `productId`, `entitlementIds`, `store`, `status`,
`givesAccess`, `willRenew`, `isSandbox`, `startedAt`, `periodEndsAt` and
`managementUrl`. For example, a trial is `status === "trialing"`.

## Run code when something happens

Both hooks are optional internal mutations. Add them to `env` in
`convex.config.ts`, next to `API_KEY`:

```typescript
import { internal } from "./_generated/api";

    ON_ACCESS_CHANGE: internal.purchases.onAccessChange,
    ON_EVENT: internal.purchases.onEvent,
```

```typescript
import { accessChangeArgs, eventArgs } from "convex-revenuecat";

// An entitlement turned on or off, including when it simply ran out.
export const onAccessChange = internalMutation({
  args: accessChangeArgs,
  returns: v.null(),
  handler: async (ctx, { appUserId, entitlementId, active, expiresAt }) => {
    return null;
  },
});

// Every RevenueCat event, once. Use it to credit consumables or for analytics.
// If it throws, RevenueCat sends the event again, up to five times.
export const onEvent = internalMutation({
  args: eventArgs,
  returns: v.null(),
  handler: async (ctx, { event }) => {
    return null;
  },
});
```

To sell coins or credits, log the user in before the purchase so the event
carries their ID, and take coins back on `CANCELLATION`, which RevenueCat sends
when a one-time purchase is refunded.
[The example](example/convex/revenuecat.ts) does both, with a test.

Both hooks run inside the component's own transaction, so changes always arrive
in order. If a hook throws or runs into Convex's one-second limit, only its own
writes are undone and access is still updated. `ON_ACCESS_CHANGE` isn't called
again for that change. Schedule slow work instead of doing it in a hook.

Convex doesn't allow names that start with `$` or aren't plain ASCII. If your
RevenueCat metadata has them, they arrive URL-encoded: `$ref` is `%24ref`.

In a new project, run `npx convex dev` once before adding hooks, so that
`_generated` exists.

## How it behaves

- A webhook, a `refresh` or an expiry makes the component read the customer from
  RevenueCat and save the answer. The event itself never decides access, so
  late, repeated or reordered events can't break it.
- A webhook is read at once. More events for the same customer share the next
  read, at least 250 ms later. RevenueCat's API can lag behind its webhooks, so
  the customer is read once or twice more in the next 30 seconds.
- Access ends about a second after it expires, without a webhook.
- If RevenueCat can't be reached, reads are retried and access lasts up to three
  days past its expiry, as in RevenueCat's own SDKs.
- Google Play renewals can show a short gap, so access continues for up to six
  hours while a renewal is expected.
- Sandbox purchases give access too, as they do in RevenueCat. Check `isSandbox`
  if you need to tell them apart.
- RevenueCat sends nothing when you attach an entitlement to a product people
  already own, or for events while a webhook is disabled. To read everyone
  again, at about 7,000 customers an hour, run
  `npx convex run --component revenuecat sync:refreshAll`.
- Event IDs are kept for 30 days. Payloads and customer attributes aren't
  stored.

To also verify RevenueCat's webhook signature, turn on HMAC signing for the
webhook, add `SIGNING_SECRET` to the component's `env` and set it like the other
values.

## Test it

```typescript
import component from "convex-revenuecat/test";

const t = convexTest(schema, import.meta.glob("./**/*.*s"));
component.register(t);
await component.setCustomer(t, "user1", {
  entitlements: [{ id: "premium", expiresAt: null }],
});
```

`setCustomer` gives a customer access without calling RevenueCat. See
[the example's test](example/convex/revenuecat.test.ts).

## More

- [Upgrading from 0.3](docs/upgrading.md)
- [Example backend](example/convex/revenuecat.ts)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Reporting a vulnerability](SECURITY.md)

Apache-2.0
