#!/usr/bin/env bash
# The hash network's first test on Preprod, with every operator's key on the VM (hash-ops.mjs). As root:
#
#   bash /root/hnet.sh setup       once, in the background (about half an hour): its own copy of the program,
#                                  the contract compiled and checked, the operators' keys
#   bash /root/hnet.sh status      how far setup is; afterwards, what the chain shows of the contract
#   bash /root/hnet.sh wallet      its own wallet: made once, its address shown, and its first sync started in the
#                                  background (about an hour). Send it test NIGHT from the faucet meanwhile
#   bash /root/hnet.sh fund [n]    or send it n tNIGHT (500) from the old test wallet, when nothing else is using that
#   bash /root/hnet.sh deploy      deploy the contract and lock it
#   bash /root/hnet.sh alone       the house registers, sets up by itself and answers a request (about 25 minutes)
#   bash /root/hnet.sh join <n>    op-1 to op-<n> register: they count from the next committee
#   bash /root/hnet.sh epoch       the next committee: opened, dealt, sealed, begun (about an hour: it waits
#                                  for the contract's times)
#   bash /root/hnet.sh ask [tag]   a request, every seat's answer, the value, and its fee shared out
#   bash /root/hnet.sh do <action> ...   any of hash-ops.mjs's actions
#   bash /root/hnet.sh log [lines] whether a run is going, and the end of its log
#   bash /root/hnet.sh proof-stop  stop its proof server (started by itself when needed), to free memory
#   bash /root/hnet.sh update      take the newest scripts from the branch (the compiled contract is kept)
#
# deploy, alone, join, epoch, ask and do run in the background: they go on if the window closes, and a run
# that stalls is started again. One at a time. Everything here is its own: checkout /root/Nightcast-hash,
# data /root/nightcast-secrets/hash-net, proof server `hash-proof` on 127.0.0.1:6304, and a wallet of its own
# (wallet.secret in its data; test tokens). It reads Midnight through the same node and indexer as the live oracle.
# Nothing of LunaSpin is started, stopped or changed; its spins may take a little longer during a proof.
#
# The contract's times, fixed when it is deployed (seconds): SLACK=120 DEAL=600 STEP=900 ANSWER=600 EPOCH=7200.
set -euo pipefail

LIVE=${LIVE:-/root/nightcast-secrets/pq-preprod}
SRC=${SRC:-/root/Nightcast-preview}
REPO=${REPO:-/root/Nightcast-hash}
DATA=${DATA:-/root/nightcast-secrets/hash-net}
WALLET=${HNET_WALLET:-$DATA/wallet.secret}
PAYER=${HNET_PAYER:-/root/nightcast-secrets/v2-oracle-wallet.secret}
FAUCET=https://midnight-tmnight-preprod.nethermind.dev/
UNITS=${UNITS:-/etc/systemd/system}
SELF=${SELF:-/usr/local/bin/nightcast-hnet}
COMPACTC=${COMPACTC:-/root/compactc-0.36.1/compactc}
PORT=${HNET_PROOF_PORT:-6304}
PROOF=hash-proof
BRANCH=${BRANCH:-hash-net}
LOG=$DATA/setup.log
RUNLOG=$DATA/run.log

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run this as root"
# The same Node as the live oracle's service uses.
unit_path() { sed -n 's/^Environment=PATH=//p' "$UNITS/nightcast-pq-mcp-preprod.service" 2>/dev/null | head -1; }
P=$(unit_path); [ -n "$P" ] && export PATH="$P"
export HOME=/root
keep_self() { [ "$(readlink -f "$0")" = "$SELF" ] || install -m 755 "$0" "$SELF"; }
once() { # once NAME WHAT COMMAND...: a step that is skipped when it has already worked
  local n=$1 w=$2; shift 2
  [ ! -f "$DATA/.done-$n" ] || return 0
  echo "$(TZ=Australia/Brisbane date '+%H:%M') $w"
  "$@" || { echo "FAILED at: $w"; exit 1; }
  touch "$DATA/.done-$n"
}
chain_env() { set -a; . "$DATA/own-node.env"; set +a; export NIGHTCAST_TNET_RECORD="$DATA/hash-net-preprod.json"; }
is_setup() { [ -f "$DATA/.done-keys" ]; }
deployed() { [ -f "$DATA/hash-net-preprod.json" ]; }
busy() { systemctl is-active --quiet nightcast-hnet-run; }
has_wallet() { [ -f "$WALLET" ]; }
ready() { [ -f "$DATA/.wallet-ready" ] || die "its wallet isn't ready yet. See how far: bash /root/hnet.sh log   (not made yet: bash /root/hnet.sh wallet)"; }
# The wallet's address, from its file (the seed is never printed).
address() { (cd "$REPO" && node -e 'import("@nightcast/deploy").then((d) => process.stdout.write(d.walletAddressOf("preprod", JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).seed)))' "$WALLET"); }

code() { # a checkout of its own, so the live oracle's program is never changed under it
  if [ ! -d "$REPO" ] && [ -e "$REPO.new" ]; then echo "a half-made copy is at $REPO.new: paste this into the chat"; return 1; fi
  [ -d "$REPO" ] || cp -a "$SRC" "$REPO.new" || return 1
  [ -d "$REPO" ] || mv "$REPO.new" "$REPO" || return 1
  cd "$REPO" && git fetch -q origin "$BRANCH" && git checkout -q -f -B "$BRANCH" FETCH_HEAD || return 1
  npm ci --no-audit --no-fund >/dev/null && (cd network && npm install --no-audit --no-fund >/dev/null) || return 1
  npm run build -w @nightcast/sdk >/dev/null && npm run build -w @nightcast/deploy >/dev/null && [ -f deploy/dist/http-submit.js ] && [ -f network/threshold/ops/hash-ops.mjs ]
}
update() { # the newest scripts of the branch (the compiled contract is kept: after a deploy it must not change)
  cd "$REPO" && git fetch -q origin "$BRANCH" && git checkout -q -f -B "$BRANCH" FETCH_HEAD && echo "the program is at $(git log --oneline | head -1)"
  if deployed && ! git diff --quiet "$(cat "$DATA/compiled-at")" HEAD -- network/threshold/src/hash-net.compact; then echo "NOTE: the contract's source has changed since the deployed one was compiled. The deployed one stays in use."; fi
  # This script too, as the branch has it (a new file each time, so the one running now is left whole).
  install -m 755 "$REPO/network/threshold/vm/hnet.sh" /root/hnet.sh && install -m 755 "$REPO/network/threshold/vm/hnet.sh" "$SELF"
}
settings() { grep -E '^NIGHTCAST_(INDEXER|NODE)_(URL|WS)=' "$LIVE/own-node.env" > "$DATA/own-node.env" && [ "$(grep -c . "$DATA/own-node.env")" = 4 ]; }
compile() { cd "$REPO" && COMPACTC="$COMPACTC" bash network/threshold/check/run-hash-net.sh && git rev-parse HEAD > "$DATA/compiled-at"; }
offline() { cd "$REPO" && node network/threshold/ops/hash-deploy.mjs offline --slack "${SLACK:-120}" --deal "${DEAL:-600}" --step "${STEP:-900}" --answer "${ANSWER:-600}" --epoch "${EPOCH:-7200}"; }
keys() { cd "$REPO" && node network/threshold/ops/hash-ops.mjs keys --dir "$DATA" --count 4; }
steps() {
  umask 077
  once code "getting the program (its own copy), and installing it" code
  once settings "settings: the live oracle's node and indexer" settings
  once compile "compiling the contract with its keys, and its checks (the longest step)" compile
  once offline "a deployment tried without the network" offline
  once keys "the operators' keys (the house and four others)" keys
  echo "$(TZ=Australia/Brisbane date '+%H:%M') SETUP DONE"
}

proof_up() { curl -sf -m 5 "http://127.0.0.1:$PORT/health" >/dev/null; }
proof_start() {
  local state; state="$(docker inspect -f '{{.State.Running}}' "$PROOF" 2>/dev/null || echo none)"
  if [ "$state" = true ]; then return 0; fi
  local free; free=$(awk '/MemAvailable/ {print int($2/1024)}' /proc/meminfo)
  [ "$free" -ge 9000 ] || die "only $free MB of memory is free, and the proof server may take 8,000. Paste this into the chat"
  if [ "$state" = false ]; then docker start "$PROOF" >/dev/null
  else
    ! ss -ltn | grep -q ":$PORT " || die "something else is listening on port $PORT. Paste this into the chat"
    local image; image="$(grep -o 'midnightntwrk/proof-server:[0-9][0-9.]*' "$REPO/deploy/docker/proof-server.yml" | head -1)"
    [ -n "$image" ] || die "can't find the proof server's image name"
    # If the machine runs short of memory this is the process killed first (never LunaSpin's), and it leaves two cores free.
    docker run -d --name "$PROOF" --restart no --oom-score-adj 1000 --cpus "${PROOF_CPUS:-6}" -p "127.0.0.1:$PORT:6300" \
      -v nightcast-zk-params:/params -e MIDNIGHT_PP=/params --memory 8g --memory-swap 8g \
      --log-driver json-file --log-opt max-size=20m --log-opt max-file=2 "$image" midnight-proof-server --verbose >/dev/null
  fi
  local i; for i in $(seq 1 40); do proof_up && break; sleep 3; done
  proof_up || die "the proof server didn't start answering on $PORT. Paste this into the chat, with: docker logs --tail 20 $PROOF"
  echo "proof server: answering on 127.0.0.1:$PORT"
}
wallet_free() { ! pgrep -f "wallet $WALLET|--wallet=$WALLET" >/dev/null || die "another program is using its wallet just now. Try again in a few minutes"; }
payer_free() {
  ! systemctl is-active --quiet nightcast-test-setup || die "the test oracle's setup is still using the old test wallet. Wait until it has finished (bash /root/lunaspin-site/test-oracle.sh status), or use the faucet: $FAUCET"
  ! pgrep -f "wallet $PAYER|--wallet=$PAYER" >/dev/null || die "another program is using the old test wallet just now. Try again in a few minutes"
}
run_bg() { # run_bg KIND ARGS...: in the background, started again (up to six times) when it stalls
  busy && die "a run is going already. See it with: bash /root/hnet.sh log"
  wallet_free; proof_start; keep_self
  echo "==== $(date -u '+%Y-%m-%d %H:%M:%S') UTC: $*" >> "$RUNLOG"
  local q; q=$(printf '%q ' "$@")
  systemctl reset-failed nightcast-hnet-run 2>/dev/null || true
  systemd-run --quiet --collect --unit=nightcast-hnet-run --property=Nice=5 --setenv=HOME=/root --setenv=SLACK="${SLACK:-}" --setenv=DEAL="${DEAL:-}" --setenv=STEP="${STEP:-}" --setenv=ANSWER="${ANSWER:-}" --setenv=EPOCH="${EPOCH:-}" \
    /bin/bash -c "for n in 1 2 3 4 5 6; do bash $SELF fg $q >> $RUNLOG 2>&1; code=\$?; [ \$code = 75 ] || { echo \"== ended (code \$code)\" >> $RUNLOG; exit \$code; }; echo '== started again after a stall' >> $RUNLOG; sleep 20; done; exit 75"
  echo "Started, in the background. See how it goes with:  bash /root/hnet.sh log"
}
quiet() { sed -u -e '/RPC-CORE/d' -e '/^\s*$/d'; }

case "${1:-}" in
  setup)
    [ -f "$LIVE/own-node.env" ] && [ -d "$SRC/.git" ] && [ -x "$COMPACTC" ] || die "can't find the live oracle's settings, its checkout or the compiler. Paste this into the chat"
    install -d -m 700 "$DATA"
    if is_setup; then echo "It's set up already. Next: bash /root/hnet.sh deploy"; exit 0; fi
    if systemctl is-active --quiet nightcast-hnet-setup; then echo "Setup is running already. See how far: bash /root/hnet.sh status"; exit 0; fi
    [ "$(df --output=avail -B1G "$(dirname "$REPO")" | tail -1)" -gt 15 ] || die "less than 15 GB of disk free"
    keep_self
    systemctl reset-failed nightcast-hnet-setup 2>/dev/null || true
    systemd-run --quiet --collect --unit=nightcast-hnet-setup --property=Nice=10 --setenv=HOME=/root /bin/bash -c "bash $SELF steps >> $LOG 2>&1"
    echo "Started, in the background. It takes about half an hour; you can close this window."
    echo "See how far it is with:  bash /root/hnet.sh status" ;;
  steps) steps ;;
  status)
    if ! is_setup; then
      if systemctl is-active --quiet nightcast-hnet-setup; then say "Setup is running"; else say "Setup is not running"; fi
      [ -f "$LOG" ] && grep -E '^[0-9]{2}:[0-9]{2} |FAILED|checks passed|all offline|Error|error:' "$LOG" | tail -n 14
      if ! systemctl is-active --quiet nightcast-hnet-setup && [ -f "$LOG" ]; then echo "-- the end of its log:"; tail -n 12 "$LOG" | cut -c1-300; fi
      exit 0
    fi
    deployed || { echo "Set up, and not deployed yet. Next: bash /root/hnet.sh deploy"; exit 0; }
    chain_env; cd "$REPO"
    node network/threshold/ops/hash-ops.mjs status --dir "$DATA" --proof-server-port "$PORT" 2>&1 | quiet ;;
  update) is_setup || die "not set up yet"; busy && die "a run is going: wait for it"; update ;;
  proof-start) is_setup || die "not set up yet"; proof_start; free -m | sed -n 1,2p ;;
  proof-stop) docker stop "$PROOF" >/dev/null 2>&1 || true; echo "Its proof server is stopped." ;;
  wallet)
    is_setup || die "it isn't set up yet: bash /root/hnet.sh status"
    if ! has_wallet; then
      ( umask 077; cd "$REPO" && ./nightcast wallet new --out "$WALLET" > "$DATA/wallet-new.log" 2>&1 ) || die "the wallet couldn't be made. Tell the chat (don't paste $DATA/wallet-new.log: it is private)"
      chmod 600 "$WALLET" "$DATA/wallet-new.log"
    fi
    a=$(address); [[ "$a" == mn_addr_preprod* ]] || die "couldn't work out the wallet's address. Tell the chat"
    echo "The network test's own wallet (its address; safe to share):"; echo; echo "  $a"; echo
    if [ -f "$DATA/.wallet-ready" ]; then echo "It is ready. Next: bash /root/hnet.sh deploy"; exit 0; fi
    if busy; then echo "Its first sync is running. See how far: bash /root/hnet.sh log"; else run_bg sync; fi
    echo "Now send it test NIGHT: open $FAUCET and paste the address above. The more the better (fees are paid with DUST, which its NIGHT makes over time)."
    echo "Its first sync takes about an hour, with or without the NIGHT. It is ready when the log ends with: == ended (code 0)" ;;
  fund)
    has_wallet || die "make the wallet first: bash /root/hnet.sh wallet"
    [[ "${2:-500}" =~ ^[1-9][0-9]{0,4}$ ]] || die "how many tNIGHT? For example: bash /root/hnet.sh fund 500"
    payer_free
    run_bg fund "${2:-500}" ;;
  deploy)
    is_setup || die "it isn't set up yet: bash /root/hnet.sh status"
    deployed && die "it's deployed already. Next: bash /root/hnet.sh alone"
    ready
    run_bg deploy ;;
  alone) deployed || die "not deployed yet: bash /root/hnet.sh deploy"
    run_bg do coins:3 register:house open deal seal begin request:alone answer settle claim:house ;;
  join) deployed || die "not deployed yet"
    [[ "${2:-}" =~ ^[1-4]$ ]] || die "say how many: bash /root/hnet.sh join 2"
    a=(); for i in $(seq 1 "$2"); do a+=("register:op-$i"); done
    run_bg do spends:6 "${a[@]}" ;;
  # More DUST coins pay each fee here than for the house alone: a bigger transaction is allowed more time to be
  # checked (ledger 9), and opening a committee came within 0.1 ms of its allowance with three (29 Dec 2026).
  # Six, one for each of the wallet's six NIGHT UTXOs. No more splitting: with equal UTXOs a split spends as many
  # as it makes, never reaches eight, and each try burnt about 200 DUST.
  epoch) deployed || die "not deployed yet"; run_bg do spends:6 open deal seal begin ;;
  ask) deployed || die "not deployed yet"
    [[ "${2:-test}" =~ ^[a-z0-9-]{1,24}$ ]] || die "a tag is lowercase letters, digits and dashes"
    run_bg do spends:6 "request:${2:-test}" answer finalise settle ;;
  do) deployed || die "not deployed yet"; [ $# -gt 1 ] || die "which actions?"; run_bg do "${@:2}" ;;
  fg) # what the background unit runs
    chain_env; cd "$REPO"; set -o pipefail
    case "${2:-}" in
      # Reads the chain from the start, waits for NIGHT to arrive, registers it for DUST and waits for the first DUST.
      sync) ./nightcast wallet show --network preprod --wallet "$WALLET" --proof-server-port "$PORT" 2>&1 | quiet; touch "$DATA/.wallet-ready" ;;
      fund) ./nightcast wallet send --network preprod --wallet "$PAYER" --to "$(address)" --amount "$3" --proof-server-port "$PORT" --confirm 2>&1 | quiet ;;
      deploy) node network/threshold/ops/hash-deploy.mjs deploy --wallet "$WALLET" --house "$DATA/house.secret" --proof-server-port "$PORT" \
        --slack "${SLACK:-120}" --deal "${DEAL:-600}" --step "${STEP:-900}" --answer "${ANSWER:-600}" --epoch "${EPOCH:-7200}" 2>&1 | quiet ;;
      do) node network/threshold/ops/hash-ops.mjs do --wallet "$WALLET" --dir "$DATA" --log "$DATA/proofs.jsonl" --proof-server-port "$PORT" --proof-container "$PROOF" "${@:3}" 2>&1 | quiet ;;
      *) die "fg sync | fg fund <n> | fg deploy | fg do <action> ..." ;;
    esac ;;
  log)
    if busy; then say "A run is going"; else say "Nothing is running"; fi
    if [ -f "$RUNLOG" ]; then tail -n "${2:-30}" "$RUNLOG" | cut -c1-400; else echo "no run has been started yet"; fi ;;
  *) sed -n 2,18p "$0"; exit 2 ;;
esac
