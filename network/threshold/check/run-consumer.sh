#!/usr/bin/env bash
# Compile the consumer probe's two contracts (with keys: the Preprod probe needs them, and a call
# across contracts checks the called contract's verifier keys) and run them together in memory.
#   bash network/threshold/check/run-consumer.sh        (COMPACTC: default /root/compactc-0.36.1/compactc)
# Leaves check/out-consumer/oracle and check/out-consumer/game, which ops/consumer-probe.mjs uses.
set -euo pipefail
cd "$(dirname "$0")"
read -r -a C <<< "${COMPACTC:-/root/compactc-0.36.1/compactc}"
echo "compiler: $("${C[@]}" --version)"
"${C[@]}" --version | grep -q '0\.36\.[1-9]' || { echo "needs Compact 0.36.1 or later" >&2; exit 1; }
rm -rf out-consumer
for part in oracle game; do
  start=$(date +%s)
  echo "== compiling consumer-probe-$part.compact (with keys)"
  "${C[@]}" "../src/consumer-probe-$part.compact" "out-consumer/$part"
  echo "compiled in $(( $(date +%s) - start )) s"
  echo "circuit sizes (prover key, verifier key, zkir):"
  for f in "out-consumer/$part"/keys/*.prover; do
    c=$(basename "$f" .prover)
    printf '  %-16s prover %10s  verifier %6s  zkir %8s\n' "$c" "$(stat -c %s "$f")" "$(stat -c %s "out-consumer/$part/keys/$c.verifier")" "$(stat -c %s "out-consumer/$part/zkir/$c.bzkir" 2>/dev/null || stat -c %s "out-consumer/$part/zkir/$c.zkir")"
  done
done
[ -d ../../node_modules/@midnight-ntwrk/compact-runtime ] || { echo "run npm install in network/ first" >&2; exit 1; }
echo "== the two contracts together, in memory"
node consumer-check.mjs
