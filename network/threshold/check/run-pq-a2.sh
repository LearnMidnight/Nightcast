#!/usr/bin/env bash
# Compile the PQ threshold prototype (option A2) with keys, to measure it, and run its check in memory.
#   bash network/threshold/check/run-pq-a2.sh        (COMPACTC: default /root/compactc-0.36.1/compactc;
#                                                     SKIP_ZK=1 to skip the keys)
set -euo pipefail
cd "$(dirname "$0")"
read -r -a C <<< "${COMPACTC:-/root/compactc-0.36.1/compactc}"
v="$("${C[@]}" --version)"; echo "compiler: $v"
echo "$v" | grep -q '0\.36\.' || { echo "needs Compact 0.36.x" >&2; exit 1; }
rm -rf out-pq-a2
start=$(date +%s)
"${C[@]}" ${SKIP_ZK:+--skip-zk} ../src/pq-threshold-a2.compact out-pq-a2
echo "compiled in $(( $(date +%s) - start )) s"
if [ -d out-pq-a2/keys ]; then
  echo "== circuit sizes (prover key, verifier key, zkir)"
  for f in out-pq-a2/keys/*.prover; do
    c=$(basename "$f" .prover)
    printf '%-12s prover %9s  verifier %6s  zkir %8s\n' "$c" "$(stat -c %s "$f")" "$(stat -c %s "out-pq-a2/keys/$c.verifier")" "$(stat -c %s "out-pq-a2/zkir/$c.bzkir" 2>/dev/null || stat -c %s "out-pq-a2/zkir/$c.zkir")"
  done
fi
[ -d ../../node_modules/@midnight-ntwrk/compact-runtime ] || { echo "run npm install in network/ first" >&2; exit 1; }
node pq-a2-check.mjs
