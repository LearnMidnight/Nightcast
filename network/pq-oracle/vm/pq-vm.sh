#!/usr/bin/env bash
# Nightcast PQ on the VM, on Preview or Preprod: compile, keys, deploy, accept the key, bond, run the
# oracle, run the request service (the Nightcast MCP server LunaSpin's site asks) and send test requests.
# Run it through pq-preview.sh or pq-preprod.sh, which say which network.
#
# Each network has its own folder for keys, wallets, the record and logs:
#   preview  /root/nightcast-preview/pq; the Preview paying wallet /root/nightcast-preview/wallet.secret
#   preprod  /root/nightcast-secrets/pq-preprod (inside the backups' folder); the paying wallet is the
#            retired Starfall v2 oracle wallet, /root/nightcast-secrets/v2-oracle-wallet.secret (PQ_PAYER)
# Both use the checkout /root/Nightcast-preview (PQ_REPO), its compiled contract (the same build on both
# networks) and the proof server on 127.0.0.1:6305 (PQ_PROOF_PORT). On Preprod the node and indexer are our
# own (node-env copies their addresses from the Nightcast MCP service's settings, without showing them).
# The paying wallet pays for the deploy, the bond and test requests; the oracle and the request service
# each have a wallet of their own, and the oracle's is where fees are paid (accept-key's default payout).
#
#   bash pq-<net>.sh node-env           (Preprod) our own node and indexer, from nightcast-mcp's settings
#   bash pq-<net>.sh compile            compile with keys into network/pq-oracle/check/out-pq and run the
#                                       in-memory check (once: every deployment uses that build)
#   bash pq-<net>.sh keys               oracle, operator and requester secrets in the folder (mode 600)
#   bash pq-<net>.sh oracle-wallet      a new wallet for the oracle (its output to a file, never the screen)
#   bash pq-<net>.sh fund [tNIGHT]      send the oracle's wallet tNIGHT from the paying wallet (default 200)
#   bash pq-<net>.sh offline            build every deploy transaction without sending
#   bash pq-<net>.sh deploy             deploy and lock (settings: MIN, MAX, FEE, COLLATERAL)
#   bash pq-<net>.sh accept-key         the oracle makes its key active; fees to its own wallet
#                                       (before bond: the contract takes bond only for an active key)
#   bash pq-<net>.sh bond [slots]       deposit bond from the paying wallet (default 20 slots)
#   bash pq-<net>.sh oracle-start       run the oracle in the background (restarts itself if it exits)
#   bash pq-<net>.sh oracle-stop | oracle-log [lines]
#   bash pq-<net>.sh request [purpose]  a test request from the paying wallet; waits for the answer
#   bash pq-<net>.sh status
# The request service, on 127.0.0.1:6351 (Preview) or 6352 (Preprod) (MCP_PORT), with a wallet of its own:
#   bash pq-<net>.sh mcp-wallet         a new wallet for it (its output to a file, never the screen)
#   bash pq-<net>.sh fund-mcp [tNIGHT]  send its wallet tNIGHT from the paying wallet (default 100)
#   bash pq-<net>.sh mcp-start          run it in the background (restarts itself if it exits)
#   bash pq-<net>.sh mcp-stop | mcp-log [lines]
#   bash pq-<net>.sh mcp-test [purpose] a request through it, as LunaSpin asks, timed to the answer
set -euo pipefail

NET=${PQ_NET:?run this through pq-preview.sh or pq-preprod.sh}
export NET   # the background loops (oracle-start, mcp-start) read it too
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ME=${PQ_ME:-$0}
REPO=${PQ_REPO:-/root/Nightcast-preview}
PORT=${PQ_PROOF_PORT:-6305}
case "$NET" in
  preview)
    HOME_DIR=/root/nightcast-preview
    DATA=$HOME_DIR/pq
    OPW=${PQ_PAYER:-$HOME_DIR/wallet.secret}
    WALLET_LOCK=$HOME_DIR/threshold/.wallet.lock
    OWN_NODE_ENV=$HOME_DIR/own-node.env
    MCP_PORT=${MCP_PORT:-6351}
    ;;
  preprod)
    DATA=${PQ_DATA:-/root/nightcast-secrets/pq-preprod}
    OPW=${PQ_PAYER:-/root/nightcast-secrets/v2-oracle-wallet.secret}
    WALLET_LOCK=$DATA/.wallet.lock
    OWN_NODE_ENV=$DATA/own-node.env
    MCP_PORT=${MCP_PORT:-6352}
    ;;
  *) echo "unknown network $NET" >&2; exit 2 ;;
esac
ORW=$DATA/oracle-wallet.secret
export NIGHTCAST_PQ_RECORD=$DATA/$NET.json
LOG=$DATA/oracle.log
PIDFILE=$DATA/oracle.pid
MCW=$DATA/mcp-wallet.secret
MCP_LOG=$DATA/mcp.log
MCP_PID=$DATA/mcp.pid
say() { echo "== $*"; }
mkdir -p "$DATA" && chmod 700 "$DATA"
if [ -f "$OWN_NODE_ENV" ]; then set -a; . "$OWN_NODE_ENV"; set +a; fi
cd "$REPO"
proof_up() { curl -sf "http://127.0.0.1:$PORT/health" >/dev/null || { echo "the proof server on $PORT isn't answering: docker start preview-proof, wait a minute, and try again" >&2; exit 1; }; }
built() { [ -f network/pq-oracle/check/out-pq/contract/index.js ] || { echo "not compiled yet: bash $ME compile" >&2; exit 1; }; }
deployed() { [ -f "$NIGHTCAST_PQ_RECORD" ] || { echo "not deployed yet: bash $ME deploy" >&2; exit 1; }; }
own_node() { [ "$NET" != preprod ] || [ -n "${NIGHTCAST_INDEXER_URL:-}" ] || { echo "no node and indexer of our own set for Preprod: bash $ME node-env" >&2; exit 1; }; }
with_lock() { exec 9>"$WALLET_LOCK"; flock -w 600 9 || { echo "another command is using the paying wallet" >&2; exit 1; }; }
pq() { node network/pq-oracle/ops/pq.mjs "$@" --network "$NET" --proof-server-port "$PORT"; }
address_of() { node -e 'import("@nightcast/deploy").then(d=>process.stdout.write(d.walletAddressOf(process.argv[2],JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).seed)))' "$1" "$NET"; }

case "${1:-}" in
  node-env)
    [ "$NET" = preprod ] || { echo "only Preprod needs this" >&2; exit 2; }
    src=${PQ_NODE_SRC:-/etc/systemd/system/nightcast-mcp.service.d/own-node.conf}
    [ -f "$src" ] || { echo "$src is missing" >&2; exit 1; }
    grep -E '^Environment="?NIGHTCAST_(INDEXER|NODE)_(URL|WS)=' "$src" | sed -E 's/^Environment=//; s/^"//; s/"$//' > "$OWN_NODE_ENV.tmp"
    [ "$(grep -c . "$OWN_NODE_ENV.tmp")" = 4 ] || { rm -f "$OWN_NODE_ENV.tmp"; echo "expected 4 settings in $src" >&2; exit 1; }
    chmod 600 "$OWN_NODE_ENV.tmp" && mv "$OWN_NODE_ENV.tmp" "$OWN_NODE_ENV"
    say "4 settings copied to $OWN_NODE_ENV: $(sed 's/=.*//' "$OWN_NODE_ENV" | tr '\n' ' ')"
    ;;
  compile)
    [ -f network/pq-oracle/check/out-pq/contract/index.js ] && { echo "compiled already: every deployment uses that build, so it stays as it is" >&2; exit 1; }
    bash network/pq-oracle/check/run.sh
    ;;
  keys)
    built
    node network/pq-oracle/ops/keys.mjs init --dir "$DATA"
    ;;
  oracle-wallet)
    [ -f "$ORW" ] && { echo "$ORW exists already" >&2; exit 1; }
    ./nightcast wallet new --out "$ORW" > "$DATA/oracle-wallet-new.log" 2>&1
    chmod 600 "$ORW" "$DATA/oracle-wallet-new.log"
    say "the oracle's wallet: $(address_of "$ORW")"
    ;;
  fund)
    own_node
    [ -f "$ORW" ] || { echo "no oracle wallet yet: bash $ME oracle-wallet" >&2; exit 1; }
    proof_up; with_lock
    ./nightcast wallet send --network "$NET" --wallet "$OPW" --to "$(address_of "$ORW")" --amount "${2:-200}" --proof-server-port "$PORT" --confirm
    ;;
  offline)
    built
    node network/pq-oracle/ops/deploy.mjs offline --keys "$DATA" --min "${MIN:-60}" --max "${MAX:-86400}" --fee "${FEE:-0.1}" --collateral "${COLLATERAL:-1}"
    ;;
  deploy)
    own_node
    built; proof_up; with_lock
    [ -f "$NIGHTCAST_PQ_RECORD" ] && { echo "deployed already ($NIGHTCAST_PQ_RECORD)" >&2; exit 1; }
    node network/pq-oracle/ops/deploy.mjs deploy --network "$NET" --wallet "$OPW" --keys "$DATA" --proof-server-port "$PORT" \
      --min "${MIN:-60}" --max "${MAX:-86400}" --fee "${FEE:-0.1}" --collateral "${COLLATERAL:-1}"
    ;;
  accept-key)
    own_node
    deployed; proof_up
    pq accept-key --wallet "$ORW" --keys "$DATA"
    ;;
  bond)
    own_node
    deployed; proof_up; with_lock
    pq bond --wallet "$OPW" --slots "${2:-20}"
    ;;
  oracle-start)
    own_node
    deployed; proof_up
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then echo "the oracle is running already (pid $(cat "$PIDFILE"))" >&2; exit 1; fi
    nohup bash -c 'while :; do node network/pq-oracle/ops/oracle.mjs --network "$NET" --proof-server-port "$1" --wallet "$2" --keys "$3" --status-file "$3/oracle-status.json" ${BOND_TARGET:+--bond-target "$BOND_TARGET"}; echo "== exited ($?); starting again in 15 s"; sleep 15; done' pq-oracle-loop "$PORT" "$ORW" "$DATA" >> "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    say "the oracle is starting (pid $!): bash $ME oracle-log"
    ;;
  oracle-stop)
    [ -f "$PIDFILE" ] || { echo "not running (no pid file)" >&2; exit 0; }
    p=$(cat "$PIDFILE")
    pkill -TERM -P "$p" 2>/dev/null || true
    kill "$p" 2>/dev/null || true
    rm -f "$PIDFILE"
    say "stopped"
    ;;
  oracle-log)
    tail -n "${2:-30}" "$LOG"
    ;;
  request)
    own_node
    deployed; proof_up; with_lock
    pq request --wallet "$OPW" --keys "$DATA" --purpose "${2:-nightcast-pq $NET test}"
    ;;
  status)
    own_node
    deployed
    pq status --wallet "$OPW"
    ;;
  mcp-wallet)
    [ -f "$MCW" ] && { echo "$MCW exists already" >&2; exit 1; }
    ./nightcast wallet new --out "$MCW" > "$DATA/mcp-wallet-new.log" 2>&1
    chmod 600 "$MCW" "$DATA/mcp-wallet-new.log"
    say "the request service's wallet: $(address_of "$MCW")"
    ;;
  fund-mcp)
    own_node
    [ -f "$MCW" ] || { echo "no wallet for the request service yet: bash $ME mcp-wallet" >&2; exit 1; }
    proof_up; with_lock
    ./nightcast wallet send --network "$NET" --wallet "$OPW" --to "$(address_of "$MCW")" --amount "${2:-100}" --proof-server-port "$PORT" --confirm
    ;;
  mcp-start)
    own_node
    deployed; built; proof_up
    [ -f "$MCW" ] || { echo "no wallet for the request service yet: bash $ME mcp-wallet" >&2; exit 1; }
    [ -f deploy/dist/mcp/pq-backend.js ] || { echo "the deploy package is not built with PQ support: npm run build -w @nightcast/deploy" >&2; exit 1; }
    if [ -f "$MCP_PID" ] && kill -0 "$(cat "$MCP_PID")" 2>/dev/null; then echo "the request service is running already (pid $(cat "$MCP_PID"))" >&2; exit 1; fi
    if ss -ltn | grep -q "127.0.0.1:$MCP_PORT "; then echo "something else is listening on 127.0.0.1:$MCP_PORT" >&2; exit 1; fi
    nohup bash -c 'while :; do ./nightcast mcp --network "$NET" --http "127.0.0.1:$1" --wallet "$2" --requester "$3/requester.secret" --pq-record "$4" --pq-build network/pq-oracle/check/out-pq --per-hour 200 --per-day 500 --proof-server-port "$5"; echo "== exited ($?); starting again in 15 s"; sleep 15; done' pq-mcp-loop "$MCP_PORT" "$MCW" "$DATA" "$NIGHTCAST_PQ_RECORD" "$PORT" >> "$MCP_LOG" 2>&1 &
    echo $! > "$MCP_PID"
    say "the request service is starting on 127.0.0.1:$MCP_PORT (pid $!): bash $ME mcp-log"
    ;;
  mcp-stop)
    [ -f "$MCP_PID" ] || { echo "not running (no pid file)" >&2; exit 0; }
    p=$(cat "$MCP_PID")
    pkill -TERM -P "$p" 2>/dev/null || true
    kill "$p" 2>/dev/null || true
    rm -f "$MCP_PID"
    say "stopped"
    ;;
  mcp-log)
    tail -n "${2:-30}" "$MCP_LOG"
    ;;
  mcp-test)
    node network/pq-oracle/vm/mcp-test.mjs --port "$MCP_PORT" ${2:+--purpose "$2"}
    ;;
  *)
    sed -n '2,36p' "$SELF"; exit 2 ;;
esac
