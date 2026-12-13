# Nightcast PQ: a hash-based VRF, ready for Midnight's post-quantum proofs

Status: research prototype in [`pq/`](../pq). Not deployed, not audited, and **not quantum-safe today**. 13 Dec 2026.

## 1. Why, and what this does and doesn't do

Nightcast's VRF rests on the Jubjub curve: the oracle's key is `G·sk` and the output is `SHA-256(H·sk)`. Shor's algorithm would recover `sk` from `G·sk`, after which anyone could compute every answer in advance.

Midnight's post-quantum roadmap ([The post-quantum clock and Midnight's path](https://midnight.network/blog/the-post-quantum-clock-and-midnights-path), 4 Dec 2026) asks Compact developers to prefer hash-based patterns over elliptic-curve checks in circuits, and names Nightstream, a lattice-based proving system, as the route to quantum-resistant proofs. Nightstream is described there as research software that is not production-ready, with no date.

So there are two separate problems:

| | Today's v1 | Nightcast PQ on today's Midnight | Nightcast PQ on Nightstream |
|---|---|---|---|
| The construction (key, output) | Discrete log on Jubjub | SHA-256 only | SHA-256 only |
| The proof that carries it | BLS12-381 proof | BLS12-381 proof | Lattice-based proof |
| A quantum attacker can | Recover `sk`, predict every value | Forge a `fulfil` proof (so choose a value), but not recover `sk` | Neither, as far as is known |

This prototype fixes the first row and leaves the second to Midnight. Its job is to be ready, and to measure what being ready costs now.

## 2. The construction

```
sk     = 32 uniformly random bytes, held by the oracle
key    = SHA-256(pad16("ncpq:key:v0") || sk)              48 bytes in: one SHA-256 block
output = SHA-256(pad16("ncpq:out:v0") || sk || alpha)     80 bytes in: two SHA-256 blocks
alpha  = the request id, exactly as v1 computes it
```

`fulfil(id)` takes `sk` as a private witness, checks `SHA-256(... || sk)` against the key the request was bound to, and stores `SHA-256(... || sk || id)`. The transaction's proof is the VRF proof, as in v1. Everything else (fees, bonds, key rotation with its wait, the operator) is v1's contract unchanged; only the key type went from a Jubjub point to 32 bytes.

**Uniqueness.** Two different outputs for one key and one id need two secrets with the same key: a SHA-256 collision on 48-byte inputs.

**Unpredictability.** Without `sk` the output is SHA-256 keyed with a 256-bit secret over fixed-length input, the standard keyed-hash PRF (fixed length, so length extension doesn't apply; HMAC would cost a third block for nothing).

**Against a quantum attacker.** Grover's algorithm cuts preimage search to about 2^128, so `sk` stays out of reach. Collisions fare worse in theory (about 2^85 by the Brassard-Høyer-Tapp algorithm, though its memory needs make it impractical). Only the oracle gains from a collision on its own key (two possible answers, one bit of choice), and it would have to find one before registering the key. A 512-bit key (Compact's `sha512`, from toolchain 0.35 behind `--feature-zkir-v3`) removes that margin question; it isn't used here because v1 is on 0.31.1 and the comparison below needs the same compiler.

**What changes for consumers.** Nothing in the request: same `request(tag, seed, deadline, refundTo)`, same id. A request no longer stores a curve point, and there is no `hashToCurve` uniqueness issue to work around. The grinding caveat ([SPEC §4.1](SPEC.md#41-grinding)) is unchanged.

### Why SHA-256 and not Poseidon

Poseidon (`transientHash`) is far cheaper in today's circuits (measured below: 396 rows against 6,203). It is ruled out for two reasons this repository already follows ([GUIDE](GUIDE.md), "Which to use"):

1. Compact says `transientHash` "is not guaranteed to persist between upgrades" and should not derive state. The oracle key is state.
2. Poseidon is defined over today's proof field (BLS12-381's scalar field). A move to Nightstream changes the field, so a Poseidon key or output would change value. SHA-256 is defined on bytes: the same key and the same outputs under any proof system.

Point 2 is the whole idea of "ready for Nightstream": the values Nightcast publishes don't depend on the prover.

## 3. Measurements

Compact 0.31.1 for both, compiled with proving keys in CI ([`.github/workflows/pq.yml`](../.github/workflows/pq.yml)), 13 Dec 2026. `k` is the circuit's size class (proving work roughly doubles with each step); rows are what it uses.

| Circuit | v1 | Nightcast PQ | Change |
|---|---|---|---|
| `request` | k=14, 11,663 rows | k=14, 11,281 rows | 3% smaller |
| `fulfil` | k=13, 6,541 rows | k=13, 7,019 rows | 7% larger, same k |
| `expire` | k=10, 703 | k=10, 701 | same |
| `depositBond` | k=9, 241 | k=9, 241 | same |
| `acceptOracleKey` | k=11, 1,732 | k=13, 3,416 | 2 steps up (once per key) |
| `approveOracleKey` | k=10, 627 | k=13, 2,594 | 3 steps up (once per hand-over) |
| `withdrawBond` | k=10, 756 | k=13, 2,465 | 3 steps up (occasional) |
| `proposeOracleKey` | k=13, 4,481 | k=13, 4,737 | same k |
| `proposeOperator`, `acceptOperator` | k=13 | k=13 | same |

Proving keys: `fulfil` 3.09 MB (v1) and 2.83 MB (PQ); `request` 5.73 MB and 5.21 MB. Verifier keys: 2,311 and 2,119 bytes for `fulfil`.

The VRF part on its own ([`pq-probe.compact`](../pq/src/pq-probe.compact)):

| Core of `fulfil` | Size |
|---|---|
| v1: `G·sk` check, `SHA-256(H·sk)` | k=13, 5,723 rows |
| PQ: SHA-256 key check and output (3 blocks) | k=13, 6,203 rows |
| Poseidon, same shape (not usable, §2) | k=9, 396 rows |

**What this means.** The two calls that run on every request stay in the same size class: `fulfil` at k=13 and `request` at k=14. Proof time follows `k`, so they should prove in about the same time as today. The calls that check the oracle's secret without computing an output (`acceptOracleKey`, `approveOracleKey`, `withdrawBond`) get dearer, because one SHA-256 block costs more than one fixed-base curve multiplication. They run once per key or now and then.

**Fees.** Not measured: that needs a deployment, which this prototype doesn't do. Proof size hardly depends on `k`, so fees should follow the transaction's ledger work, which is v1's except that each request stores 96 fewer bytes (a 32-byte key in place of a 64-byte point, and no 64-byte point `H`). Real proof times and fees need a Preprod deployment.

**Tests.** 10 simulator tests ([`pq.test.ts`](../pq/src/test/pq.test.ts)): the compiled circuits against plain SHA-256 and the fixed vectors in [`test-vectors.json`](../pq/test-vectors.json), answers only from the right secret and only once, fees and bonds, key rotation and its wait. Each call is also run through the zkir check a proof server performs.

## 4. Path to a threshold version

The threshold network works because `sk·H` is linear in `sk`: each member answers with `sk_i·H`, and any *t* answers combine by Lagrange coefficients into the same `sk·H`. SHA-256 has no such structure, so a hash-based VRF can't be split the same way. Every candidate has to keep the network's five properties: no member alone predicts a value, every quorum gives the same value, changing who answers changes nothing, a bad share can't be posted, and the network carries on with a minority offline.

| Option | Per request | Every quorum same value | Fit |
|---|---|---|---|
| **A. Hash VRF per member, with recovery.** Each member has its own hash key; the value is `SHA-256(y_1 ‖ … ‖ y_n)` over *all* members' outputs. Each member's `sk_i` is Shamir-shared to the committee when it is seated. A silent member's `sk_i` is rebuilt on chain from *t* shares, its `y_i` computed, and the member fined. | Only hashes, no interaction | Yes: every `y_i` is fixed by a committed key, and the value always uses all *n* | Reuses epochs, seating, dealing proofs and fines. Rebuilding exposes that member's key for the rest of its epoch, so keys must be per epoch (they already are). Shares must reach members under post-quantum encryption (ML-KEM), and proving that encryption in a circuit is heavy, so a complaint phase may come back. |
| **B. Lattice threshold PRF.** A key-homomorphic PRF from Learning With Rounding (Boneh, Lewi, Montgomery and Raghunathan, CRYPTO 2013): shares combine almost linearly, so the current share-and-combine shape survives. | One proved share each, as today | Only with high probability: the combination is approximate, and two quorums can round differently near a boundary unless the parameters make that negligible. Needs care and a cryptographer. | The natural fit for Nightstream, which is lattice-based. On today's BLS12-381 proofs, proving a lattice evaluation (hundreds of dimensions mod *q*) per share would be very costly. |
| **C. Generic MPC.** Members jointly evaluate `SHA-256(sk ‖ id)` on shares of `sk`, then prove the result. | Several rounds between members, and a proof of the MPC | Yes | Loses today's non-interactive answering, adds liveness risk, and proving SHA-256 inside MPC is the heaviest of the three. |

**Suggested order.** Prototype A next, because it needs only hashes for each request and reuses the network's existing machinery; the open problem is post-quantum share delivery. Track B as the Nightstream-era design, since its cost problem mostly disappears with a lattice prover; its open problem is rounding consistency. Keep C as a fallback. All three need a human cryptographer's review before anything holds value, as the threshold network already does ([#15](https://github.com/LearnMidnight/Nightcast/issues/15)).

## 5. Path to Nightstream

What has to happen, roughly in order:

1. **Midnight ships a Nightstream backend for Compact.** Nothing to do until then; there is no date.
2. **Recompile and benchmark.** `nightcast-pq.compact` uses only bytes, SHA-256, maps and counters: no Jubjub, no `Field` arithmetic on secrets, no Poseidon. It should compile unchanged; its cost under a lattice prover is unknown until it does.
3. **Prove it's the same function.** The circuits must still match [`vrf.ts`](../pq/src/vrf.ts) and [`test-vectors.json`](../pq/test-vectors.json). That check doesn't depend on Compact or the prover.
4. **Deploy anew.** Nightcast deploys locked, so a new proof system means a new deployment, and consumers move to it. An oracle can bring the same `sk` and so the same key. Midnight's post instead suggests deploying with a maintenance authority so verifier keys can be upgraded in place. That trades the "no admin key" guarantee for an easier migration, and is a decision for the project, not for this prototype.

What stays quantum-exposed outside Nightcast until Midnight replaces it: wallet signatures and unshielded spending authorisation (Midnight's MPS-0051 proposes post-quantum authorisation), DUST and Zswap, and consensus keys. Nightcast's other secrets (the operator secret and the requester secret) are already hash commitments.

## 6. What's left

- Run a Preprod deployment for real proof times and fees (not done here: a deployment is a separate decision).
- An oracle service mode for 32-byte secrets in `@nightcast/sdk`, and `./nightcast` commands for the PQ contract.
- A `sha512` key variant once the repository moves to toolchain 0.35 or later, with its cost measured.
- A first prototype of threshold option A: started, see [PQ-THRESHOLD-A.md](PQ-THRESHOLD-A.md).
