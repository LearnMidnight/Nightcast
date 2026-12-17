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
#   bash pnet.sh record [file]        each operator's track record: seats, answers on time, late and missing,
#                                     missed answering times, stand-downs, bond (no wallet); [file]: also as JSON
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
#   bash pnet.sh own-node check|on|off   read Preview from our own node and indexer (docs/OWN-NODE.md) instead
#                                     of Midnight's: check that they answer and are in step, then on (or off)
#                                     writes (or removes) /root/nightcast-preview/own-node.env, which every
#                                     command here reads. Restart the team after (team-stop, team-start).
#   bash pnet.sh agent-new <name> [tNIGHT]   a wallet of its own for an AI agent (agents/<name>.secret), sent
#                                     tNIGHT (50 by default) from the Preview wallet: the agent pays its own fees
#   bash pnet.sh agent <name>         the MCP server (stdio) for that agent, paying from its own wallet
#                                     (docs/AGENT.md): the command an MCP client runs
#
# A second network beside it (PNET=<name>): its own contract, record, keys and team in
# /root/nightcast-preview/<name>, sharing the Preview wallet (one command at a time across both: one
# lock) and the proof server (one proof at a time across both teams: one lock). For a re-enactment of
# a launch: one house operator first, then independents joining one at a time. With PNET_REPO at init
# it runs from a checkout of its own (a newer contract, compiled there with run-net.sh), so the main
# network's checkout and its compiled contract are never touched.
#   PNET=replay bash pnet.sh init        copy the house's and the pools' keys and the pool list, and
#                                        make 7 independent operator keys (COUNT=7)
#   PNET=replay bash pnet.sh deploy      deploy its own contract, locked (shorter times: SLACK=300,
#                                        ANSWER=3000, CEREMONY=9000, EPOCH=18000, the shortest the
#                                        operators' 240 s link lead allows: a 5-hour epoch)
#   PNET=replay bash pnet.sh launch      load the pool list, register house-1 alone, give it a wallet and
#                                        start it: the first epoch is 1 of 1
#   PNET=replay bash pnet.sh join <op-N> <pool-N>   an independent joins: registered and linked to its
#                                        pool (from the Preview wallet), given a wallet (TNIGHT each,
#                                        150 by default) and started; it counts from the next epoch.
#                                        If it stops partway, run the same line again: finished steps are skipped
#   Then status, team-log, team-status, team-stop and team-start as usual, with PNET=replay (its
#   members: house-1 and every independent that joined, kept in $DATA/members).
#   PNET=retire bash pnet.sh compile     before init and deploy: compile this checkout's contract source
#                                        into check/out-net-retire (never check/out-net, which the
#                                        running networks use) and run its in-memory checks; the network
#                                        then uses that build for every command. About 15 to 30 minutes:
#                                        PNET=retire bash pnet.sh bg compile runs it in the background
set -euo pipefail

REPO=/root/Nightcast-preview
HOME_DIR=/root/nightcast-preview
MAIN=$HOME_DIR/threshold
OPW=$HOME_DIR/wallet.secret
PORT=6305
PROOF=preview-proof
# Shared by every network here: one command at a time on the Preview wallet, one proof at a time.
WALLET_LOCK=$MAIN/.wallet.lock
PROOF_LOCK=$HOME_DIR/team/.proof.lock
PNET="${PNET:-}"
if [ -z "$PNET" ]; then
  DATA=$MAIN
  TEAM=$HOME_DIR/team
  MEMBERS="${MEMBERS:-house-1 house-2 house-3 house-4 op-1}"
  export NIGHTCAST_TNET_RECORD=$DATA/preview-stage14.json
else
  case "$PNET" in *[!a-z0-9-]*|threshold|team) echo "PNET is a short name of lowercase letters, digits and dashes (not threshold or team)" >&2; exit 2 ;; esac
  DATA=$HOME_DIR/$PNET
  TEAM=$DATA/team
  # A network can run from a checkout of its own, for a newer contract than the main network's
  # (PNET_REPO=/root/Nightcast-<something> at init): kept in $DATA/repo, and used by every command for it.
  if [ -f "$DATA/repo" ]; then REPO="$(cat "$DATA/repo")"; elif [ -n "${PNET_REPO:-}" ]; then REPO="$PNET_REPO"; fi
  case "$REPO" in
    /root/Nightcast-net|/root/Nightcast-net/*) echo "$REPO is the Preprod threshold checkout: never used from here" >&2; exit 2 ;;
    /root/Nightcast-[a-z0-9]*) [ -d "$REPO" ] || { echo "no checkout at $REPO" >&2; exit 1; } ;;
    *) echo "PNET_REPO must be a checkout at /root/Nightcast-<name>" >&2; exit 2 ;;
  esac
  MEMBERS="${MEMBERS:-$(cat "$DATA/members" 2>/dev/null || echo house-1)}"
  export NIGHTCAST_TNET_RECORD=$DATA/$PNET.json
  # Its own compiled contract (made by `compile`), read by every command and operator started for it.
  if [ -f "$DATA/build" ]; then export NIGHTCAST_TNET_BUILD="$(cat "$DATA/build")"; fi
fi
say() { echo "== $*"; }
# Our own Preview node and indexer, when switched on (own-node on): read by every command and every operator started here.
OWN_NODE_ENV=$HOME_DIR/own-node.env
if [ -f "$OWN_NODE_ENV" ]; then set -a; . "$OWN_NODE_ENV"; set +a; fi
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
  own-node)
    host="${OWN_NODE_HOST:-100.74.218.21}"; nport="${OWN_NODE_PORT:-9945}"; iport="${OWN_INDEXER_PORT:-8089}"
    case "${2:-check}" in
      check|on)
        h=$(curl -s -m 15 -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"system_health","params":[]}' "http://$host:$nport" || true)
        [ -n "$h" ] || { echo "our node at $host:$nport doesn't answer (is it started, and shared over Tailscale? docs/OWN-NODE.md)" >&2; exit 1; }
        echo "our node: $h"
        ours=$(curl -s -m 15 -H 'Content-Type: application/json' -d '{"query":"{ block { height } }"}' "http://$host:$iport/api/v4/graphql" | grep -oE '"height":[0-9]+' | cut -d: -f2 || true)
        theirs=$(curl -s -m 15 -H 'Content-Type: application/json' -d '{"query":"{ block { height } }"}' https://indexer.preview.midnight.network/api/v4/graphql | grep -oE '"height":[0-9]+' | cut -d: -f2 || true)
        [ -n "$ours" ] || { echo "our indexer at $host:$iport doesn't answer" >&2; exit 1; }
        echo "our indexer is at block $ours; Midnight's at ${theirs:-?}"
        if [ -n "$theirs" ] && [ $(( theirs - ours )) -gt 20 ]; then echo "ours is $(( theirs - ours )) blocks behind: wait until it has caught up" >&2; exit 1; fi
        if echo "$h" | grep -q '"isSyncing":true'; then echo "our node is still syncing: wait until it has caught up" >&2; exit 1; fi
        if [ "$2" = on ]; then
          printf 'NIGHTCAST_NODE_URL=http://%s:%s\nNIGHTCAST_NODE_WS=ws://%s:%s\nNIGHTCAST_INDEXER_URL=http://%s:%s/api/v4/graphql\nNIGHTCAST_INDEXER_WS=ws://%s:%s/api/v4/graphql/ws\n' "$host" "$nport" "$host" "$nport" "$host" "$iport" "$host" "$iport" > "$OWN_NODE_ENV"
          say "On: commands here read Preview from our own node and indexer. Restart the teams to move them: bash $0 team-stop, then team-start (each wallet reads the chain afresh from the new indexer the first time)"
        else say "Both answer and are in step: bash $0 own-node on to use them"; fi
        ;;
      off)
        rm -f "$OWN_NODE_ENV"
        say "Off: back to Midnight's Preview node and indexer. Restart the teams to move them back"
        ;;
      *) echo "own-node check | on | off" >&2; exit 2 ;;
    esac
    ;;
  agent-new)
    a="${2:-}"; [[ "$a" =~ ^[a-z0-9-]+$ ]] || { echo "usage: bash $0 agent-new <name> [tNIGHT] (a short name: lowercase letters, digits, dashes)" >&2; exit 2; }
    mkdir -p "$HOME_DIR/agents" && chmod 700 "$HOME_DIR/agents"
    w="$HOME_DIR/agents/$a.secret"
    if [ -f "$w" ]; then echo "agent $a has a wallet already"; else
      node -e 'const fs=require("fs"),c=require("crypto");fs.writeFileSync(process.argv[1],JSON.stringify({role:"wallet",seed:c.randomBytes(32).toString("hex")},null,2)+"\n",{mode:0o600,flag:"wx"})' "$w"
      echo "new wallet for agent $a"
    fi
    addr=$(node -e 'import("@nightcast/deploy").then(d=>process.stdout.write(d.walletAddressOf("preview",JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).seed)))' "$w")
    echo "agent $a pays from: $addr"
    [ -f "$HOME_DIR/agents/$a.funded" ] && { echo "funded already ($(cat "$HOME_DIR/agents/$a.funded"))"; exit 0; }
    sent=$(TEAM_OK=1 bash "$0" do "send:$addr:${3:-50}" 2>&1 || true)
    if echo "$sent" | grep -q 'sent to'; then echo "${3:-50} tNIGHT, $(date -u '+%Y-%m-%d %H:%M') UTC" > "$HOME_DIR/agents/$a.funded"; say "agent $a funded with ${3:-50} tNIGHT. Its MCP server: bash $0 agent $a"
    else echo "$sent" | grep -vE 'RPC-CORE' | tail -n 12 >&2; echo "sending to agent $a didn't go through: run agent-new again" >&2; exit 1; fi
    ;;
  agent)
    a="${2:-}"; w="$HOME_DIR/agents/$a.secret"
    [ -n "$a" ] && [ -f "$w" ] || { echo "no wallet for agent '$a': bash $0 agent-new <name>" >&2; exit 1; }
    proof_up
    exec node network/threshold/ops/agent.mjs --network preview --wallet "$w" --dir "$HOME_DIR/agents/$a" --proof-server-port "$PORT"
    ;;
  keys)
    node network/threshold/ops/keys.mjs operators --dir "$DATA" --count "${COUNT:-5}"
    ;;
  compile)
    [ -n "$PNET" ] || { echo "compile is for a second network (PNET=<name>): the main network's check/out-net is never compiled over" >&2; exit 2; }
    [ -f "$NIGHTCAST_TNET_RECORD" ] && { echo "$PNET is deployed already: its compiled contract stays as it is" >&2; exit 1; }
    mkdir -p "$DATA" && chmod 700 "$DATA"
    rm -f "$DATA/build"
    NIGHTCAST_TNET_OUT="out-net-$PNET" bash network/threshold/check/run-net.sh
    echo "$REPO/network/threshold/check/out-net-$PNET" > "$DATA/build"
    say "$PNET uses its own compiled contract: $(cat "$DATA/build") (check/out-net, the running networks', untouched). Next: PNET=$PNET bash $0 init"
    ;;
  init)
    [ -n "$PNET" ] || { echo "init is for a second network: PNET=<name> bash $0 init" >&2; exit 2; }
    mkdir -p "$DATA" && chmod 700 "$DATA"
    if [ -n "${PNET_REPO:-}" ] && [ ! -f "$DATA/repo" ]; then echo "$REPO" > "$DATA/repo"; say "$PNET runs from its own checkout: $REPO"; fi
    for f in "$MAIN"/house-*.secret "$MAIN"/pool-*.secret "$MAIN"/pool-list.json; do
      [ -e "$f" ] || { echo "no $(basename "$f") in $MAIN: the main network's keys aren't where they should be" >&2; exit 1; }
      cp -n "$f" "$DATA/"
    done
    chmod 600 "$DATA"/*.secret
    node network/threshold/ops/keys.mjs operators --dir "$DATA" --count "${COUNT:-7}"
    [ -f "$DATA/members" ] || echo house-1 > "$DATA/members"
    say "$PNET: keys ready in $DATA (house and pools copied from the main network; its own independents)"
    ;;
  deploy)
    [ -n "$PNET" ] || { echo "the main network is deployed already: deploy is for a second one (PNET=<name>)" >&2; exit 2; }
    [ -f "$DATA/pool-list.json" ] || { echo "not set up yet: PNET=$PNET bash $0 init" >&2; exit 1; }
    [ -f "$NIGHTCAST_TNET_RECORD" ] && { echo "$PNET is deployed already ($NIGHTCAST_TNET_RECORD)" >&2; exit 1; }
    say "deploying the contract compiled in ${NIGHTCAST_TNET_BUILD:-$REPO/network/threshold/check/out-net}"
    proof_up
    exec 9>"$WALLET_LOCK"
    flock -n 9 || { echo "another pnet.sh command is using the Preview wallet: wait for it to finish" >&2; exit 1; }
    node network/threshold/ops/deploy.mjs deploy --network preview --wallet "$OPW" --house "$DATA" --pools "$DATA/pool-list.json" --proof-server-port "$PORT" \
      --slack "${SLACK:-300}" --answer "${ANSWER:-3000}" --ceremony "${CEREMONY:-9000}" --epoch "${EPOCH:-18000}"
    ;;
  launch)
    [ -n "$PNET" ] || { echo "launch is for a second network (PNET=<name>)" >&2; exit 2; }
    [ -f "$NIGHTCAST_TNET_RECORD" ] || { echo "not deployed yet: PNET=$PNET bash $0 deploy" >&2; exit 1; }
    bash "$0" do load-pools register:house-1
    MEMBERS=house-1 bash "$0" team-setup "${2:-150}"
    MEMBERS=house-1 bash "$0" team-start
    say "$PNET launched: house-1 alone. The first epoch it opens is 1 of 1"
    ;;
  join)
    [ -n "$PNET" ] || { echo "join is for a second network (PNET=<name>)" >&2; exit 2; }
    m="${2:-}"; pool="${3:-}"
    [[ "$m" =~ ^op-[0-9]+$ && "$pool" =~ ^pool-[0-9]+$ ]] || { echo "usage: PNET=$PNET bash $0 join op-N pool-N [tNIGHT]" >&2; exit 2; }
    [ -f "$DATA/$m.secret" ] || { echo "no key for $m in $DATA" >&2; exit 1; }
    # Every step can be run again: register and link do nothing when the chain shows them done, the wallet is funded
    # once, and a running operator isn't started twice. So a join that stopped halfway (a stall after the link, on
    # 17 Dec 2026) is finished by running the same line again, and a stalled register-and-link is tried once more here.
    # TEAM_OK: the members already running act for their own seats, never for this new one.
    TEAM_OK=1 bash "$0" do "register:$m" "link:$m:$pool" || {
      say "register and link stopped: trying once more (what the chain already shows is skipped)"
      sleep 20
      TEAM_OK=1 bash "$0" do "register:$m" "link:$m:$pool"
    }
    grep -qx "$m" "$DATA/members" 2>/dev/null || echo "$m" >> "$DATA/members"
    TEAM_OK=1 MEMBERS="$m" bash "$0" team-setup "${4:-150}"
    MEMBERS="$m" bash "$0" team-start
    say "$m joined behind $pool: it counts from the next epoch the network opens (bash $0 status)"
    ;;
  status)
    node network/threshold/ops/ops.mjs status --network preview --proof-server-port "$PORT"
    ;;
  record)
    node network/threshold/ops/record.mjs --network preview --proof-server-port "$PORT" ${2:+--json "$2"}
    ;;
  first|do|ask|coins)
    if pgrep -f "pnet-team-loop $TEAM/" >/dev/null && [ "${TEAM_OK:-}" != 1 ]; then echo "the Preview team is running and acts for the same seats: stop it first (bash $0 team-stop), or for a request alone: TEAM_OK=1 bash $0 do request:<tag>" >&2; exit 1; fi
    proof_up
    exec 9>"$WALLET_LOCK"
    flock -n 9 || { echo "another pnet.sh command is using the Preview wallet: wait for it to finish (bash $0 log)" >&2; exit 1; }
    patch=$(node deploy/scripts/patch-dust-two-spends.mjs --check 2>&1) || { echo "$patch" >&2; echo "the dust wallet installed here isn't the one the several-DUST-spends option was written for: tell Claude what the line above says" >&2; exit 1; }
    echo "$patch" | grep -Eq 'already there|added to' || { echo "$patch" >&2; echo "the several-DUST-spends option isn't installed: run node deploy/scripts/patch-dust-two-spends.mjs in $REPO" >&2; exit 1; }
    case "$1" in
      first) set -- do load-pools register:house-1 register:house-2 register:house-3 register:house-4 register:op-1 link:op-1:pool-1 "${@:2}" ;;
      ask) set -- do "request:${2:-test}" answer finalise ;;
      coins) set -- do "coins:${2:-3}" ;;
    esac
    NIGHTCAST_PROOF_LOCK="$PROOF_LOCK" NIGHTCAST_DUST_LARGEST_FIRST=1 NIGHTCAST_REGISTER_NEW_NIGHT=1 node network/threshold/ops/ops.mjs do --network preview --wallet "$OPW" --dir "$DATA" --log "$DATA/proofs.jsonl" --proof-server-port "$PORT" --proof-container "$PROOF" "${@:2}"
    ;;
  bg)
    case "${2:-}" in first|do|ask|coins|compile) ;; *) echo "bg takes one of: first, ask, do, coins, compile" >&2; exit 2 ;; esac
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
    if ops_running; then say "A run is going"; elif pgrep -f "network/threshold/check/run-net[.]sh" >/dev/null; then say "A compile is going"; else say "Nothing is running"; fi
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
      # Several wallets syncing at once can make the indexer answer with errors (16 Dec 2026, after a VM
      # restart): each member after the first starts STAGGER seconds after the one before (30 by default).
      [ -n "$started" ] && sleep "${STAGGER:-30}"
      echo "==== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: started" >> "$TEAM/$m.log"
      # Started again whenever it ends with an error, for as long as it takes: after 20 s when it stalled (75),
      # after 60 s for its first few errors, then every 5 minutes, so an indexer that is down for a while
      # neither ends the loop nor floods it. It ends only when the operator itself ends cleanly (0).
      NIGHTCAST_PROOF_LOCK="$PROOF_LOCK" nohup bash -c 'n=0; while :; do n=$((n + 1)); node network/threshold/ops/operator.mjs run --home "$1" --every 120 --claim-at 0.05; code=$?; [ "$code" = 0 ] && exit 0; if [ "$code" = 75 ]; then p=20; elif [ "$n" -lt 5 ]; then p=60; else p=300; fi; echo "== ended with code $code: starting again in $p s (start $((n + 1)))"; sleep "$p"; done' pnet-team-loop "$TEAM/$m" >> "$TEAM/$m.log" 2>&1 < /dev/null &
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
