# Nightcast PQ (research prototype)

A hash-based single-oracle VRF for Midnight, built so that Nightcast can move to Midnight's post-quantum proving system (Nightstream) by changing only the proof system.

```
key    = SHA-256(pad16("ncpq:key:v0") || sk)            registered on chain
output = SHA-256(pad16("ncpq:out:v0") || sk || id)      proved in fulfil, sk stays private
```

> **Not quantum-safe today.** The proof that carries the VRF is a Midnight proof on BLS12-381, which a quantum computer could forge. What this removes is the discrete logarithm from Nightcast's own construction. **Not deployed, not audited, not for value.**

| File | What it is |
|---|---|
| [`src/nightcast-pq.compact`](src/nightcast-pq.compact) | v1's contract with the Jubjub key swapped for a SHA-256 key. Fees, bonds, key rotation and the operator are unchanged. |
| [`src/pq-probe.compact`](src/pq-probe.compact) | Measurement only: the VRF part of `fulfil` three ways (v1's curve, SHA-256, Poseidon) |
| [`src/vrf.ts`](src/vrf.ts) | The construction in plain TypeScript: the target any future proof system must match |
| [`test-vectors.json`](test-vectors.json) | Fixed vectors from `vrf.ts`, checked against the compiled circuits |
| [`src/test/pq.test.ts`](src/test/pq.test.ts) | Simulator tests, each call also put through the proof server's zkir check |

The design, the measurements and the path to a threshold version and to Nightstream are in [docs/PQ.md](../docs/PQ.md).

## Run it

From the repository root, after `npm ci` and with Compact 0.31.1:

```bash
cd pq
npm run compact      # contract and probe, with proving keys (prints each circuit's k and rows)
npm test
```

`pq/` is deliberately not a workspace: it uses the root's `node_modules`, so it changes nothing in the lockfile or the published packages. CI runs it in [`.github/workflows/pq.yml`](../.github/workflows/pq.yml).
