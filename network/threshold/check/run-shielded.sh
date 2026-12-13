#!/usr/bin/env bash
# Compile the shielded-payment probe (with keys, to measure it) and run its check in memory.
#   bash network/threshold/check/run-shielded.sh        (COMPACTC: default /root/compactc-0.36.1/compactc)
set -euo pipefail
cd "$(dirname "$0")"
read -r -a C <<< "${COMPACTC:-/root/compactc-0.36.1/compactc}"
v="$("${C[@]}" --version)"; echo "compiler: $v"
echo "$v" | grep -q '0\.36\.[1-9]' || { echo "needs Compact 0.36.1 or later 0.36.x" >&2; exit 1; }
rm -rf out-shielded
start=$(date +%s)
"${C[@]}" ${SKIP_ZK:+--skip-zk} ../src/shielded-probe.compact out-shielded
echo "compiled in $(( $(date +%s) - start )) s"
if [ -d out-shielded/keys ]; then
  echo "== circuit sizes (prover key, verifier key, zkir)"
  for f in out-shielded/keys/*.prover; do
    c=$(basename "$f" .prover)
    printf '%-10s prover %9s  verifier %6s  zkir %8s\n' "$c" "$(stat -c %s "$f")" "$(stat -c %s "out-shielded/keys/$c.verifier")" "$(stat -c %s "out-shielded/zkir/$c.bzkir" 2>/dev/null || stat -c %s "out-shielded/zkir/$c.zkir")"
  done
fi
[ -d ../../node_modules/@midnight-ntwrk/compact-runtime ] || { echo "run npm install in network/ first" >&2; exit 1; }
node shielded-check.mjs
