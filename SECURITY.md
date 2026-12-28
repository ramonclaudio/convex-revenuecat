# Security

Security fixes ship for the latest minor release only, currently 0.4.x.

## Report a vulnerability

Please don't open a public issue. Use
[GitHub's private reporting](https://github.com/ramonclaudio/convex-revenuecat/security/advisories/new)
or email `security@ramonclaudio.com`.

Say which version is affected, what an attacker could do and how to reproduce
it. Leave out real keys, `REVENUECAT_WEBHOOK_AUTH` values and customer IDs, and
only test on deployments you control.

I confirm receipt within 3 business days and tell you within 7 whether I can
reproduce it. Critical and high-severity issues get a release as soon as a fix
is ready. Details are published in a GitHub advisory with a CVE once the fix
ships, or after 90 days. You're credited unless you'd rather not be.

## Scope

In scope is the published package: the component, its webhook route and the
client. The example app, Convex and RevenueCat themselves, and denial of service
that needs a valid `REVENUECAT_WEBHOOK_AUTH` are not.
