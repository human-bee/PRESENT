#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")/../.."
: "${OPENAI_API_KEY:?Set the provider key outside the repository}"
if [ "${PRESENT_LIVE_ROOMOS:-0}" != 1 ]; then echo "Live provider opt-in is required";exit 1;fi
root="$PWD/scripts/live-games"
export PRESENT_BENCH_WORKSPACE="$PWD"
test ! -e "$root/data" || { echo "Archive the previous run and use a clean trial directory.";exit 1; }
test ! -e "$root/bench/runs" || { echo "Keep previous recordings separate.";exit 1; }
node scripts/sync-assets.mjs
node_modules/.bin/vite build --mode benchmark
mkdir "$root/data"
touch "$root/empty.env"
node --import tsx "$root/host.mjs" room >"$root/host.log" 2>&1 &
host=$!
trap 'kill "$host" 2>/dev/null || true' EXIT
unset OPENAI_API_KEY
for i in {1..40};do kill -0 "$host"; if curl -fsS -o /dev/null http://127.0.0.1:4395/api/health 2>/dev/null;then break;fi;sleep .5;done
kill -0 "$host"
curl -fsS -o /dev/null http://127.0.0.1:4395/api/health
for edition in ocean trucks museum;do
  node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))' >"$root/data/$edition.txt"
  cp "$root/data/$edition.txt" "$root/data/current"
  node "$root/bench/driver.mjs" "$edition"
done
