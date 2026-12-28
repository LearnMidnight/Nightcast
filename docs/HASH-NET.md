# The hash network

The threshold network rebuilt from SHA-256 alone, starting on Preprod with one house operator and growing as
others join (Jack, 28 Dec 2026). It takes the place of moving the curve-based network
([THRESHOLD.md](THRESHOLD.md)) to Preprod. **Stage 1 is a draft: not reviewed, not deployed.**

- Contract: [`network/threshold/src/hash-net.compact`](../network/threshold/src/hash-net.compact) (Compact 0.36, ledger 9).
- Check: `bash network/threshold/check/run-hash-net.sh`. CI: `hash-net.yml`.
- The key setup is [option A2](PQ-THRESHOLD-A2.md)'s, with its security argument and its limits.

## How it grows

| Independents | Committee | Seats that can work out a value | Seats that can stop one | The house |
|---|---|---|---|---|
| 0 or 1 | 1 of 1 | 1 (the house) | 1 | alone |
| 2 | 2 of 3 | 2 | 2 | one seat |
| 3 | 3 of 4 | 3 | 2 | one seat |
| 4 | 3 of 5 | 3 | 3 | one seat |
| 5 or more, in turns | 3 of 5 | 3 | 3 | none: it retires for good |

One seat never works out a value once two others have joined. With the house alone, the house knows every value
as soon as it is asked for: that is one operator, the same trust as Nightcast PQ today, and should be described so.

## What changed from the curve-based network

- **One house operator, not four,** and one group. More groups come later, because committees above 5 need too many subkeys.
- **The house alone answers in one transaction,** so a request costs two transactions, as it does now.
- **The setup has complaints.** Parts travel off chain, so a wrong or missing part has to be complained about. In
  return nothing on chain rests on a discrete logarithm.
- **Fees** are shared by the seats that answered in time. There is no bounty for `finalise` or `settle`: the operators' software sends them.
- **Left out for now:** stake pool links, groups, recommending a successor.

## What is quantum-safe

The keys, the parts, the outputs and the values: only hashes. Not yet: Midnight's own proofs and transaction
signatures. So "hash-based" is right for the network, and "post-quantum" is not right for the whole.

## Open points

1. **How anyone joins.** Stage 1: the house invites an operator's id, which then registers itself. Nobody can invite once
   the house has retired. Before Mainnet this needs an open rule, such as the curve-based network's stake pool links.
2. **The operator software:** sending parts under ML-KEM, checking them, complaining, sealing, answering.
3. **Proof times,** above all `answer` and `deal` (six subkeys each) on an ordinary machine.
4. **A seat left out of its committee** still counts as silent for its requests, so it loses bond when one is void.
5. **A cryptographer's review** ([#15](https://github.com/LearnMidnight/Nightcast/issues/15)), above all of the parts-and-complaints setup.
