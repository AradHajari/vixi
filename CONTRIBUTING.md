# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach.

## Development

You need Node 22 or newer, pnpm (`corepack enable`), Python 3.12 or newer and Docker.

```sh
pnpm install
pnpm --filter "./services/*" typecheck
pnpm --filter "./services/*" test
```

Keep pull requests small, add a test for a changed behavior, and never commit secrets or personal data.

## Sign your commits (DCO)

Every commit needs a `Signed-off-by` line (`git commit -s`). It certifies the
[Developer Certificate of Origin 1.1](https://developercertificate.org/): you wrote the change or may submit it under the
license of the files it touches.

Vixi is also offered as a hosted service. A larger contribution may need a contributor license agreement (CLA). If so,
a maintainer will say so on the pull request before it is merged.

## Licenses

Your contribution is licensed like the folder it is in. The table is in the [README](README.md#license).
