# PQ threshold, option A2: replicated subkeys

A second hash-only threshold prototype, beside [option A](PQ-THRESHOLD-A.md). Like option A it is
built only from SHA-256, so nothing in it rests on a discrete logarithm. Unlike option A, a silent
member is never rebuilt: no key is ever made public, and there is no missing-member step at all.
Experimental: it isn't part of any deployment, has no fees or bonds, and needs a cryptographer's
review like everything else in the threshold network ([#15](https://github.com/LearnMidnight/Nightcast/issues/15)).

- Contract: [`network/threshold/src/pq-threshold-a2.compact`](../network/threshold/src/pq-threshold-a2.compact) (Compact 0.36, ledger 9).
- Check: [`network/threshold/check/pq-a2-check.mjs`](../network/threshold/check/pq-a2-check.mjs), run by
  `bash network/threshold/check/run-pq-a2.sh`. CI: `pq-threshold.yml`, which compiles both prototypes
  with keys and prints their circuit sizes side by side.

## The idea

This is the combinatorial ("replicated") threshold PRF: instead of splitting one key into shares
that combine, keep one ordinary key for every group of t − 1 members, held by everyone outside that
group. It goes back to Micali and Sidney (CRYPTO 1995). It needs nothing but a hash, which is why it
fits Midnight today: every proof is a few SHA-256 blocks.

For a committee of n = 5 and threshold t = 3:

- There are C(5, 2) = 10 subkeys `k_s`, one for each pair `s = {a, b}`. Subkey `k_s` is held by the
  three members outside the pair. Each member holds 6.
- Any 3 members hold every subkey between them, since a pair can't contain 3 members.
- Any 2 members miss exactly one subkey, the one for their own pair, which only the other 3 hold.
- A request's value is `SHA-256(domain, id, y_0, …, y_9)` with `y_s = SHA-256(domain, k_s, id)`.
  Every subkey's output is always used, so the value is fixed when the committee settles and the
  request is made, whoever answers and in whatever order.

PRAWNS ([ePrint 2026/2142](https://eprint.iacr.org/2026/2142), Boneh, Bünz and others) builds
threshold hash-based signatures from threshold PRFs and names its main limit as having no efficient
distributed key generation. The setup below is this prototype's answer to that for small committees.
It is my design, not taken from a paper, and is the part that most needs review.

## How it works

One epoch, a committee of 5 fixed at deployment, threshold 3.

1. **Dealing, with no dealer.** Each subkey is built from a part that each of its three holders
   picks: `k_s = SHA-256(domain, s, r_s,h1, r_s,h2, r_s,h3)`, in holder order. In `deal`, member j
   commits on chain to its part of each of its 6 subkeys, `SHA-256(domain, s, j, r_s,j)`, and sends
   each part to that subkey's two other holders off chain, encrypted with ML-KEM by the operator
   software. Nothing about the encryption is proved on chain.
2. **Complaints.** A holder whose part from a co-holder doesn't match the commitment (or never came)
   complains. The co-holder must reveal that part on chain before the complaint window closes,
   checked against its commitment. A member that leaves a complaint unanswered is left out for the
   epoch: it can't answer, and its parts count as zero in every subkey it holds. The committee is
   fixed from then on. A request needs at least 3 active members.
3. **Sealing.** Once the committee is settled, a holder seals each subkey: `seal` posts
   `SHA-256(domain, s, k_s)`, proving that `k_s` comes from the active holders' committed parts.
   Only a holder can, since it needs every part. Each subkey has at least one honest holder (below),
   so every subkey gets sealed.
4. **Requests.** A holder answers with `y_s`, proved against the seal. `answer` does one subkey;
   `answerSix` does a member's six subkeys in one proof. Once all 10 outputs are in, anyone calls
   `finalise`. A silent member is simply not needed: any 3 members fill in all 10 outputs.

## Why it holds up

Suppose up to t − 1 = 2 members are dishonest; call them A.

- **Secrecy.** Subkey `k_A` is held only by the three members outside A, all honest. Its three
  parts are picked by honest members and only ever sent to honest co-holders. A can't complain
  about them either, since only a subkey's holders may complain about its parts. So `k_A` is
  random and unknown to A, and so is `y_A` for every request, and so is every value.
- **No bias.** Every part is committed during dealing, before anyone can see a request, and every
  subkey is fixed from its committed parts. Answers are proved against seals, so nobody can change
  an output, and the value doesn't depend on who answers or when.
- **Liveness.** Each subkey has 3 holders, and any 3 members cover all 10 subkeys. With 4 active
  members (one left out), any 3 of them still cover every subkey, since each subkey keeps at least
  2 active holders.
- **Complaints don't leak.** A false complaint can force an honest member to reveal one part, but
  only of a subkey the complainer holds, which the complainer knows anyway. Revealing one part
  reveals nothing about a subkey, which needs all of its active holders' parts.
- **As in option A and today's network**, any 3 members together could work out every value.

## What the check shows

- Ten subkeys, three holders each, six per member; any three members hold every subkey; any two miss
  their own pair's subkey. The contract's table matches.
- A non-member can't deal; nobody deals twice or late; each member commits to exactly its six parts.
- A bad part is caught. The member answers the complaint with its committed part; a wrong one is
  refused. A non-holder can't complain, and nobody reveals a part that isn't asked for.
- A member that leaves a complaint unanswered can't answer, and its parts count as zero.
- A subkey can't be sealed from an uncommitted part, or twice. No sealing or requests before settling.
- An answer must come from the sealed subkey, from a holder, for itself, once per subkey.
- With member 4 silent all epoch, two members alone can't finish a value; a third finishes it, and
  nothing of member 4's is rebuilt or made public.
- Values match the ones worked out from the subkeys alone, answered by different members in
  different orders. Different requests give different values.

## Against option A

| | Option A (Shamir shares of a hash key) | Option A2 (replicated subkeys) |
|---|---|---|
| Built from | SHA-256 only | SHA-256 only |
| Setup | Each member deals Shamir shares of its key, proved in-circuit | Each member commits to its parts; no polynomial, no dealer |
| A silent member | Marked missing; key rebuilt from 3 shares and public for the epoch | Not needed; nothing exposed |
| Answers needed for a value | Every active member, or its recovery | Any 3 members' worth (10 subkey outputs) |
| Outputs per request | 5 | 10 (35 for 4 of 7) |
| Growth with n | Linear | C(n, t − 1): fine to about 7, too many past that |
| Who could predict values | Any 3 members together | The same |

### Circuit sizes

Measured by CI (`pq-threshold.yml`, Compact 0.36.1, both compiled with proving keys in the same run,
13 Dec 2026). Compact 0.36 doesn't print k and rows in the CI log, so this compares prover key
sizes. Each doubling of a prover key is one step up in k, which roughly doubles proving time and memory.

| Call | Option A prover key | Option A2 prover key | Runs |
|---|---|---|---|
| `answer` (one output) | 45.1 MB | 22.6 MB (one step smaller) | per output |
| `answerSix` (six outputs) | n/a | 90.2 MB | per member per request |
| `finalise` | 90.2 MB | 22.6 MB (two steps smaller) | per request |
| `request` | 11.3 MB | 11.3 MB | per request |
| `deal` | 90.2 MB | 90.2 MB | once per member per epoch |
| `seal` | n/a | 45.1 MB | once per subkey per epoch |
| `complain`, `revealShare` / `revealPart` | 11.3 MB | 11.3 MB | only on a dispute |
| `markMissing`, `recover` | 11.3 MB | not needed | per silent member |
| `fillIn` | 22.6 MB | not needed | per silent member per request |

What a request costs, counting a k step as double the proving work (units of the 11.3 MB size):

- **Option A, everyone answers:** 5 answers at 4 + `finalise` at 8 = 28, in 6 proofs.
- **Option A2, subkey by subkey:** 10 answers at 2 + `finalise` at 2 = 22, in 11 proofs.
- **Option A2, three members with `answerSix`:** 3 at 8 + `finalise` at 2 = 26, in 4 proofs.
- **A silent member** costs option A `markMissing`, 3 share reveals and `recover` once, then a
  `fillIn` (2) on every request, and its key is public. It costs option A2 nothing.

Part of A2's saving on `answer` and `finalise` is not the design: it keeps outputs under the
request's number instead of hashing an output key, so it does one SHA-256 fewer per output read or
written. Option A could take the same change.

For 4 of 7 (the threshold network's largest committee) there would be C(7, 3) = 35 subkeys and 20
per member, so a member's answers would be split across a few proofs, and `finalise` would hash
35 outputs. That is still only SHA-256, but it is the point where this approach stops being cheap.

## Not done yet

- Epochs and hand-over, bonds and fines, and fees (a member is paid for the outputs it posts first).
- The operator side: ML-KEM part delivery, part checks and complaints done automatically, and
  answering every request with `answerSix`.
- Generalising past 3 of 5: the pair table is written out in the constructor.
- Proof times and sizes on a real network.
- A cryptographer's review, especially of the parts-and-complaints setup and of part commitments
  with no extra randomness (each part is itself 32 random bytes).
