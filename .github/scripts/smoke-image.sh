#!/usr/bin/env bash
set -euo pipefail

image=${1:?candidate image required}
version=${2:?build version required}
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
scratch=$(mktemp -d)
container=""
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT

export IREAD_SETUP_TOKEN
IREAD_SETUP_TOKEN=$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')
container=$(docker run --pull=never --detach --publish 127.0.0.1::8080 \
  --tmpfs /data/db:uid=10001,gid=10001,mode=0700 \
  --tmpfs /data/books:uid=10001,gid=10001,mode=0700 \
  --tmpfs /data/cache:uid=10001,gid=10001,mode=0700 \
  -e IREAD_ENV=production -e IREAD_SETUP_TOKEN -e IREAD_PUBLIC_ORIGIN=https://iread.invalid \
  "$image")
unset IREAD_SETUP_TOKEN
address=$(docker port "$container" 8080/tcp)

for attempt in {1..45}; do
  status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
  if [[ "$status" == healthy ]]; then break; fi
  if [[ "$status" == unhealthy ]]; then
    echo 'Candidate image failed its Docker health check.' >&2
    exit 1
  fi
  sleep 1
done
[[ "$status" == healthy ]]
curl --fail --silent --show-error --max-time 5 "http://$address/healthz" >/dev/null
curl --fail --silent --show-error --max-time 5 "http://$address/api/v1/health" |
  python3 -c 'import json, sys; assert json.load(sys.stdin)["data"] == {"status": "ok", "version": sys.argv[1]}' "$version"
curl --fail --silent --show-error --max-time 5 -o "$scratch/foliate-js.txt" "http://$address/licenses/foliate-js.txt"
cmp "$root/web/src/vendor/foliate-js/LICENSE" "$scratch/foliate-js.txt"
[[ $(docker inspect --format '{{.Config.User}}' "$container") == '10001:10001' ]]
echo "Candidate $image passed version, Docker health, runtime user, and served Foliate license checks."
