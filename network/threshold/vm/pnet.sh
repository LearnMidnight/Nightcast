#!/usr/bin/env bash
# The threshold network on Midnight Preview, run from the VM beside the Preprod test (tnet.sh) and kept
# apart from it: its own checkout (/root/Nightcast-preview), keys and wallets (/root/nightcast-preview),
# proof server (container preview-proof on 127.0.0.1:6305) and process names (pnet-team-loop), so nothing
# here starts, stops or uses anything of the Preprod test, and tnet.sh's stops never match anything here.
# Preview needs no Blockfrost key: Midnight's own node and indexer serve it.
#
# The contract is the one deployed into $DATA/preview-stage14.json (stage 14: requestFor and valueFor),
# from $DATA's house keys and pool list (made by keys.mjs) and the Preview wallet ($OPW).
#
#   bash pnet.sh proof-start          start the Preview proof server (PROOF_MEMORY, 9g by default: Starfall v3's
#                                     computeNumbers needs about 7 GB). It restarts by itself, and if the machine runs
#                                     short of memory it is the first process killed, never anything of the Preprod side
#   bash pnet.sh proof-stop           stop it
#   bash pnet.sh keys                 add 5 independent operator keys to $DATA (the house's and the pools' are kept)
#   bash pnet.sh status               what the chain shows of the contract (no wallet)
#   bash pnet.sh coins [n]            give the Preview wallet n DUST coins to pay fees with (3 by default)
#   bash pnet.sh first                load the pool list, register the house's four and op-1, link op-1 to pool-1
#   bash pnet.sh ask [tag]            a request from the wallet, every seat's answer, and the value (team stopped,
#                                     or with TEAM_OK=1 for the request alone: bash pnet.sh do request:<tag>)
#   bash pnet.sh do <action> ...      any of the actions (network/threshold/ops/ops.mjs), from the Preview wallet
#   bash pnet.sh bg <command> ...     first, ask, do or coins in the background; output to $DATA/run.log
#   bash pnet.sh log [lines]          whether a run is going, and the end of run.log
#   bash pnet.sh team-setup [tNIGHT]  a folder and a new wallet in $TEAM for the house's four and op-1, each sent
#                                     tNIGHT from the Preview wallet (50 by default) to make DUST with
#   bash pnet.sh team-start           start the five in the background (started again when they stall)
#   bash pnet.sh team-stop            stop them (only these: matched by $TEAM and pnet-team-loop)
#   bash pnet.sh team-log [lines]     whether each is running, and the end of its log
#   bash pnet.sh team-status          what the chain shows about each of the five (no wallets)
set -euo pipefail

REPO=/root/Nightcast-preview
HOME_DIR=/root/nightcast-preview
DATA=$HOME_DIR/threshold
OPW=$HOME_DIR/wallet.secret
PORT=6305
PROOF=preview-proof
TEAM=$HOME_DIR/team
MEMBERS="house-1 house-2 house-3 house-4 op-1"
export NIGHTCAST_TNET_RECORD=$DATA/preview-stage14.json
say() { echo "== $*"; }
cd "$REPO"
[ -f network/threshold/check/out-net/contract/index.js ] || { echo "no compiled contract in $REPO: run bash network/threshold/check/run-net.sh there first" >&2; exit 1; }
proof_up() { curl -sf "http://127.0.0.1:$PORT/health" >/dev/null || { echo "the Preview proof server on $PORT isn't answering: bash $0 proof-start, wait a minute, and try again" >&2; exit 1; }; }
contract() { node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).contractAddress)' "$NIGHTCAST_TNET_RECORD"; }
ops_running() { pgrep -f "ops[.]mjs do --wallet $OPW" >/dev/null; }

case "${1:-}" in
  proof-start)
    state="$(docker inspect -f '{{.State.Running}}' "$PROOF" 2>/dev/null || echo none)"
    if [ "$state" = true ]; then say "The Preview proof server is running already"
    elif [ "$state" = false ]; then docker start "$PROOF" >/dev/null; say "The Preview proof server started again"
    else
      image="$(grep -o 'midnightntwrk/proof-server:[0-9][0-9.]*' deploy/docker/proof-server.yml | head -1)"
      # Not --rm: it restarts by itself (and after a reboot), and `docker inspect` shows why it stopped.
      # --oom-score-adj 1000: if the machine runs out of memory, this is the process the kernel kills.
      docker run -d --name "$PROOF" --restart unless-stopped --oom-score-adj 1000 -p "127.0.0.1:$PORT:6300" \
        -v nightcast-zk-params:/params -e MIDNIGHT_PP=/params --memory "${PROOF_MEMORY:-9g}" --memory-swap "${PROOF_MEMORY:-9g}" \
        --log-driver json-file --log-opt max-size=20m --log-opt max-file=2 \
        "$image" midnight-proof-server --verbose >/dev/null
    fi
    for _ in $(seq 1 30); do curl -sf "http://127.0.0.1:$PORT/health" >/dev/null && break; sleep 3; done
    proof_up
    say "Preview proof server answering on 127.0.0.1:$PORT"
    free -m | sed -n 1,2p
    ;;
  proof-stop)
    docker stop "$PROOF" >/dev/null 2>&1 || true
    say "Preview proof server stopped (it stays stopped, after a reboot too, until proof-start)"
    ;;
  keys)
    node network/threshold/ops/keys.mjs operators --dir "$DATA" --count 5
    ;;
  status)
    node network/threshold/ops/ops.mjs status --network preview --proof-server-port "$PORT"
    ;;
  first|do|ask|coins)
    if pgrep -f "pnet-team-loop $TEAM/" >/dev/null && [ "${TEAM_OK:-}" != 1 ]; then echo "the Preview team is running and acts for the same seats: stop it first (bash $0 team-stop), or for a request alone: TEAM_OK=1 bash $0 do request:<tag>" >&2; exit 1; fi
    proof_up
    exec 9>"$DATA/.wallet.lock"
    flock -n 9 || { echo "another pnet.sh command is using the Preview wallet: wait for it to finish (bash $0 log)" >&2; exit 1; }
    patch=$(node deploy/scripts/patch-dust-two-spends.mjs --check 2>&1) || { echo "$patch" >&2; echo "the dust wallet installed here isn't the one the several-DUST-spends option was written for: tell Claude what the line above says" >&2; exit 1; }
    echo "$patch" | grep -Eq 'already there|added to' || { echo "$patch" >&2; echo "the several-DUST-spends option isn't installed: run node deploy/scripts/patch-dust-two-spends.mjs in $REPO" >&2; exit 1; }
    case "$1" in
      first) set -- do load-pools register:house-1 register:house-2 register:house-3 register:house-4 register:op-1 link:op-1:pool-1 "${@:2}" ;;
      ask) set -- do "request:${2:-test}" answer finalise ;;
      coins) set -- do "coins:${2:-3}" ;;
    esac
    NIGHTCAST_PROOF_LOCK="$TEAM/.proof.lock" NIGHTCAST_DUST_LARGEST_FIRST=1 NIGHTCAST_REGISTER_NEW_NIGHT=1 node network/threshold/ops/ops.mjs do --network preview --wallet "$OPW" --dir "$DATA" --log "$DATA/proofs.jsonl" --proof-server-port "$PORT" --proof-container "$PROOF" "${@:2}"
    ;;
  bg)
    case "${2:-}" in first|do|ask|coins) ;; *) echo "bg takes one of: first, ask, do, coins" >&2; exit 2 ;; esac
    if ops_running; then echo "a run is already going: bash $0 log" >&2; exit 1; fi
    mkdir -p "$TEAM" && chmod 700 "$TEAM"
    echo "==== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: pnet.sh ${*:2}" >> "$DATA/run.log"
    # A run that stalls (the wallet lost the network) ends with code 75: start it again, up to six times.
    nohup bash -c 'for n in 1 2 3 4 5 6; do bash "$0" "$@"; code=$?; [ "$code" = 75 ] || exit "$code"; echo "== started again after a stall (start $((n + 1)) of 6)"; sleep 20; done; exit 75' "$REPO/network/threshold/vm/pnet.sh" "${@:2}" >> "$DATA/run.log" 2>&1 < /dev/null &
    sleep 5
    say "Started in the background: it goes on if this window closes. Look at it with: bash $0 log"
    tail -n 6 "$DATA/run.log"
    ;;
  log)
    if ops_running; then say "A run is going"; else say "Nothing is running"; fi
    if [ -f "$DATA/run.log" ]; then tail -n "${2:-40}" "$DATA/run.log"; else echo "no background run has been started yet"; fi
    ;;
  team-setup)
    mkdir -p "$TEAM" && chmod 700 "$TEAM"
    c=$(contract)
    for m in $MEMBERS; do
      say "$m"
      [ -f "$DATA/$m.secret" ] || { echo "no key for $m in $DATA (for op-1: bash $0 keys)" >&2; exit 1; }
      out=$(node network/threshold/ops/operator.mjs init --home "$TEAM/$m" --key "$DATA/$m.secret" --network preview --contract "$c" --proof-server-port "$PORT")
      echo "$out" | grep -E 'operator id|wallet address'
      addr=$(echo "$out" | sed -nE 's/.*wallet address: +(mn_addr[a-z0-9_]+).*/\1/p')
      [ -n "$addr" ] || { echo "$out" >&2; echo "no wallet address for $m" >&2; exit 1; }
      # Each wallet is funded once: run again, this sends only to those it hasn't yet.
      if [ -f "$TEAM/$m/.funded" ]; then echo "   funded already ($(cat "$TEAM/$m/.funded"))"; continue; fi
      sent=$(bash "$0" do "send:$addr:${2:-50}" 2>&1 || true)
      echo "$sent" | grep -E 'sent to|stopped|FAIL' || true
      if echo "$sent" | grep -q 'sent to'; then echo "${2:-50} tNIGHT, $(date -u '+%Y-%m-%d %H:%M') UTC" > "$TEAM/$m/.funded"; else echo "$sent" | grep -vE 'RPC-CORE' | tail -n 12 >&2; echo "sending to $m didn't go through (above: the end of what it said): run team-setup again" >&2; exit 1; fi
    done
    ;;
  team-start)
    if ops_running; then echo "a pnet.sh run is going: it acts for the same seats. Wait for it (bash $0 log)" >&2; exit 1; fi
    proof_up
    started=""
    for m in $MEMBERS; do
      [ -f "$TEAM/$m/config.json" ] || { echo "$m has no folder yet: bash $0 team-setup" >&2; exit 1; }
      # One process per wallet: a member already running is left as it is.
      if pgrep -f "pnet-team-loop $TEAM/$m\$" >/dev/null || pgrep -f "operator[.]mjs run --home $TEAM/$m " >/dev/null; then echo "$m is running already"; continue; fi
      echo "==== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: started" >> "$TEAM/$m.log"
      NIGHTCAST_PROOF_LOCK="$TEAM/.proof.lock" nohup bash -c 'for n in $(seq 1 50); do node network/threshold/ops/operator.mjs run --home "$1" --every 120 --claim-at 0.05; code=$?; [ "$code" = 0 ] && exit 0; echo "== ended with code $code: starting again (start $((n + 1)) of 50)"; [ "$code" = 75 ] && sleep 20 || sleep 60; done' pnet-team-loop "$TEAM/$m" >> "$TEAM/$m.log" 2>&1 < /dev/null &
      started="$started $m"
    done
    sleep 5
    if [ -n "$started" ]; then say "Started in the background:$started. Look at them with: bash $0 team-log"; else say "Nothing to start: the Preview team is running"; fi
    ;;
  team-stop)
    pkill -f "pnet-team-loop $TEAM/" || true
    pkill -f "operator[.]mjs run --home $TEAM/" || true
    sleep 3
    if pgrep -f "operator[.]mjs run --home $TEAM/" >/dev/null; then echo "still running: pgrep -af 'operator.mjs run --home $TEAM/'" >&2; exit 1; fi
    say "Stopped (the Preview team only)"
    ;;
  team-log)
    for m in $MEMBERS; do
      if pgrep -f "operator[.]mjs run --home $TEAM/$m " >/dev/null; then say "$m: running"; else say "$m: not running"; fi
      [ -f "$TEAM/$m.log" ] && tail -n "${2:-8}" "$TEAM/$m.log"
    done
    ;;
  team-status)
    for m in $MEMBERS; do say "$m"; node network/threshold/ops/operator.mjs status --home "$TEAM/$m" | grep -vE '^\[|RPC-CORE|[0-9] (contract|wallet) ' || true; done
    ;;
  *) sed -n 2,27p "$0"; exit 2 ;;
esac
