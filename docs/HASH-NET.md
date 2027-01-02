# The hash network

The threshold network rebuilt from SHA-256 alone, starting on Preprod with one house operator and growing as
others join (Jack, 28 Dec 2026). It takes the place of moving the curve-based network
([THRESHOLD.md](THRESHOLD.md)) to Preprod. **Stage 1 compiles with its keys and passes
its in-memory check. It hasn't been reviewed or deployed, and has never been proved on a real network.**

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

## Joining

- **Anyone can register, with a bond.** Nobody is asked, nobody can refuse them, and there is no limit to how many
  join (Jack, 28 Dec 2026). A committee has at most five seats, which go round all the operators in turn.
- **The house can come back.** Its reserved seat is gone for good once it retires. Its operator can then leave, sit
  out an epoch and register again like anyone else.
- **If too many leave** after the house has retired, no new committee can form with fewer than three operators. The last
  one keeps answering while enough of its seats do, and newcomers can register at any time.
- **The practice run is the software's, not the contract's.** The contract checks the bond, and afterwards the answers.

**What this doesn't give yet.** The contract can't tell one person with five operators from five people. On Preprod the
bond is free test tokens, so one person could hold most of a committee: enough to know its values early or stop them,
and to make the house retire at once. They still couldn't choose a value. So with open joining as it is, the network is
**for testing only**, whatever its size. Before real value, joining needs something hard to repeat: the plan is a Cardano
stake pool behind each operator (minted blocks, at least six months old), as the curve-based network has.

## Stages (Jack, 29 Dec 2026)

1. **Build:** the contract and the operator program; the house alone on Preprod.
2. **The open test:** anyone joins, with no requirements, to test the threshold with real operators: the key setup
   between them, values from any t seats, fees and fines. One person running several operators is accepted here.
3. **Stake pool operators:** a new contract (this one can't be changed) in which every operator is backed by a Cardano
   stake pool that has minted blocks and is at least six months old; later, when Midnight lets stake pools produce its
   blocks, that too. Seats in the open test end with the test.
4. **Mainnet:** only after an independent security audit.

## The first test on a real network

**Every test run, with its transactions, times and findings: [HASH-NET-TESTS.md](HASH-NET-TESTS.md).**

With every operator's key in one place, to prove each call and time its proof before anyone else joins:
`network/threshold/ops/hash-ops.mjs` (each call, and a check of every value against the one worked out from all the
subkeys), `hash-deploy.mjs` (deploy in steps, lock, check), and on the VM `network/threshold/vm/hnet.sh`
(`setup`, `deploy`, `alone`, `join <n>`, `epoch`, `ask`). The scripts' own functions are checked against the compiled
contract in memory (`ops/hash-lib.check.mjs`, run by `run-hash-net.sh`). This is not the operator program: that one
gives each operator its own machine and sends the parts between them.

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

1. **One person, several operators** (above). The stake pool rule has to be in the contract that carries real value.
2. **The operator software:** sending parts under ML-KEM, checking them, complaining, sealing, answering.
3. **Proof times,** above all `answer` and `deal` (six subkeys each) on an ordinary machine. Prover keys: `answer` and
   `deal` 90.2 MB, `seal` 45.1 MB, `request`, `answerAlone` and `finalise` 22.6 MB, the rest 11.3 MB or less.
4. **A seat left out of its committee** still counts as silent for its requests, so it loses bond when one is void.
5. **A cryptographer's review** ([#15](https://github.com/LearnMidnight/Nightcast/issues/15)), above all of the parts-and-complaints setup.
