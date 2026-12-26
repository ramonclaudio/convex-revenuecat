# Example app

One page that sells a product through RevenueCat's Test Store and shows the
customer's access live.

1. Follow the [setup](../README.md#setup) with this repo's Convex deployment.
   Name the entitlement `premium`.
2. Copy `.env.example` to `.env.local` and fill it in.
3. From the repo root, run `npm run dev` and, in a second terminal,
   `npm run example`.

Buy something and the page changes without a reload. Test Store subscriptions
renew and expire within minutes, so you can also watch access end by itself.
