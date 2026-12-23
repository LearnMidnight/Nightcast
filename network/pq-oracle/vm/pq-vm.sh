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
# As system services (start at boot, restart if they exit; the logs stay the same files):
#   bash pq-<net>.sh services-install   stop the background loops, then install, enable and start
#                                       nightcast-pq-oracle-<net> and nightcast-pq-mcp-<net> (as root)
#   bash pq-<net>.sh services-status    are they running, and does the request service answer
#   bash pq-<net>.sh services-remove    stop, disable and remove them (oracle-start and mcp-start then
#                                       run the background loops again)
# Once installed, oracle-start/stop and mcp-start/stop start and stop the services.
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
ORACLE_UNIT=nightcast-pq-oracle-$NET
MCP_UNIT=nightcast-pq-mcp-$NET
UNIT_DIR=${PQ_UNIT_DIR:-/etc/systemd/system}
PROOF_CONTAINER=${PQ_PROOF_CONTAINER:-preview-proof}
say() { echo "== $*"; }
has_unit() { [ -f "$UNIT_DIR/$1.service" ]; }
# stop one of the background loops by its pid file (the loop and the program it runs)
stop_loop() {
  [ -f "$1" ] || return 0
  local p; p=$(cat "$1")
  pkill -TERM -P "$p" 2>/dev/null || true
  kill "$p" 2>/dev/null || true
  rm -f "$1"
}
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
    deployed
    if has_unit "$ORACLE_UNIT"; then systemctl start "$ORACLE_UNIT"; say "started $ORACLE_UNIT: bash $ME oracle-log"; exit 0; fi
    proof_up
    if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then echo "the oracle is running already (pid $(cat "$PIDFILE"))" >&2; exit 1; fi
    nohup bash -c 'while :; do node network/pq-oracle/ops/oracle.mjs --network "$NET" --proof-server-port "$1" --wallet "$2" --keys "$3" --status-file "$3/oracle-status.json" ${BOND_TARGET:+--bond-target "$BOND_TARGET"}; echo "== exited ($?); starting again in 15 s"; sleep 15; done' pq-oracle-loop "$PORT" "$ORW" "$DATA" >> "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    say "the oracle is starting (pid $!): bash $ME oracle-log"
    ;;
  oracle-stop)
    if has_unit "$ORACLE_UNIT"; then systemctl stop "$ORACLE_UNIT"; say "stopped $ORACLE_UNIT (it starts again at boot; services-remove to stop that)"; exit 0; fi
    [ -f "$PIDFILE" ] || { echo "not running (no pid file)" >&2; exit 0; }
    stop_loop "$PIDFILE"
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
    if has_unit "$MCP_UNIT"; then systemctl start "$MCP_UNIT"; say "started $MCP_UNIT: bash $ME mcp-log"; exit 0; fi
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
    if has_unit "$MCP_UNIT"; then systemctl stop "$MCP_UNIT"; say "stopped $MCP_UNIT (it starts again at boot; services-remove to stop that)"; exit 0; fi
    [ -f "$MCP_PID" ] || { echo "not running (no pid file)" >&2; exit 0; }
    stop_loop "$MCP_PID"
    say "stopped"
    ;;
  mcp-log)
    tail -n "${2:-30}" "$MCP_LOG"
    ;;
  wait-proof)
    # the services run this before starting: the proof server can take a few minutes after a reboot
    for _ in $(seq 1 60); do curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && exit 0; sleep 5; done
    echo "the proof server on $PORT didn't answer within 5 minutes" >&2; exit 1
    ;;
  services-install)
    [ "$(id -u)" = 0 ] || { echo "run this as root" >&2; exit 1; }
    own_node
    deployed; built
    [ -f "$ORW" ] || { echo "no oracle wallet yet: bash $ME oracle-wallet" >&2; exit 1; }
    [ -f "$MCW" ] || { echo "no wallet for the request service yet: bash $ME mcp-wallet" >&2; exit 1; }
    [ -f deploy/dist/mcp/pq-backend.js ] || { echo "the deploy package is not built with PQ support: npm run build -w @nightcast/deploy" >&2; exit 1; }
    NODE=$(command -v node) || { echo "node isn't on the PATH" >&2; exit 1; }
    ENVFILE=""; [ -f "$OWN_NODE_ENV" ] && ENVFILE="EnvironmentFile=$OWN_NODE_ENV"
    unit() { # name, description, the program and its arguments, log file
      cat > "$UNIT_DIR/$1.service.tmp" <<UNIT
[Unit]
Description=$2
Wants=network-online.target docker.service
After=network-online.target docker.service
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=$REPO
Environment=PQ_NET=$NET NET=$NET HOME=/root
Environment=NIGHTCAST_PQ_RECORD=$NIGHTCAST_PQ_RECORD
Environment=PATH=$(dirname "$NODE"):/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
$ENVFILE
ExecStartPre=/bin/bash $SELF wait-proof
ExecStart=$3
Restart=always
RestartSec=15
UMask=0077
StandardOutput=append:$4
StandardError=append:$4

[Install]
WantedBy=multi-user.target
UNIT
      mv "$UNIT_DIR/$1.service.tmp" "$UNIT_DIR/$1.service"
    }
    unit "$ORACLE_UNIT" "Nightcast PQ oracle ($NET)" \
      "$NODE network/pq-oracle/ops/oracle.mjs --network $NET --proof-server-port $PORT --wallet $ORW --keys $DATA --status-file $DATA/oracle-status.json${BOND_TARGET:+ --bond-target $BOND_TARGET}" "$LOG"
    unit "$MCP_UNIT" "Nightcast PQ request service ($NET, 127.0.0.1:$MCP_PORT)" \
      "$REPO/nightcast mcp --network $NET --http 127.0.0.1:$MCP_PORT --wallet $MCW --requester $DATA/requester.secret --pq-record $NIGHTCAST_PQ_RECORD --pq-build network/pq-oracle/check/out-pq --per-hour 200 --per-day 500 --proof-server-port $PORT" "$MCP_LOG"
    say "wrote $UNIT_DIR/$ORACLE_UNIT.service and $UNIT_DIR/$MCP_UNIT.service"
    # the background loops stop first, so two copies never run at once
    stop_loop "$PIDFILE"; stop_loop "$MCP_PID"
    sleep 2
    if pgrep -f 'pq-[o]racle-loop|pq-[m]cp-loop' >/dev/null; then
      echo "a background loop is still running (pids: $(pgrep -f 'pq-[o]racle-loop|pq-[m]cp-loop' | tr '\n' ' ')); stop it, then run this again" >&2; exit 1
    fi
    for _ in $(seq 1 10); do ss -ltn | grep -q "127.0.0.1:$MCP_PORT " || break; sleep 1; done
    if ss -ltn | grep -q "127.0.0.1:$MCP_PORT "; then echo "something is still listening on 127.0.0.1:$MCP_PORT" >&2; exit 1; fi
    say "the background loops are stopped"
    # the proof server comes back after a reboot too
    if docker inspect "$PROOF_CONTAINER" >/dev/null 2>&1 && [ "$(docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$PROOF_CONTAINER")" = no ]; then
      docker update --restart unless-stopped "$PROOF_CONTAINER" >/dev/null && say "$PROOF_CONTAINER now starts again after a reboot"
    fi
    systemctl daemon-reload
    systemctl enable --now "$ORACLE_UNIT" "$MCP_UNIT"
    say "enabled and started $ORACLE_UNIT and $MCP_UNIT. The request service needs about a minute to open its wallet: bash $ME services-status"
    ;;
  services-status)
    for u in "$ORACLE_UNIT" "$MCP_UNIT"; do
      if has_unit "$u"; then echo "$u: $(systemctl is-active "$u" || true), $(systemctl is-enabled "$u" 2>/dev/null || true) at boot"; else echo "$u: not installed"; fi
    done
    h=$(curl -s -m 5 "http://127.0.0.1:$MCP_PORT/health" | grep -o '"ok":true' || true)
    echo "request service (127.0.0.1:$MCP_PORT): ${h:-not answering yet}"
    ;;
  services-remove)
    [ "$(id -u)" = 0 ] || { echo "run this as root" >&2; exit 1; }
    for u in "$ORACLE_UNIT" "$MCP_UNIT"; do
      has_unit "$u" || continue
      systemctl disable --now "$u" || true
      rm -f "$UNIT_DIR/$u.service"
      say "removed $u"
    done
    systemctl daemon-reload
    say "oracle-start and mcp-start now run the background loops again"
    ;;
  mcp-test)
    node network/pq-oracle/vm/mcp-test.mjs --port "$MCP_PORT" ${2:+--purpose "$2"}
    ;;
  *)
    sed -n '2,36p' "$SELF"; exit 2 ;;
esac
