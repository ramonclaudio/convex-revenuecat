# Security

Security fixes ship for the latest minor release only, currently 0.4.x.

## Report a vulnerability

Please don't open a public issue. Use
[GitHub's private reporting](https://github.com/ramonclaudio/convex-revenuecat/security/advisories/new)
or email `security@rmncldyo.com`.

Say which version is affected, what an attacker could do and how to reproduce
it. Leave out real keys, `REVENUECAT_WEBHOOK_AUTH` values and customer IDs, and
only test on deployments you control.

I'll try to read it and get back to you within 7 days.

## Scope

In scope is the published package: the component, its webhook route and the
client. The example app, Convex and RevenueCat themselves, and denial of service
that needs a valid `REVENUECAT_WEBHOOK_AUTH` are not.
