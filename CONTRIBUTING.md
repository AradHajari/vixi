# Contributing

Bug reports and pull requests are welcome. For a larger change, open an issue first so we can agree on the approach.

## Development

You need Node 22 or newer, pnpm (`corepack enable`), Python 3.12 or newer and Docker.

```sh
pnpm install
pnpm --filter "./services/*" typecheck
pnpm --filter "./services/*" test
```

The Python packages (`python/hermes_cloud`, `python/hermes_files`, `python/hermes_node`) each run with
`pip install -e ".[test]" && pytest`.

To run your own build of the server, build the images from the repository root under one local name and tag, then install
with `--no-pull` so the installer uses them instead of the published ones:

```sh
R=vixi-local T=dev
docker build -f services/control/Dockerfile -t $R/vixi-control:$T .
docker build -f services/edge/Dockerfile -t $R/vixi-edge:$T .
docker build -f deploy/web/Dockerfile -t $R/vixi-web:$T .
docker build -f images/hermes-user/Dockerfile --build-context pkg=python/hermes_cloud -t $R/vixi-user:$T images/hermes-user
docker build -f images/hermes-files/Dockerfile -t $R/vixi-files:$T python/hermes_files
docker build -f images/hermes-browser/Dockerfile -t $R/vixi-browser:$T images/hermes-browser
docker build -f images/hermes-devtools/Dockerfile -t $R/vixi-devtools:$T images/hermes-devtools
VIXI_REGISTRY=$R deploy/install.sh --dir ~/vixi-dev --version $T --no-pull --non-interactive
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
