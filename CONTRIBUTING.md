# Contributing

Bug fixes, features and documentation fixes are welcome. For anything large,
open an issue first.

```bash
npm install
npm run validate
npm run test:live
```

`validate` checks formatting, types, lint, tests and this repo's rules.
`test:live` runs the built package on a local Convex backend, which it downloads
the first time (about 54 MB). It needs no Convex account. `npm run check:pr`
checks your commits and the changelog, as CI does.

Report vulnerabilities privately, as [`SECURITY.md`](SECURITY.md) describes.
