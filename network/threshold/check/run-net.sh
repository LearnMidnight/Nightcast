#!/usr/bin/env bash
# Compile the threshold network contract (with keys, to measure the circuits) and run its checks
# in memory.   bash network/threshold/check/run-net.sh     (COMPACTC: default /root/compactc-0.36.1/compactc)
#
# The compile goes to check/out-net, which is also what the operators and tnet.sh read. A deployed,
# locked contract is only served by the build it was deployed from, so where a deployment is on
# record (network/threshold/deployments) and out-net exists, out-net is LEFT ALONE and the compile
# goes to check/out-net-next. NIGHTCAST_TNET_OUT=<folder under check/> chooses another; FORCE=1
# compiles over out-net all the same.
# The consumer probe's game is compiled too (without keys), next to it with -consumer added: the
# checks have it ask for a value and read it back in calls across contracts.
set -euo pipefail
cd "$(dirname "$0")"
read -r -a C <<< "${COMPACTC:-/root/compactc-0.36.1/compactc}"
echo "compiler: $("${C[@]}" --version)"
"${C[@]}" --version | grep -q '0\.36\.[1-9]' || { echo "needs Compact 0.36.1 or later" >&2; exit 1; }
OUT="${NIGHTCAST_TNET_OUT:-out-net}"
case "$OUT" in out-net|out-net-*) ;; *) echo "NIGHTCAST_TNET_OUT must be out-net or start with out-net-" >&2; exit 2 ;; esac
if [ "$OUT" = out-net ] && [ -d out-net ] && ls ../deployments/*.json >/dev/null 2>&1 && [ "${FORCE:-}" != 1 ]; then
  OUT=out-net-next
  echo "check/out-net serves a deployed contract (network/threshold/deployments): it is left alone, and this compile goes to check/$OUT"
fi
rm -rf "$OUT" "$OUT-consumer"
start=$(date +%s)
"${C[@]}" ../src/threshold-net.compact "$OUT"
echo "compiled with keys in $(( $(date +%s) - start )) s"
echo "== circuit sizes (prover key, verifier key, zkir)"
for f in "$OUT"/keys/*.prover; do
  c=$(basename "$f" .prover)
  printf '%-12s prover %10s  verifier %6s  zkir %8s\n' "$c" "$(stat -c %s "$f")" "$(stat -c %s "$OUT/keys/$c.verifier")" "$(stat -c %s "$OUT/zkir/$c.bzkir" 2>/dev/null || stat -c %s "$OUT/zkir/$c.zkir")"
done
"${C[@]}" --skip-zk ../src/consumer-probe-game.compact "$OUT-consumer"
[ -d ../../node_modules/@midnight-ntwrk/compact-runtime ] || { echo "run npm install in network/ first" >&2; exit 1; }
NIGHTCAST_TNET_CHECK_BUILD="$PWD/$OUT" node net-check.mjs
