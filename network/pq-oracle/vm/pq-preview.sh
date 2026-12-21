#!/usr/bin/env bash
# Nightcast PQ on Preview, on the VM: compile, keys, deploy, accept the key, bond, run the oracle and
# send test requests. Apart from everything else: its own folder (/root/nightcast-preview/pq: keys,
# the oracle's wallet, the record, logs), the Preview proof server (preview-proof, 127.0.0.1:6305),
# and the checkout /root/Nightcast-preview. The Preview paying wallet (/root/nightcast-preview/wallet.secret)
# pays for the deploy, the bond and the test requests; the oracle has a wallet of its own, which is
# also where fees are paid (accept-key's default payout).
#
#   bash pq-preview.sh compile            compile with keys into network/pq-oracle/check/out-pq and run
#                                         the in-memory check (a few minutes)
#   bash pq-preview.sh keys               oracle, operator and requester secrets in the folder (mode 600)
#   bash pq-preview.sh oracle-wallet      a new wallet for the oracle (its output to a file, never the screen)
#   bash pq-preview.sh fund [tNIGHT]      send the oracle's wallet tNIGHT from the Preview wallet (default 200)
#   bash pq-preview.sh offline            build every deploy transaction without sending: constructor,
#                                         block limits, circuits, the lock and the settings
#   bash pq-preview.sh deploy             deploy and lock (settings: MIN, MAX, FEE, COLLATERAL)
#   bash pq-preview.sh accept-key         the oracle makes its key active; fees to its own wallet
#                                         (before bond: the contract takes bond only for an active key)
#   bash pq-preview.sh bond [slots]       deposit bond from the Preview wallet (default 20 slots)
#   bash pq-preview.sh oracle-start       run the oracle in the background (restarts itself if it exits)
#   bash pq-preview.sh oracle-stop | oracle-log [lines]
#   bash pq-preview.sh request [purpose]  a test request from the Preview wallet; waits for the answer
#   bash pq-preview.sh status
# The request service (the Nightcast MCP server LunaSpin's site asks), serving this contract on
# 127.0.0.1:6351 (MCP_PORT) with a wallet of its own:
#   bash pq-preview.sh mcp-wallet         a new wallet for it (its output to a file, never the screen)
#   bash pq-preview.sh fund-mcp [tNIGHT]  send its wallet tNIGHT from the Preview wallet (default 100)
#   bash pq-preview.sh mcp-start          run it in the background (restarts itself if it exits)
#   bash pq-preview.sh mcp-stop | mcp-log [lines]
#   bash pq-preview.sh mcp-test [purpose] a request through it, as LunaSpin asks, timed to the answer
set -euo pipefail

REPO=/root/Nightcast-preview
HOME_DIR=/root/nightcast-preview
DATA=$HOME_DIR/pq
OPW=$HOME_DIR/wallet.secret
ORW=$DATA/oracle-wallet.secret
PORT=6305
WALLET_LOCK=$HOME_DIR/threshold/.wallet.lock
export NIGHTCAST_PQ_RECORD=$DATA/preview.json
LOG=$DATA/oracle.log
PIDFILE=$DATA/oracle.pid
MCW=$DATA/mcp-wallet.secret
MCP_PORT=${MCP_PORT:-6351}
MCP_LOG=$DATA/mcp.log
MCP_PID=$DATA/mcp.pid
say() { echo "== $*"; }
OWN_NODE_ENV=$HOME_DIR/own-node.env
if [ -f "$OWN_NODE_ENV" ]; then set -a; . "$OWN_NODE_ENV"; set +a; fi
cd "$REPO"
mkdir -p "$DATA" && chmod 700 "$DATA"
proof_up() { curl -sf "http://127.0.0.1:$PORT/health" >/dev/null || { echo "the Preview proof server on $PORT isn't answering: docker start preview-proof, wait a minute, and try again" >&2; exit 1; }; }
built() { [ -f network/pq-oracle/check/out-pq/contract/index.js ] || { echo "not compiled yet: bash $0 compile" >&2; exit 1; }; }
deployed() { [ -f "$NIGHTCAST_PQ_RECORD" ] || { echo "not deployed yet: bash $0 deploy" >&2; exit 1; }; }
with_lock() { exec 9>"$WALLET_LOCK"; flock -w 600 9 || { echo "another command is using the Preview wallet" >&2; exit 1; }; }
pq() { node network/pq-oracle/ops/pq.mjs "$@" --network preview --proof-server-port "$PORT"; }
address_of() { node -e 'import("@nightcast/deploy").then(d=>process.stdout.write(d.walletAddressOf("preview",JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).seed)))' "$1"; }

case "${1:-}" in
  compile)
    [ -f "$NIGHTCAST_PQ_RECORD" ] && { echo "deployed already: its compiled contract stays as it is" >&2; exit 1; }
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
    [ -f "$ORW" ] || { echo "no oracle wallet yet: bash $0 oracle-wallet" >&2; exit 1; }
    proof_up; with_lock
    ./nightcast wallet send --network preview --wallet "$OPW" --to "$(address_of "$ORW")" --amount "${2:-200}" --proof-server-port "$PORT" --confirm
    ;;
  offline)
    built
    node network/pq-oracle/ops/deploy.mjs offline --keys "$DATA" --min "${MIN:-60}" --max "${MAX:-86400}" --fee "${FEE:-0.1}" --collateral "${COLLATERAL:-1}"
    ;;
  deploy)
    built; proof_up; with_lock
    [ -f "$NIGHTCAST_PQ_RECORD" ] && { echo "deployed already ($NIGHTCAST_PQ_RECORD)" >&2; exit 1; }
    node network/pq-oracle/ops/deploy.mjs deploy --network preview --wallet "$OPW" --keys "$DATA" --proof-server-port "$PORT" \
      --min "${MIN:-60}" --max "${MAX:-86400}" --fee "${FEE:-0.1}" --collateral "${COLLATERAL:-1}"
    ;;
  accept-key)
    deployed; proof_up
    pq accept-key --wallet "$ORW" --keys "$DATA"
    ;;
  bond)
    deployed; proof_up; with_lock
    pq bond --wallet "$OPW" --slots "${2:-20}"
    ;;
  oracle-start)
    deployed; proof_up
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then echo "the oracle is running already (pid $(cat "$PIDFILE"))" >&2; exit 1; fi
    nohup bash -c 'while :; do node network/pq-oracle/ops/oracle.mjs --network preview --proof-server-port "$1" --wallet "$2" --keys "$3" --status-file "$3/oracle-status.json" ${BOND_TARGET:+--bond-target "$BOND_TARGET"}; echo "== exited ($?); starting again in 15 s"; sleep 15; done' pq-oracle-loop "$PORT" "$ORW" "$DATA" >> "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    say "the oracle is starting (pid $!): bash $0 oracle-log"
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
    deployed; proof_up; with_lock
    pq request --wallet "$OPW" --keys "$DATA" --purpose "${2:-nightcast-pq preview test}"
    ;;
  status)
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
    [ -f "$MCW" ] || { echo "no wallet for the request service yet: bash $0 mcp-wallet" >&2; exit 1; }
    proof_up; with_lock
    ./nightcast wallet send --network preview --wallet "$OPW" --to "$(address_of "$MCW")" --amount "${2:-100}" --proof-server-port "$PORT" --confirm
    ;;
  mcp-start)
    deployed; built; proof_up
    [ -f "$MCW" ] || { echo "no wallet for the request service yet: bash $0 mcp-wallet" >&2; exit 1; }
    [ -f deploy/dist/mcp/pq-backend.js ] || { echo "the deploy package is not built with PQ support: npm run build -w @nightcast/deploy" >&2; exit 1; }
    if [ -f "$MCP_PID" ] && kill -0 "$(cat "$MCP_PID")" 2>/dev/null; then echo "the request service is running already (pid $(cat "$MCP_PID"))" >&2; exit 1; fi
    if ss -ltn | grep -q "127.0.0.1:$MCP_PORT "; then echo "something else is listening on 127.0.0.1:$MCP_PORT" >&2; exit 1; fi
    nohup bash -c 'while :; do ./nightcast mcp --network preview --http "127.0.0.1:$1" --wallet "$2" --requester "$3/requester.secret" --pq-record "$4" --pq-build network/pq-oracle/check/out-pq --per-hour 200 --per-day 500 --proof-server-port "$5"; echo "== exited ($?); starting again in 15 s"; sleep 15; done' pq-mcp-loop "$MCP_PORT" "$MCW" "$DATA" "$NIGHTCAST_PQ_RECORD" "$PORT" >> "$MCP_LOG" 2>&1 &
    echo $! > "$MCP_PID"
    say "the request service is starting on 127.0.0.1:$MCP_PORT (pid $!): bash $0 mcp-log"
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
    sed -n '2,30p' "$0"; exit 2 ;;
esac
