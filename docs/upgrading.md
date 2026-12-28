# Upgrading from 0.3

0.4 asks RevenueCat who has access instead of working it out from webhooks. That
fixes several cases where people had the wrong access, and it needs a RevenueCat
API key.

## Steps

1. Update to `convex` 1.52 or later, Node 22 or later and `convex-revenuecat`
   0.4.
2. Follow steps 2 and 3 of the [setup](../README.md#setup). Keep your current
   `REVENUECAT_WEBHOOK_AUTH`.
3. Remove `registerRoutes` from `convex/http.ts`. On 0.1 and 0.2, remove the
   route that uses `httpHandler` instead. The webhook URL stays the same, unless
   you chose your own path. In that case, change the URL in RevenueCat.
4. Replace the methods below and deploy.

Nobody loses access while this happens. Each customer keeps their old access
until they have been read from RevenueCat, which starts by itself after the
deploy and handles about 7,000 customers an hour. Past subscribers are read too,
so anyone 0.3 locked out by mistake gets their access back.

The old data stays until you delete it. If you go back to 0.3.2, people have the
access they had when you upgraded. If you then upgrade again, run
`npx convex run --component revenuecat sync:refreshAll` once.

Once you're happy with 0.4, delete the old data (invoices, transfers, currency,
webhook payloads and so on). This can't be undone:

```bash
npx convex run --component revenuecat legacy:purge
```

`deleteCustomer` also removes a customer's old rows. If you deleted people under
0.3, call it once more for them: that also removes data under the anonymous ID
they had before logging in, unless you deleted them at RevenueCat too.

## What replaces what

`customer` is the result of `getCustomer`.

| 0.3                                                                          | 0.4                                                                    |
| :--------------------------------------------------------------------------- | :--------------------------------------------------------------------- |
| `hasEntitlement`                                                             | The same                                                               |
| `api()`                                                                      | Your own query, as in the README                                       |
| `getActiveEntitlements`, `getEntitlement`                                    | `customer.entitlements`                                                |
| `isSubscriber`, `hasAnyEntitlement`                                          | `customer.entitlements.length > 0`, which includes lifetime purchases  |
| `getActiveSubscriptions`                                                     | `customer.subscriptions.filter((s) => s.givesAccess)`                  |
| `getAllSubscriptions`, `getLatestSubscription`                               | `customer.subscriptions`                                               |
| `isInTrial`                                                                  | `customer.subscriptions.some((s) => s.status === "trialing")`          |
| `isInGracePeriod`, `getSubscriptionsInGracePeriod`                           | `customer.subscriptions.filter((s) => s.status === "in_grace_period")` |
| `getExpiresAtMs`, `getRenewsAtMs`                                            | `entitlement.expiresAt`, `subscription.periodEndsAt`                   |
| `willRenew(sub)`                                                             | `sub.willRenew`                                                        |
| `syncSubscriber`                                                             | `refresh`                                                              |
| `onEntitlementActivated`, `onEntitlementDeactivated`                         | `ON_ACCESS_CHANGE`                                                     |
| `onCustomerDeleted`                                                          | Your own code after `deleteCustomer`                                   |
| Consumables, invoices, transfers, experiments and virtual currency           | `ON_EVENT`, saving what you need in your own tables                    |
| Customer attributes, `redactPayload`, `getAllEntitlements`, `wasInTrialEver` | Removed                                                                |
