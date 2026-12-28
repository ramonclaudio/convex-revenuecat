# How it works

You don't need any of this to get started. It's here for when you want to know
what happens in the less common cases.

## How access stays right

RevenueCat sends a webhook, which is basically just a message that something
changed. The component doesn't use that message to decide who has access. It
goes and asks RevenueCat, and then saves the answer. I did it that way because
webhooks can show up late, twice or out of order, and this way none of that can
give or take away access by mistake.

- The first webhook gets handled right away. If more come in for the same
  customer, they share the next read, which is at least 250 ms later.
- RevenueCat's API can be a little behind its webhooks, so the component checks
  again once or twice in the next 30 seconds.
- When a subscription runs out, access stops about a second later, and that
  doesn't need a webhook.

## When something goes wrong

If RevenueCat is down, the component keeps trying, and your customers keep their
access for up to three more days. RevenueCat's own SDKs do the same thing.

Google Play can also be late with a renewal, so when one is expected, customers
keep their access for up to six more hours.

## Read everyone again

There are two cases where RevenueCat doesn't send anything. One is when you add
an entitlement to a product people already own, and the other is when something
changes while your webhook is off. If that happens, just run this and it reads
everyone again, at about 7,000 customers an hour.

```bash
npx convex run --component revenuecat sync:refreshAll
```

## Your functions

These are the rules for `ON_ACCESS_CHANGE` and `ON_EVENT`.

- Changes always show up in order.
- Each function gets one second, so if you have something slow to do, schedule
  another function for it.
- If your function fails, Convex only undoes what that function wrote, so the
  customer's access still gets saved.
- If `ON_EVENT` fails, RevenueCat sends the event again, up to five times.
  `ON_ACCESS_CHANGE` only gets one try.
- `ON_ACCESS_CHANGE` also runs when access just runs out.
- `ON_ACCESS_CHANGE` only runs when something changes. If you use it to keep
  `isPremium` on your own users table, fill that in once with `hasEntitlement`
  for the people who already have access.
- Convex doesn't allow names that start with `$` or have letters like `é`, so if
  your RevenueCat metadata has any, the component renames them. For example,
  `$ref` turns into `%24ref`.

If you're selling coins or credits, log the user in before they buy so the event
has their ID on it. Then take the coins back on `CANCELLATION`, because that's
what RevenueCat sends when a one-time purchase gets refunded.
[The example](../example/convex/revenuecat.ts) does both.

## Delete a customer

`deleteCustomer` deletes everything the component has on a customer except their
IDs. It keeps those so a late webhook can't bring the customer back. If you want
to start over with them, just call `refresh` with the same ID.

It also deletes what was saved under the anonymous ID they had before logging
in. The component has to ask RevenueCat for that one, so if you're deleting them
at RevenueCat too, wait a minute before you do.

## What gets stored

The component stores each customer's active entitlements and all their
subscriptions. It also keeps event IDs for 30 days, but not what's in the events
or any customer attributes.

Each subscription has `id`, `productId`, `entitlementIds`, `store`, `status`,
`givesAccess`, `willRenew`, `isSandbox`, `startedAt`, `periodEndsAt` and
`managementUrl`. If someone is on a trial, `status` is `"trialing"`. If their
payment failed, it's `"in_grace_period"` or `"in_billing_retry"`, so you can ask
them to fix it and link to `managementUrl`.

If you want to return a customer from your own query, import `vCustomer` from
`convex-revenuecat` and set `returns` to `v.union(vCustomer, v.null())`.
