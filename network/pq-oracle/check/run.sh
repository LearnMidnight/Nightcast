#!/usr/bin/env bash
# Compile Nightcast PQ (the deployable single-oracle contract) and run its check in memory.
#   bash network/pq-oracle/check/run.sh   (COMPACTC: a compactc binary or "compact compile",
#                                          default /root/compactc-0.36.1/compactc; SKIP_ZK=1 to skip the keys)
# The compiled contract goes to check/out-pq (NIGHTCAST_PQ_BUILD to put it elsewhere).
set -euo pipefail
cd "$(dirname "$0")"
read -r -a C <<< "${COMPACTC:-/root/compactc-0.36.1/compactc}"
v="$("${C[@]}" --version)"; echo "compiler: $v"
echo "$v" | grep -q '0\.36\.' || { echo "needs Compact 0.36.x" >&2; exit 1; }
OUT="${NIGHTCAST_PQ_BUILD:-out-pq}"
rm -rf "$OUT"
start=$(date +%s)
"${C[@]}" ${SKIP_ZK:+--skip-zk} ../src/nightcast-pq.compact "$OUT"
echo "compiled in $(( $(date +%s) - start )) s"
if [ -d "$OUT/keys" ]; then
  echo "== circuit sizes (prover key, verifier key, zkir)"
  for f in "$OUT"/keys/*.prover; do
    c=$(basename "$f" .prover)
    printf '%-18s prover %9s  verifier %6s  zkir %8s\n' "$c" "$(stat -c %s "$f")" "$(stat -c %s "$OUT/keys/$c.verifier")" "$(stat -c %s "$OUT/zkir/$c.bzkir" 2>/dev/null || stat -c %s "$OUT/zkir/$c.zkir")"
  done
fi
[ -d ../../node_modules/@midnight-ntwrk/compact-runtime ] || { echo "run npm install in network/ first" >&2; exit 1; }
NIGHTCAST_PQ_BUILD="$(cd "$OUT" && pwd)" node check.mjs
