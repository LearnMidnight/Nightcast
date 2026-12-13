# PQ threshold, option A: a prototype

A first prototype of option A from [PQ.md](PQ.md), section 4: a threshold network built only from SHA-256.
Experimental: it isn't part of any deployment, has no fees or bonds, and needs a cryptographer's
review like everything else in the threshold network ([#15](https://github.com/LearnMidnight/Nightcast/issues/15)).

- Contract: [`network/threshold/src/pq-threshold-a.compact`](../network/threshold/src/pq-threshold-a.compact) (Compact 0.36, ledger 9).
- Check: [`network/threshold/check/pq-a-check.mjs`](../network/threshold/check/pq-a-check.mjs), run by
  `bash network/threshold/check/run-pq-a.sh` (it compiles with keys and prints the circuit sizes). CI: `pq-threshold.yml`.
- See also [option A2](PQ-THRESHOLD-A2.md): the same hash-only approach with one subkey per pair of
  members, so a silent member is never rebuilt or exposed.

## How it works

One epoch, a committee of n = 5 fixed at deployment, threshold t = 3.

1. **Dealing.** Member i picks a polynomial `f_i(x) = sk_i + a_1 x + a_2 x²` over Compact's field.
   `deal` posts its key `key_i = SHA-256(domain, sk_i)` and five commitments
   `c_ij = SHA-256(domain, i, j, f_i(j))`, proving inside the circuit that they all come from one
   polynomial whose value at 0 is the key's secret. The shares `f_i(j)` go to the holders off
   chain, encrypted with a post-quantum KEM (ML-KEM) by the operator software. Nothing about that
   encryption is proved on chain; that is what keeps the circuits small.
2. **Complaints.** A holder whose share doesn't match its commitment complains. The dealer must
   reveal that share on chain before the complaint window closes, checked against the commitment.
   A dealer that doesn't is left out of the committee for the epoch (its slot in every value is zero).
   The committee is fixed from then on.
3. **Requests.** A request's value is `SHA-256(domain, id, y_1, …, y_5)` with
   `y_i = SHA-256(domain, sk_i, id)` for each active member (zero for one left out). Each member
   answers with its `y_i`, proved from its key. Every `y_i` is fixed by a committed key, so the
   value is fixed when the request is made, whoever answers and in whatever order.
4. **A silent member.** After the answer deadline, anyone marks it missing. Its holders reveal their
   shares on chain (each checked against its commitment). From any 3, anyone rebuilds `sk_i` by
   Lagrange interpolation off chain, and `recover` checks it against `key_i`. From then on anyone can
   fill in that member's output for every request of the epoch. A silent member can delay a value
   but can't change it or stop it.

## What the check shows

- A non-member can't deal; nobody deals twice or late; each commitment is to `f(j)`.
- A bad share is caught. The dealer answers the complaint with the committed share; a wrong one is refused.
- A dealer that leaves a complaint unanswered can't answer requests.
- A request needs the time now and a settled committee. An answer must come from the member's own key, one each.
- A member that answered can't be marked missing, and nobody is missing before the deadline.
- Three revealed shares rebuild the key, and two don't. A guessed key secret is refused.
- Values match the ones worked out from the keys alone, with members answering in different
  orders, one late and one recovered. Different requests give different values.

## Against today's threshold network

| | Today (Jubjub shares) | Option A (SHA-256) |
|---|---|---|
| Quantum-safe construction | No: keys are discrete logs | Yes: only hashes (the proofs are still BLS12-381 until Nightstream) |
| Answers needed for a value | Any t | Every active member, or its recovery |
| A silent member | Ignored | Rebuilt from t shares; its key is public for the rest of the epoch |
| Share delivery | Encrypted on chain, proved | Off chain with ML-KEM, plus complaints |
| Who could predict values | Any t members together | The same |

## Not done yet

- Epochs and hand-over, bonds and fines, and fees: the threshold network's machinery would carry over.
- The operator side: ML-KEM share delivery, and the share checks and complaints done automatically.
- Proof times and sizes on a real network (CI prints the circuit sizes).
- A cryptographer's review of the whole construction, especially the share commitments
  (SHA-256 of a share with no extra randomness) and the dealing proof.
