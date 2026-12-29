# Security

Security fixes go into the latest version of `convex-revenuecat`.

## Report a vulnerability

Please don't open a public issue. Use
[GitHub's private reporting](https://github.com/ramonclaudio/convex-revenuecat/security/advisories/new)
or email `security@rmncldyo.com`.

Tell me which version you're on, what someone could do with it and how to
reproduce it. Leave out real keys, your `REVENUECAT_WEBHOOK_AUTH` value and
customer IDs, and only test on your own deployments.

I'll try to read it and get back to you within 7 days.

## What's covered

This covers the published package, which is the component, its webhook route and
the client. It doesn't cover the example app, or denial of service that needs a
valid `REVENUECAT_WEBHOOK_AUTH`.

If the problem is in Convex or RevenueCat, please report it to them.
