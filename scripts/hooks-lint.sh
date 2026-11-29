#!/bin/sh
# Hooks lint (eslint.config.mjs: rules of hooks plus the React Compiler's hook-order rules), the one lint that gates builds
# and ships. Seconds with its cache, about a minute cold for the whole repo. Paths are repo-root-relative;
# no paths = the whole repo. Called as `pnpm lint [paths]` / `pnpm -w lint [paths]`.
# Self-healing: a checkout that has not installed the root devDependencies yet (eslint and friends) installs them first,
# so no caller ever needs a manual `pnpm install`.
# Findings go to stderr (callers often send stdout to /dev/null, e.g. vite build >/dev/null).
# Exit codes: 0 clean, 1 rules-of-hooks errors (printed above), 2 the linter could not run (message says why).
cd "$(dirname "$0")/.." || exit 2
ready() {
  [ -f node_modules/eslint/bin/eslint.js ] && [ -f node_modules/eslint-plugin-react-hooks/package.json ] \
    && [ -f node_modules/@typescript-eslint/parser/package.json ]
}
if ! ready; then
  echo "hooks lint: linter not installed in this checkout, installing it (once)" >&2
  pnpm install --frozen-lockfile --prefer-offline >&2 && ready || {
    echo "hooks lint: COULD NOT INSTALL the linter (pnpm install failed above); this is not a hooks error" >&2; exit 2; }
fi
node --disable-warning=ESLintPoorConcurrencyWarning node_modules/eslint/bin/eslint.js \
  --quiet --cache --cache-location node_modules/.cache/eslint/ --concurrency auto "$@" >&2
rc=$?
[ $rc -le 1 ] && exit $rc
echo "hooks lint: the linter itself failed (eslint exit $rc, see above); this is not a hooks error" >&2
exit 2
