# convex-revenuecat

[![npm](https://img.shields.io/npm/v/convex-revenuecat)](https://www.npmjs.com/package/convex-revenuecat)
[![Convex component](https://www.convex.dev/components/badge/ramonclaudio-convex-revenuecat)](https://www.convex.dev/components/ramonclaudio-convex-revenuecat)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

In-app purchases and subscriptions for Convex apps, using RevenueCat. Check who
has access to your paid features, right from your own database. It works with
Expo, React Native, SwiftUI and Kotlin.

RevenueCat already knows who has access, so this component keeps a copy of that
answer in Convex and keeps it up to date. That way checking access is just one
call, and your screens update on their own when someone buys, renews or gets a
refund.

```typescript
const isPremium = await revenuecat.hasEntitlement(ctx, {
  appUserId: identity.subject,
  entitlementId: "premium",
});
```

You still use the
[RevenueCat SDK](https://www.revenuecat.com/docs/getting-started/installation)
in your app for the actual purchases.

I made this while I was adding RevenueCat to my own Convex apps. I didn't want
to write the same webhook code for every app, or call RevenueCat every time I
needed to check if someone was premium.

## Setup

**1. Install the package.** You need `convex` 1.52 or later.

```bash
npm install convex-revenuecat
```

**2. Add the component.** This goes in `convex/convex.config.ts`.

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

**3. Set three values.** In RevenueCat, open **API keys** and create a secret
key. Pick version **V2** and let it read customers, subscriptions, entitlements
and products. Then go to **Project settings**, **General** and copy your project
ID.

```bash
npx convex env set REVENUECAT_API_KEY "sk_..."
npx convex env set REVENUECAT_PROJECT_ID "proj..."
npx convex env set REVENUECAT_WEBHOOK_AUTH "$(openssl rand -base64 32)"
```

The last one makes a random password for you. You need it in the next step, and
`npx convex env get REVENUECAT_WEBHOOK_AUTH` shows it. Now run `npx convex dev`
to deploy.

**4. Connect RevenueCat to Convex.** In RevenueCat, open **Integrations**, then
**Webhooks**, and create one.

- The URL is `https://<your-deployment>.convex.site/webhooks/revenuecat`
- The authorization header is the password from step 3

That's it. RevenueCat now tells Convex whenever something changes. If the
password doesn't match, you'll see it in your Convex logs. Webhooks need
RevenueCat's Pro plan, which is free up to $2,500 of revenue a month.

## Check access

An _entitlement_ is just RevenueCat's word for something a customer gets to use,
like `premium`. This goes in `convex/purchases.ts`.

```typescript
import { v } from "convex/values";
import { RevenueCat, vCustomer } from "convex-revenuecat";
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

export const customer = query({
  args: {},
  returns: v.union(vCustomer, v.null()),
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    return await revenuecat.getCustomer(ctx, { appUserId: identity.subject });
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

Then in your app it's just `useQuery(api.purchases.isPremium)`. If a mutation is
something people pay for, call `hasEntitlement` at the start of it too, because
hiding a button in your app doesn't stop anyone.

**Use the same user ID everywhere.** Whatever ID your app gives to
`Purchases.logIn()` is the one to use as `appUserId`. Always read it from
`ctx.auth` and don't let the app send it, because then anyone could look up
anyone.

If you're on Convex Auth, `subject` isn't your user's ID and it changes every
time they sign in, so use `getAuthUserId(ctx)` instead. Return that ID from a
query so your app can pass it to `Purchases.logIn()` too.

## Use it in your app

**Expo and React Native.** Call `Purchases.configure` when your app starts like
you normally would, and then use this hook once, near the top of your app.

```tsx
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useRevenueCat } from "convex-revenuecat/react";
import Purchases from "react-native-purchases";

const { isLoading, isAuthenticated } = useConvexAuth();
const { userId } = useAuth(); // from Clerk, or whatever you use

const signedIn = useRevenueCat(Purchases, {
  userId: isLoading ? undefined : isAuthenticated ? userId : null,
  customer: useQuery(api.purchases.customer),
  refresh: useMutation(api.purchases.refreshPurchases),
});
```

It logs your user in and out of RevenueCat. It also refreshes Convex after a
purchase, a restore or a login, so your customer isn't stuck waiting for the
webhook. Wait for `signedIn` before you show the buy button, so nobody buys
something on the wrong account.

On web and in Expo Go, RevenueCat's SDK doesn't tell the hook about a purchase,
so there your customer waits for the webhook. That usually takes a few seconds,
but it can take up to a minute.

If your Expo app uses CocoaPods, which is the default in SDK 58, install
`react-native-purchases@11`. Version 12 only works with Swift packages.

**SwiftUI, Kotlin or anything else.** Log in to RevenueCat with your user's ID
and call `refreshPurchases` after a login, a purchase or a restore.
[Here's the code](docs/swift-and-kotlin.md).

## Methods

| Method                                              | What it does                                                                              |
| :-------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| `hasEntitlement(ctx, { appUserId, entitlementId })` | Checks if the customer has this entitlement now.                                          |
| `getCustomer(ctx, { appUserId })`                   | Gets active entitlements and all subscriptions, or `null` for an unknown customer.        |
| `refresh(ctx, { appUserId })`                       | Reads the customer from RevenueCat again, at most every 10 seconds.                       |
| `deleteCustomer(ctx, { appUserId })`                | Deletes the customer's data from Convex, except their IDs. RevenueCat keeps its own data. |

## Run your own code

You can also have the component call two of your own functions. Both are
optional.

- `ON_ACCESS_CHANGE` runs when someone gets or loses access.
- `ON_EVENT` runs once for every RevenueCat event, so that's the one to use for
  coins or credits.

First, add the functions to `convex/purchases.ts`.

```typescript
import { accessChangeArgs, eventArgs } from "convex-revenuecat";
import { internalMutation } from "./_generated/server";

export const onAccessChange = internalMutation({
  args: accessChangeArgs,
  returns: v.null(),
  handler: async (ctx, { appUserId, entitlementId, active, expiresAt }) => {
    return null;
  },
});

export const onEvent = internalMutation({
  args: eventArgs,
  returns: v.null(),
  handler: async (ctx, { event }) => {
    return null;
  },
});
```

Then tell the component about them in `convex/convex.config.ts`. If it's a new
project, run `npx convex dev` once before you do this, because that's what
creates the `_generated` folder.

```typescript
import { internal } from "./_generated/api";

app.use(revenuecat, {
  httpPrefix: "/webhooks/",
  env: {
    // Keep the three values from step 2 here.
    ON_ACCESS_CHANGE: internal.purchases.onAccessChange,
    ON_EVENT: internal.purchases.onEvent,
  },
});
```

Keep your functions short, because each one only gets a second.
[Here are the rules](docs/how-it-works.md#your-functions), and there's
[a coins example](example/convex/revenuecat.ts) you can copy.

## Test your app

You can give a customer access in a test without calling RevenueCat at all.

```typescript
import component from "convex-revenuecat/test";

const t = convexTest(schema, import.meta.glob("./**/*.*s"));
component.register(t);
await component.setCustomer(t, "user1", {
  entitlements: [{ id: "premium", expiresAt: null }],
});
```

## Go live

- Set the three values again with `npx convex env set --prod`, and create
  another webhook in RevenueCat for your production URL.
- Let that webhook send sandbox purchases too. TestFlight and App Review use
  your live app, but what they buy is a sandbox purchase. That's also why you
  shouldn't lock out `isSandbox` customers in production.
- Use your App Store and Google Play keys in release builds. RevenueCat's SDK
  crashes on purpose if it finds a Test Store key in one.

## Good to know

- When a subscription runs out, access stops about a second later.
- If RevenueCat is down, your customers keep their access for up to three more
  days.
- Test purchases give access too. `isSandbox` tells you which ones they are.
- RevenueCat can also sign its messages. If you want the component to check
  that, turn on HMAC signing for the webhook and add `SIGNING_SECRET` to `env`
  like the other values.

## More

- [How it works](docs/how-it-works.md)
- [SwiftUI and Kotlin](docs/swift-and-kotlin.md)
- [Upgrading from 0.3 or earlier](docs/upgrading.md)
- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)
- [Reporting a security problem](SECURITY.md)

Apache-2.0
