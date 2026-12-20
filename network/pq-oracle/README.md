# Nightcast PQ: the deployable single-oracle contract

A hash-based single-oracle VRF for Midnight, on ledger 9 (Compact 0.36.1). It is the research
prototype in [`pq/`](../../pq/) brought to today's compiler so it can be deployed; the construction,
circuits and ledger are unchanged:

```
key    = SHA-256(pad16("ncpq:key:v0") || sk)            registered on chain
output = SHA-256(pad16("ncpq:out:v0") || sk || id)      proved in fulfil, sk stays private
```

Fees, bonds, key rotation and the operator work as in Nightcast v1. The oracle names its payout
address when it accepts its key; for LunaSpin that is the oracle's own wallet, so request fees come
back round instead of leaving for a treasury.

> **Quantum-ready, not quantum-safe.** The construction has no discrete logarithm, so a quantum
> computer couldn't recover the oracle's secret from its key. But the proof that carries each answer is
> still a Midnight proof on BLS12-381. See [docs/PQ.md](../../docs/PQ.md). Not audited.

| File | What it is |
|---|---|
| [`src/nightcast-pq.compact`](src/nightcast-pq.compact) | The contract |
| [`check/check.mjs`](check/check.mjs) | In-memory checks: the construction against `pq/src/vrf.ts` and `pq/test-vectors.json`, keys, requests, answers, fees, expiry, the bond, key rotation, the operator, and the contract's balance after every step |
| [`check/run.sh`](check/run.sh) | Compiles with proving keys (prints each circuit's key sizes) and runs the check |

## Run it

From the repository root, after `npm ci` and `(cd network && npm install)`, with Compact 0.36.1:

```bash
COMPACTC='compact compile' bash network/pq-oracle/check/run.sh      # SKIP_ZK=1 to skip the keys
```

CI runs it in [`.github/workflows/pq-oracle.yml`](../../.github/workflows/pq-oracle.yml).

## Next

Tooling to deploy it, run the oracle and send requests (modelled on `network/threshold/ops`), then
a deployment on Preview and real proof times, then the request service LunaSpin uses.
