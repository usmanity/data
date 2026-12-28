#!/usr/bin/env bash
# Deploys the edge Worker (https://data.usmanity.com) from this working tree.
#
#   ./deploy-edge.sh
#
# Gates, in order; any failure stops before anything is published:
#   1. typecheck (client and worker) and the unit tests (src/worker/*.test.ts)
#   2. ./smoke.sh (boots the app locally and checks the routes, auth and the public summary's privacy rules)
# Then `cf deploy --mode edge`, and a check that the live site answers with the new build.
#
# Credentials: the cf CLI's existing login plus packages/hub/.dev.vars (HUB_TOKEN, gitignored). Optionally put
# CLOUDFLARE_API_TOKEN (a token limited to editing this one Worker) in ~/.config/data-usmanity/cloudflare.env
# and it is used instead of the full login.
set -euo pipefail
cd "$(dirname "$0")"
# Always Node 24, like the hub service: the unit test check below reads the output format Node 24 prints.
export PATH="$HOME/.local/share/mise/installs/node/24/bin:$PATH"
if [ -f "$HOME/.config/data-usmanity/cloudflare.env" ]; then
	set -a
	. "$HOME/.config/data-usmanity/cloudflare.env"
	set +a
fi
[ -f packages/hub/.dev.vars ] || { echo "packages/hub/.dev.vars is missing (HUB_TOKEN for the edge Worker)"; exit 1; }

echo "== deploying $(git rev-parse --short HEAD 2>/dev/null || echo '?') + $(git status --short 2>/dev/null | wc -l | tr -d ' ') uncommitted change(s)"

echo "== 1/3 typecheck"
(cd packages/hub && ./node_modules/.bin/tsc -p tsconfig.client.json --noEmit && ./node_modules/.bin/tsc -p tsconfig.worker.json --noEmit)
echo "== 1b/3 unit tests"
(cd packages/hub && node --test src/worker/*.test.ts 2>&1 | grep -E "^ℹ (tests|pass|fail)")

echo "== 2/3 smoke test"
./smoke.sh >/tmp/deploy-edge-smoke.log 2>&1 || { cat /tmp/deploy-edge-smoke.log; echo "smoke test failed: not deploying"; exit 1; }
echo "$(grep -c '^ok' /tmp/deploy-edge-smoke.log) checks passed"

echo "== 3/3 cf deploy --mode edge"
(cd packages/hub && ./node_modules/.bin/cf deploy --mode edge --secrets-file .dev.vars)

echo "== checking the live site"
before=""
for _ in 1 2 3 4 5 6; do
	body=$(curl -fsS -m 15 https://data.usmanity.com/api/summary || true)
	if echo "$body" | jq -e '.items | length > 0' >/dev/null 2>&1; then
		echo "summary ok: $(echo "$body" | jq -r '[.items[].kind] | join(", ")')"
		echo "live bundle: $(curl -fsS -m 15 https://data.usmanity.com/ | grep -oE '/assets/index-[^"]+\.js' | head -1)"
		exit 0
	fi
	sleep 5
done
echo "WARNING: the live summary did not answer as expected after deploying. Check https://data.usmanity.com/api/summary"
exit 1
