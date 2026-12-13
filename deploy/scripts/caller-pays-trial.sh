#!/usr/bin/env bash
# One real caller-pays request, end to end (docs/CALLER-PAYS.md):
#   1. a caller-pays MCP server starts on a spare local port, with a fresh requester secret and no wallet;
#   2. nightcast_request_random prepares a request for the given wallet's refund address;
#   3. ./nightcast pay checks it against deployments/<network>.json, then pays and sends it from the wallet;
#   4. the request is read back from the chain until it shows up.
# It spends the deployment's request fee (0.1 tNIGHT on Preprod) and a little DUST from the wallet.
# Use a wallet no running service uses (the oracle's or a server's would spend the same coins).
#
# usage: deploy/scripts/caller-pays-trial.sh --wallet <file> --address <its mn_addr_...> --proof-server-port <port>
#                                            [--network preprod] [--port 6359]
set -euo pipefail
cd "$(dirname "$0")/../.."

network=preprod wallet='' address='' proof='' port=6359
while [ $# -gt 0 ]; do
  case "$1" in
    --network) network=$2; shift 2 ;;
    --wallet) wallet=$2; shift 2 ;;
    --address) address=$2; shift 2 ;;
    --proof-server-port) proof=$2; shift 2 ;;
    --port) port=$2; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
if [ -z "$wallet" ] || [ -z "$address" ] || [ -z "$proof" ]; then
  sed -n '10,11p' "$0" | sed 's/^# //' >&2
  exit 2
fi

work=$(mktemp -d)
server=''
cleanup() {
  [ -n "$server" ] && kill "$server" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT

./nightcast keygen requester --out "$work/requester.secret" > /dev/null
echo "Starting a caller-pays server on 127.0.0.1:$port (log: $work/server.log)..."
./nightcast mcp --network "$network" --http "127.0.0.1:$port" --requester "$work/requester.secret" \
  --proof-server-port "$proof" > "$work/server.log" 2>&1 &
server=$!
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:$port/health" 2> /dev/null | grep -q '"payment":"caller"'; then break; fi
  if ! kill -0 "$server" 2> /dev/null; then echo "The server stopped:" >&2; tail -20 "$work/server.log" >&2; exit 1; fi
  sleep 2
done
curl -fsS "http://127.0.0.1:$port/health" | grep -q '"payment":"caller"' || { echo "The server didn't come up in 2 minutes." >&2; tail -20 "$work/server.log" >&2; exit 1; }

purpose="caller-pays-trial-$(date -u +%m%d%H%M)"
echo "Preparing a request (purpose $purpose); proving can take a minute or two..."
body=$(node -e 'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nightcast_request_random", arguments: { purpose: process.argv[1], refund_address: process.argv[2] } } }))' "$purpose" "$address")
curl -fsS -m 900 -H 'content-type: application/json' -d "$body" "http://127.0.0.1:$port/mcp" > "$work/answer.json"
node -e '
  const fs = require("fs");
  const r = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).result;
  const text = r.content[0].text;
  if (r.isError) { console.error("The server refused: " + text); process.exit(1); }
  const field = (n) => (new RegExp(n + ": ([^\\n]+)").exec(text) || [])[1];
  const lines = text.trim().split("\n");
  fs.writeFileSync(process.argv[2] + "/tx.hex", lines[lines.length - 1]);
  fs.writeFileSync(process.argv[2] + "/fields", [field("request id"), field("seed"), field("ledger era")].join(" "));
  console.log(lines.filter((l) => !/^[0-9a-f]{200,}$/.test(l)).slice(0, 8).join("\n"));
' "$work/answer.json" "$work"
read -r id seed era < "$work/fields"

echo
echo "Checking it and paying from $wallet..."
./nightcast pay --network "$network" --wallet "$wallet" --era "$era" --seed "$seed" --refund-to "$address" --tx "@$work/tx.hex" --confirm

echo
echo "Waiting for request $id on chain..."
for _ in $(seq 1 20); do
  if out=$(./nightcast status --network "$network" --id "$id" 2>&1) && ! grep -q ': not found' <<< "$out"; then
    echo "$out"
    echo
    echo "Done: request $id was paid by the caller's wallet and is on chain."
    exit 0
  fi
  sleep 30
done
echo "Request $id hasn't shown up after 10 minutes. Look up the transaction above before trying again." >&2
exit 1
