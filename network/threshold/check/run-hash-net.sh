#!/usr/bin/env bash
# Compile the hash network (stage 1) with keys, to measure it, and run its check in memory.
#   bash network/threshold/check/run-hash-net.sh        (COMPACTC: default /root/compactc-0.36.1/compactc;
#                                                     SKIP_ZK=1 to skip the keys)
set -euo pipefail
cd "$(dirname "$0")"
read -r -a C <<< "${COMPACTC:-/root/compactc-0.36.1/compactc}"
v="$("${C[@]}" --version)"; echo "compiler: $v"
echo "$v" | grep -q '0\.36\.' || { echo "needs Compact 0.36.x" >&2; exit 1; }
rm -rf out-hash-net
start=$(date +%s)
"${C[@]}" ${SKIP_ZK:+--skip-zk} ../src/hash-net.compact out-hash-net
echo "compiled in $(( $(date +%s) - start )) s"
if [ -d out-hash-net/keys ]; then
  echo "== circuit sizes (prover key, verifier key, zkir)"
  for f in out-hash-net/keys/*.prover; do
    c=$(basename "$f" .prover)
    printf '%-12s prover %9s  verifier %6s  zkir %8s\n' "$c" "$(stat -c %s "$f")" "$(stat -c %s "out-hash-net/keys/$c.verifier")" "$(stat -c %s "out-hash-net/zkir/$c.bzkir" 2>/dev/null || stat -c %s "out-hash-net/zkir/$c.zkir")"
  done
fi
[ -d ../../node_modules/@midnight-ntwrk/compact-runtime ] || { echo "run npm install in network/ first" >&2; exit 1; }
node hash-net-check.mjs
# The scripts' own functions (ops/hash-lib.mjs: parts, subkeys, private states) against the same compiled contract.
node ../ops/hash-lib.check.mjs
